/* Tab-local lap timing and repeated-circuit detection from GPS samples. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SRTLapTiming = api;
})(globalThis, function () {
  'use strict';
  const finite = Number.isFinite;
  const MIN_LAP_S = 20;
  const MIN_LAP_M = 150;

  function displacement(origin, point) {
    const longitude = ((point.lon - origin.lon + 180) % 360 + 360) % 360 - 180;
    return [111195 * longitude * Math.cos(origin.lat * Math.PI / 180), 111195 * (point.lat - origin.lat)];
  }

  function makeGate(point, east, north) {
    const length = Math.hypot(east, north);
    if (!finite(length) || length < 1) return null;
    return {lat:point.lat, lon:point.lon, east:east / length, north:north / length};
  }

  function crossing(gate, a, b) {
    if (Math.min(a.speed_mph, b.speed_mph) < 5 || Math.max(a.pos_uncertainty_m ?? 0, b.pos_uncertainty_m ?? 0) > 4) return null;
    const [ax, ay] = gate.x === undefined ? displacement(gate, a) : [a.x - gate.x, a.y - gate.y];
    const [bx, by] = gate.x === undefined ? displacement(gate, b) : [b.x - gate.x, b.y - gate.y];
    const before = ax * gate.east + ay * gate.north, after = bx * gate.east + by * gate.north;
    if (before > 0 || after <= 0 || after - before < .7 * Math.hypot(bx - ax, by - ay)) return null;
    const fraction = -before / (after - before);
    const offset = -(ax + fraction * (bx - ax)) * gate.north + (ay + fraction * (by - ay)) * gate.east;
    if (Math.abs(offset) > (gate.halfWidth ?? 7)) return null;
    return {time:a.time + fraction * (b.time - a.time), distance:a.distance + fraction * (b.distance - a.distance),
      fraction, offset};
  }

  function routeCheckpoints(history, start, end) {
    const points = history.filter(p => p.time >= start.time && p.time <= end.time);
    let index = 0;
    return Array.from({length:9}, (_, i) => {
      const distance = start.distance + (end.distance - start.distance) * (i + 1) / 10;
      while (index < points.length - 1 && points[index].distance < distance) index++;
      return points[index];
    });
  }

  function sameRoute(reference, route) {
    const errors = reference.map((point, i) => point && route[i] ? Math.hypot(...displacement(point, route[i])) : Infinity);
    errors.sort((a,b) => a - b);
    return errors[Math.floor(errors.length / 2)] <= 14 && errors[errors.length - 2] <= 27;
  }

  function lapResult(number, type, duration, best) {
    return {number, type, duration_s:duration, delta_to_best_s:best ? duration - best.duration : null};
  }

  class LapTiming {
    constructor() {this.reset();}
    reset(keepGate = false) {
      if (!keepGate) this.gate = this.source = this.detectedRoute = null;
      this.previous = this.session = this.candidate = this.start = this.best = null;
      this.latest = null;
      this.previousTrace = [];
      this.distance = 0;
      this.history = [];
      this.trace = [];
      this.completed = [];
      this.lapCount = 0;
    }
    setGate(gate) {
      this.reset();
      this.gate = gate;
      this.source = 'picked';
    }
    setDetectedGate(route) {
      this.gate = route.gate;
      this.source = 'detected';
      this.detectedRoute = route;
    }
    interrupt() {
      this.previous = this.start = this.candidate = null;
      this.history = [];
    }
    discover(a, b, offset, travel) {
      if (this.candidate) {
        const candidate = this.candidate;
        const hit = crossing(candidate.gate, a, b);
        if (hit && hit.time - candidate.start.time >= MIN_LAP_S) {
          const duration = hit.time - candidate.start.time, distance = hit.distance - candidate.start.distance;
          if (duration >= .65 * candidate.duration && duration <= 1.6 * candidate.duration &&
              distance >= .82 * candidate.distance && distance <= 1.22 * candidate.distance &&
              sameRoute(candidate.route, routeCheckpoints(this.history, candidate.start, hit))) {
            this.setDetectedGate(candidate);
            this.history = [];
            this.candidate = null;
            return hit;
          }
          this.candidate = null;
        } else if (b.time - candidate.start.time > candidate.duration * 1.7) this.candidate = null;
      }
      if (!this.candidate && b.speed_mph >= 10) {
        for (const sample of this.history) {
          const duration = b.time - sample.time, distance = b.distance - sample.distance;
          if (!sample.gate || duration < MIN_LAP_S || duration > 300 || distance < MIN_LAP_M) continue;
          // Reject distant anchors before calculating the crossing and route.
          if (Math.abs(sample.lat - b.lat) > .0003 || Math.abs(sample.lon - b.lon) > .001) continue;
          const hit = crossing(sample.gate, a, b);
          if (!hit) continue;
          this.candidate = {gate:sample.gate, start:hit, duration, distance,
            route:routeCheckpoints(this.history, sample, hit)};
          break;
        }
      }
      if (!this.history.length || b.time - this.history.at(-1).time >= .9) {
        const gate = b.speed_mph >= 12 && travel >= .6 ?
          {lat:b.lat, lon:b.lon, east:offset[0] / travel, north:offset[1] / travel} : null;
        this.history.push({...b, gate});
        while (this.history.length > 340 || this.history[0].time < b.time - 310) this.history.shift();
      }
      return null;
    }
    append(point) {
      const tracePoint = {lat:point.lat, lon:point.lon, speed_mph:point.speed_mph, gear:point.gear,
        pos_uncertainty_m:point.pos_uncertainty_m, elapsed_s:point.time - this.start.time,
        distance_m:point.distance - this.start.distance};
      this.latest = tracePoint;
      if (!this.trace.length || tracePoint.elapsed_s - this.trace.at(-1).elapsed_s >= .19) {
        this.trace.push(tracePoint);
        if (this.trace.length > 1500) this.trace.shift();
      }
    }
    matchesDetectedRoute(hit) {
      const reference = this.detectedRoute;
      if (!reference) return true;
      const duration = hit.time - this.start.time, length = hit.distance - this.start.distance;
      if (duration < .65 * reference.duration || duration > 1.7 * reference.duration ||
          length < .82 * reference.distance || length > 1.22 * reference.distance) return false;
      const points = this.trace.map(point => ({lat:point.lat, lon:point.lon,
        time:this.start.time + point.elapsed_s, distance:this.start.distance + point.distance_m}));
      return sameRoute(reference.route, routeCheckpoints(points,this.start,hit));
    }
    recordLap(duration, trace, type = 'Lap') {
      this.completed.push(lapResult(++this.lapCount, type, duration, this.best));
      if (this.completed.length > 20) this.completed.shift();
      this.previousTrace = trace;
      if (!this.best || duration < this.best.duration) this.best = {duration, trace};
    }
    update(packet, live, gear) {
      const fields = packet.fields || {};
      const time = fields.Pi_Elapsed_Time_s ?? fields.Sample_Time_s;
      const point = {lat:fields.Latitude_deg, lon:fields.Longitude_deg, speed_mph:fields.Speed_mph, time, gear,
        pos_uncertainty_m:fields.PosUncertainty_m};
      const fix = fields.Gnss1Fix ?? fields.GpsFix, session = packet.session || 'stream';
      if (this.session && this.session !== session) this.reset(!!this.gate);
      this.session = session;
      if (!live || ![time, point.lat, point.lon, point.speed_mph].every(finite) ||
          Math.abs(point.lat) > 90 || Math.abs(point.lon) > 180 || (point.lat === 0 && point.lon === 0) ||
          (finite(fix) && fix < 2)) {
        // Preserve completed laps, but a partial lap through a GPS gap is unverified.
        this.interrupt();
        return this.snapshot();
      }
      const a = this.previous;
      if (a && time === a.time) return this.snapshot();
      const interval = a ? time - a.time : 0;
      const offset = a ? displacement(a, point) : [0,0];
      const travel = Math.hypot(...offset);
      if (a && (interval < 0 || interval > 1.5 || travel > 65)) {
        this.start = this.candidate = null;
        this.history = [];
      }
      point.distance = this.distance += a && interval > 0 && interval <= 1.5 && travel <= 65 &&
        Math.max(a.speed_mph, point.speed_mph) > 1.5 ? travel : 0;
      this.previous = point;
      if (!a || interval <= 0 || interval > 1.5 || travel > 65) return this.snapshot();
      if (this.start && this.detectedRoute && time - this.start.time > this.detectedRoute.duration * 1.7) this.start = null;
      const hit = this.gate ? crossing(this.gate, a, point) : this.discover(a, point, offset, travel);
      if (hit && (!this.start || hit.time - this.start.time >= MIN_LAP_S && hit.distance - this.start.distance >= MIN_LAP_M)) {
        if (this.start && this.matchesDetectedRoute(hit)) {
          const duration = hit.time - this.start.time;
          const last = {lat:a.lat, lon:a.lon, elapsed_s:duration,
            distance_m:hit.distance - this.start.distance, speed_mph:a.speed_mph, gear:a.gear};
          this.recordLap(duration, [...this.trace, last]);
        }
        this.start = hit;
        this.trace = [];
      }
      if (this.start) this.append(point);
      return this.snapshot();
    }
    snapshot() {
      const source = this.source === 'skidpad' ? 'GPS-detected skidpad' :
        this.source === 'detected' ? 'GPS-detected lap point' : 'Selected lap point';
      const result = {configured:true, status:this.gate ? source + (this.start ? '' : ' · Waiting for a crossing') : 'Looking for a repeated circuit',
        lap_gate:this.gate, lap_count:this.lapCount, completed:this.completed, previous_trace:this.previousTrace};
      if (this.best) Object.assign(result, {best_lap_s:this.best.duration, best_trace:this.best.trace});
      if (!this.start || !this.latest) return result;
      const point = this.latest, last = this.trace.at(-1);
      const current = last === point ? this.trace : [...this.trace, {...point, transient:true}];
      Object.assign(result, {current_start_s:this.start.time, current_elapsed_s:point.elapsed_s, current_trace:current,
        current_distance_m:point.distance_m});
      if (this.best && (point.pos_uncertainty_m ?? 0) <= 4) {
        const reference = this.best.trace;
        let low = 0, high = reference.length;
        while (low < high) {
          const index = (low + high) >> 1;
          if (reference[index].distance_m < point.distance_m) low = index + 1;
          else high = index;
        }
        const left = reference[low - 1], right = reference[low];
        const span = right && left ? right.distance_m - left.distance_m : 0;
        const time = span > 0 ?
          left.elapsed_s + (right.elapsed_s - left.elapsed_s) * (point.distance_m - left.distance_m) / span :
          low === 0 ? 0 : (right?.elapsed_s ?? this.best.duration);
        Object.assign(result, {live_delta_available:true, live_delta_s:point.elapsed_s - time});
      } else if (this.best) result.live_delta_error = 'GPS uncertainty';
      return result;
    }
  }
  function replayPoints(samples) {
    const points = [];
    let origin, previous, segment = 0, distance = 0;
    for (const sample of samples) {
      if (!sample) {previous = null; continue;}
      const [time, lat, lon, speed_mph, pos_uncertainty_m, gear] = sample;
      const point = {time, lat, lon, speed_mph, pos_uncertainty_m, gear};
      origin ??= point;
      [point.x, point.y] = displacement(origin, point);
      const interval = previous ? time - previous.time : 0;
      const travel = previous ? Math.hypot(point.x - previous.x, point.y - previous.y) : 0;
      if (interval <= 0 || interval > 1.5 || travel > 65) segment++;
      else if (Math.max(speed_mph, previous.speed_mph) > 1.5) distance += travel;
      points.push({...point, distance, segment});
      previous = point;
    }
    return points;
  }

  const CELL_M = 12;
  const cellKey = (x, y) => `${x},${y}`;
  // A gate only needs to test nearby segments, even for a long recording.
  function replayEdges(points) {
    const cells = new Map();
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (a.segment !== b.segment || Math.min(a.speed_mph, b.speed_mph) < 5 ||
          Math.max(a.pos_uncertainty_m ?? 0, b.pos_uncertainty_m ?? 0) > 4) continue;
      const key = cellKey(Math.floor(b.x / CELL_M), Math.floor(b.y / CELL_M));
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(i);
    }
    return cells;
  }

  function replayGates(points) {
    const gates = new Map();
    for (let i = 3; i < points.length - 3; i++) {
      const point = points[i], a = points[i - 3], b = points[i + 3];
      if (point.speed_mph < 8 || (point.pos_uncertainty_m ?? 0) > 4 || a.segment !== b.segment) continue;
      const gate = makeGate(point, b.x - a.x, b.y - a.y);
      if (!gate) continue;
      const angle = Math.round(Math.atan2(gate.north, gate.east) * 6 / Math.PI);
      const key = `${Math.floor(point.x / 3)},${Math.floor(point.y / 3)},${angle}`;
      if (!gates.has(key)) gates.set(key, {...gate, x:point.x, y:point.y});
    }
    return gates.values();
  }

  function blend(a, b, fraction) {
    const interpolate = key => a[key] + fraction * (b[key] - a[key]);
    return {...(a.x===undefined?{}:{x:interpolate('x'), y:interpolate('y')}),
      lat:interpolate('lat'), lon:interpolate('lon'),
      speed_mph:interpolate('speed_mph'), gear:fraction < .5 ? a.gear : b.gear,
      pos_uncertainty_m:Math.max(a.pos_uncertainty_m ?? 0, b.pos_uncertainty_m ?? 0)};
  }

  function replayCrossings(gate, points, cells) {
    const hits = [], x = Math.floor(gate.x / CELL_M), y = Math.floor(gate.y / CELL_M);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const i of cells.get(cellKey(x + dx, y + dy)) || []) {
          const a = points[i - 1], b = points[i];
          const hit = crossing(gate, a, b);
          if (hit) hits.push({...hit, ...blend(a, b, hit.fraction), index:i, segment:b.segment});
        }
      }
    }
    return hits.sort((a,b) => a.time - b.time);
  }

  function loopCheckpoints(points, loop) {
    const {start, end, distance} = loop;
    return Array.from({length:11}, (_, i) => {
      const target = start.distance + distance * (i + 1) / 12;
      let low = start.index, high = end.index;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (points[middle].distance < target) low = middle + 1;
        else high = middle;
      }
      const a = points[low - 1], b = points[low];
      return blend(a, b, (target - a.distance) / (b.distance - a.distance || 1));
    });
  }

  function skidpadCircle(loop) {
    const points = [loop.start, ...loop.route];
    const mx = points.reduce((sum,p) => sum + p.x, 0) / points.length;
    const my = points.reduce((sum,p) => sum + p.y, 0) / points.length;
    let xx = 0, yy = 0, xy = 0, xrr = 0, yrr = 0;
    for (const point of points) {
      const x = point.x - mx, y = point.y - my, rr = x * x + y * y;
      xx += x * x; yy += y * y; xy += x * y;
      xrr += x * rr; yrr += y * rr;
    }
    const determinant = xx * yy - xy * xy;
    if (determinant <= 0) return null;
    const x = mx + (yy * xrr - xy * yrr) / (2 * determinant);
    const y = my + (xx * yrr - xy * xrr) / (2 * determinant);
    const radii = points.map(p => Math.hypot(p.x - x, p.y - y));
    const radius = radii.reduce((sum,r) => sum + r, 0) / points.length;
    const error = Math.hypot(...radii.map(r => r - radius)) / Math.sqrt(points.length);
    if (radius < 6.3 || radius > 12.5 || error > 1.8) return null;
    let turn = 0, totalTurn = 0;
    for (let i = 1; i <= points.length; i++) {
      const a = points[i - 1], b = i === points.length ? loop.end : points[i];
      const ax = a.x - x, ay = a.y - y, bx = b.x - x, by = b.y - y;
      const angle = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      turn += angle;
      totalTurn += Math.abs(angle);
    }
    if (Math.abs(turn) < 5.5 || Math.abs(turn) > 7 || Math.abs(turn) < .88 * totalTurn) return null;
    return {x, y, radius, error, type:turn < 0 ? 'Skidpad right' : 'Skidpad left'};
  }

  function replayLoops(gate, points, cells, maximumLapTime = 300) {
    const hits = replayCrossings(gate, points, cells), road = [], short = [];
    let start;
    for (const end of hits) {
      if (!start || start.segment !== end.segment) {start = end; continue;}
      const duration = end.time - start.time, distance = end.distance - start.distance;
      // GPS jitter can put consecutive samples on alternating sides of the line.
      if (duration < 2 || distance < 12) continue;
      const lap = {start, end, duration, distance};
      start = end;
      if (duration >= MIN_LAP_S && duration <= maximumLapTime && distance >= MIN_LAP_M) {
        road.push({...lap, route:loopCheckpoints(points, lap), type:'Lap'});
      } else if (duration >= 3 && duration <= 16 && distance >= 37 && distance <= 88) {
        lap.route = loopCheckpoints(points, lap);
        const circle = skidpadCircle(lap);
        if (circle) short.push({...lap, circle, type:circle.type});
      }
    }
    return {road, short};
  }

  function strongestLapGroup(laps, matches) {
    const groups = [];
    for (const lap of laps) {
      const group = groups.find(candidate => matches(candidate[0], lap));
      if (group) group.push(lap);
      else groups.push([lap]);
    }
    return groups.reduce((best, group) => group.length > best.length ? group : best, []);
  }

  const nearbyCircles = (a,b) => a.type === b.type && Math.hypot(a.x - b.x, a.y - b.y) <= 3.5;
  function chooseReplayGate(points, testType) {
    const edges = replayEdges(points), circles = [];
    const roadEvent = !/(?:^|[ -])accel(?:eration)?$|skid[ -]*pad/i.test(testType);
    let road, short, paired;
    function preferred(current, gate, laps) {
      if (!laps.length) return current;
      const offset = laps.reduce((sum, lap) => sum + lap.start.offset ** 2 + lap.end.offset ** 2, 0) / (2 * laps.length);
      if (current?.laps.length > laps.length) return current;
      if (current?.laps.length === laps.length) {
        const better = Math.abs(offset - current.offset) < .25 ? laps[0].start.time < current.laps[0].start.time : offset < current.offset;
        if (!better) return current;
      }
      return {gate, laps, offset};
    }
    for (const gate of replayGates(points)) {
      const loops = replayLoops(gate, points, edges);
      if (roadEvent) {
        const roadGroup = strongestLapGroup(loops.road, (a,b) =>
          b.distance >= .78 * a.distance && b.distance <= 1.25 * a.distance && sameRoute(a.route, b.route));
        if (roadGroup.length >= 2) road = preferred(road, gate, roadGroup);
      }
      if (!loops.short.length) continue;
      for (const {circle} of loops.short) {
        const i = circles.findIndex(other => nearbyCircles(circle, other));
        if (i < 0) circles.push(circle);
        else if (circle.error < circles[i].error) circles[i] = circle;
      }
      const shortGroup = strongestLapGroup(loops.short, (a,b) => nearbyCircles(a.circle, b.circle));
      if (shortGroup.length >= 2) short = preferred(short, gate, shortGroup);
    }
    const left = circles.filter(circle => circle.type === 'Skidpad left');
    const right = circles.filter(circle => circle.type === 'Skidpad right');
    for (const r of right) {
      for (const l of left) {
        const dx = l.x - r.x, dy = l.y - r.y, distance = Math.hypot(dx, dy);
        if (distance < 14 || distance > 23) continue;
        // The common timing line runs between the centres of the two circles.
        const origin = points[0], x = (l.x + r.x) / 2, y = (l.y + r.y) / 2;
        const gate = {x, y, east:dy / distance, north:-dx / distance, halfWidth:3.5,
          lat:origin.lat + y / 111195, lon:origin.lon + x / (111195 * Math.cos(origin.lat * Math.PI / 180))};
        const laps = replayLoops(gate, points, edges).short.filter(lap =>
          nearbyCircles(lap.circle, l) || nearbyCircles(lap.circle, r));
        if (laps.some(lap => lap.type === l.type) && laps.some(lap => lap.type === r.type)) paired = preferred(paired, gate, laps);
      }
    }
    if (paired) markTimedSkidpadLaps(paired.laps);
    return paired || short || road;
  }

  function markTimedSkidpadLaps(laps) {
    let start = 0;
    for (let end = 1; end <= laps.length; end++) {
      if (laps[end]?.start === laps[end - 1].end) continue;
      if (end - start === 4 && laps[start].type === 'Skidpad right' && laps[start + 1].type === 'Skidpad right' &&
          laps[start + 2].type === 'Skidpad left' && laps[start + 3].type === 'Skidpad left') {
        laps[start + 1].timed = laps[start + 3].timed = true;
      }
      start = end;
    }
  }

  function replayLapTrace(points, lap) {
    const trace = [];
    const step = Math.max(.19, lap.duration / 1498);
    const add = point => {
      const {lat, lon, speed_mph, pos_uncertainty_m, gear} = point;
      trace.push({lat, lon, speed_mph, pos_uncertainty_m, gear,
        elapsed_s:point.time - lap.start.time, distance_m:point.distance - lap.start.distance});
    };
    add(lap.start);
    for (let i = lap.start.index; i < lap.end.index && points[i].time < lap.end.time; i++) {
      if (points[i].time - lap.start.time - trace.at(-1).elapsed_s >= step) add(points[i]);
    }
    add(lap.end);
    return trace;
  }

  function upperBound(items, before) {
    let low = 0, high = items.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (before(items[middle])) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  class ReplayLapTiming extends LapTiming {
    constructor(points, detection) {
      super();
      this.gate = detection.gate;
      this.source = detection.source || (detection.laps[0].type === 'Lap' ? 'detected' : 'skidpad');
      const bestByType = new Map();
      this.laps = detection.laps.map((lap, i) => {
        const trace = replayLapTrace(points, lap), number = i + 1;
        const reference = bestByType.get(lap.type);
        const result = lapResult(number, lap.timed ? `${lap.type} (timed lap)` : lap.type, lap.duration, reference);
        const best = !reference || lap.duration < reference.duration ? {duration:lap.duration, trace} : reference;
        bestByType.set(lap.type, best);
        return {...lap, number, trace, reference, best, result};
      });
    }
    completedAt(position) {
      return upperBound(this.laps, lap => lap.end.time <= position);
    }
    lapAt(position) {
      const lap = this.laps[this.completedAt(position)];
      return lap?.start.time <= position ? lap : null;
    }
    at(position, fields = {}) {
      const count = this.completedAt(position);
      if (count !== this.lapCount) {
        this.completed = this.laps.slice(Math.max(0, count - 20), count).map(lap => lap.result);
        this.lapCount = count;
      }
      const previous = this.laps[count - 1], lap = this.lapAt(position);
      this.previousTrace = previous?.trace || [];
      this.best = lap ? lap.reference : previous?.best;
      this.start = lap?.start;
      if (lap) {
        const elapsed = position - lap.start.time;
        const end = upperBound(lap.trace, point => point.elapsed_s <= elapsed);
        this.trace = lap.trace.slice(0, end);
        const a = lap.trace[end - 1], b = lap.trace[end];
        const fraction = b ? (elapsed - a.elapsed_s) / (b.elapsed_s - a.elapsed_s) : 0;
        this.latest = fraction ? {...blend(a, b, fraction),
          elapsed_s:elapsed, distance_m:a.distance_m + fraction * (b.distance_m - a.distance_m)} : a;
        const {Latitude_deg:lat, Longitude_deg:lon, Speed_mph:speed_mph, PosUncertainty_m:uncertainty} = fields;
        const fix = fields.Gnss1Fix ?? fields.GpsFix;
        if (position === fields.Pi_Elapsed_Time_s && finite(lat) && finite(lon) &&
            Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0) && (!finite(fix) || fix >= 2)) {
          this.latest = {...this.latest, lat, lon, speed_mph:finite(speed_mph) ? speed_mph : this.latest.speed_mph,
            pos_uncertainty_m:uncertainty ?? this.latest.pos_uncertainty_m};
          if (!fraction) this.trace[end - 1] = this.latest;
        }
      }
      return this.snapshot();
    }
  }

  function scanReplayLaps(samples, testType = '', pickedGate = null) {
    const points = replayPoints(samples);
    if (pickedGate && points.length) {
      const [x, y] = displacement(points[0], pickedGate);
      const gate = {...pickedGate, x, y};
      const {road, short} = replayLoops(gate, points, replayEdges(points), Infinity);
      markTimedSkidpadLaps(short);
      const laps = [...road, ...short].sort((a, b) => a.start.time - b.start.time);
      return new ReplayLapTiming(points, {gate, laps, source:'picked'});
    }
    const detection = chooseReplayGate(points, testType.trim());
    return detection ? new ReplayLapTiming(points, detection) : null;
  }

  return {LapTiming, makeGate, displacement, crossing, scanReplayLaps};
});
