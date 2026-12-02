/* Gear-colored GPS trace and captured speed inspection. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SRTTrace = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  const labels = {current: 'Current', previous: 'Previous lap', best: 'Best', recent: 'Recent', replay: 'Current lap'};
  const finite = Number.isFinite;
  const hasPosition = ({lat, lon}) => finite(lat) && finite(lon) && Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0);
  const MAX_GAP = 2;
  const GEAR_SAMPLE_TOLERANCE = .6;
  const STATIONARY_MPH = .75;
  const MOVING_MPH = 1.25;
  const STOP_DWELL_S = .45;
  function stabilizeStationary(points, carried) {
    const output = [];
    const first = points[0];
    let anchor = first && !first.breakBefore ? carried?.get(first.key) : null;
    let pending = [], previous, movingAt = null;
    for (const point of points) {
      const gap = previous && point.elapsed_s - previous.elapsed_s;
      const speed = Math.abs(point.speed_mph ?? NaN);
      const sigma = finite(point.pos_uncertainty_m) ? Math.max(.25, Math.min(6, point.pos_uncertainty_m)) : 1;
      const driftLimit = Math.max(1.5, Math.min(4, sigma * 1.5));
      const distance = origin => 111195 * Math.hypot(point.lat - origin.lat,
        (point.lon - origin.lon) * Math.cos(point.lat * Math.PI / 180));
      movingAt = anchor && speed > STATIONARY_MPH ? movingAt ?? point.elapsed_s : null;
      if (point.breakBefore || gap < 0 || gap > 1 || !hasPosition(point) ||
          !finite(speed) || speed >= MOVING_MPH || (movingAt !== null &&
            (point.elapsed_s - movingAt >= .65 || distance(anchor) > driftLimit))) {
        anchor = null;
        pending = [];
      }
      previous = point;
      const index = output.push(anchor ? {...point, ...anchor, stabilized:true} : point) - 1;
      if (anchor) continue;
      if (!hasPosition(point) || !finite(speed) || speed > STATIONARY_MPH) {
        pending = [];
        continue;
      }
      if (pending.length) {
        const start = output[pending[0].index];
        if (distance(start) > driftLimit) pending = [];
      }
      pending.push({index, weight:1 / (sigma * sigma)});
      if (point.elapsed_s - output[pending[0].index].elapsed_s + 1e-9 < STOP_DWELL_S) continue;
      let lat = 0, lon = 0, weights = 0;
      for (const {index, weight} of pending) {
        lat += output[index].lat * weight;
        lon += output[index].lon * weight;
        weights += weight;
      }
      anchor = {lat:lat / weights, lon:lon / weights};
      for (const {index} of pending) output[index] = {...output[index], ...anchor, stabilized:true};
      pending = [];
    }
    carried?.clear();
    if (carried) {
      for (const {key, lat, lon, stabilized} of output) {
        if (stabilized) carried.set(key, {lat, lon});
      }
    }
    return output;
  }
  function projectTrace(points, origin) {
    if (!origin) return [];
    const radians = Math.PI / 180, radius = 6371000, cos = Math.cos(origin.lat * radians);
    return points.filter(hasPosition).map(p => ({...p, t: p.elapsed_s, key: p.key ?? p.elapsed_s,
      x: (p.lon - origin.lon) * radians * radius * cos, y: (p.lat - origin.lat) * radians * radius}));
  }
  function layoutTrace(timing, width, height, recentAnchors) {
    const active = timing.recent_trace?.length ? 'recent' : 'current';
    const reference = timing.previous_trace?.some(hasPosition) ? 'previous' : 'best';
    const kinds = timing.replay_trace?.length ? [active, reference, 'replay'] : [active, reference];
    const paths = kinds.map(kind => ({kind, points: stabilizeStationary(timing[kind + '_trace'] || [],
      kind === 'recent' ? recentAnchors : undefined)}));
    const origin = paths.flatMap(s => s.points).find(hasPosition);
    const series = paths.map(({kind, points}) => ({kind, points: projectTrace(points, origin)}));
    const all = series.flatMap(s => s.points);
    if (!all.length) return series;
    const xs = all.map(p => p.x), ys = all.map(p => p.y);
    const minx = Math.min(...xs), maxx = Math.max(...xs), miny = Math.min(...ys), maxy = Math.max(...ys);
    const scale = Math.min(Math.max(1, width - 64) / Math.max(2, maxx - minx), Math.max(1, height - 64) / Math.max(2, maxy - miny));
    const place = p => ({...p, px: width / 2 + (p.x - (minx + maxx) / 2) * scale,
      py: height / 2 - (p.y - (miny + maxy) / 2) * scale});
    const projected = series.map(s => ({...s, points:s.points.map(place)}));
    if (timing.lap_gate) {
      const gate = projectTrace([timing.lap_gate], origin)[0];
      if (gate) projected.gate = {...place(gate), radius:Math.max(9, Math.min(26, 7 * scale))};
    }
    return projected;
  }
  function nearestTracePoint(series, position, tolerance = 18) {
    let hit = null, distance = tolerance;
    for (const {kind, points} of series) {
      for (let i = 0; i < points.length; i++) {
        const b = points[i], previous = points[i-1];
        const a = previous && !b.breakBefore && b.t - previous.t <= MAX_GAP ? previous : b;
        const dx = b.px - a.px, dy = b.py - a.py;
        const length = dx * dx + dy * dy;
        const fraction = length ? Math.max(0, Math.min(1, ((position.x - a.px) * dx + (position.y - a.py) * dy) / length)) : 0;
        const d = Math.hypot(position.x - a.px - fraction * dx, position.y - a.py - fraction * dy);
        if (d < distance) {
          distance = d;
          // Show a captured sample, including its captured speed, rather than live speed.
          hit = {kind, point: fraction < 0.5 ? a : b};
        }
      }
    }
    return hit;
  }
  function pointAtElapsed(points, elapsed) {
    if (!points.length || !finite(elapsed)) return null;
    if (elapsed <= points[0].t) return points[0];
    for (let i = 1; i < points.length; i++) if (points[i].t >= elapsed) {
      const a = points[i - 1], b = points[i], fraction = (elapsed - a.t) / (b.t - a.t || 1);
      return {...b, px: a.px + fraction * (b.px - a.px), py: a.py + fraction * (b.py - a.py)};
    }
    return points[points.length - 1];
  }
  function formatSample(kind, point) {
    const speed = finite(point.speed_mph) ? point.speed_mph.toFixed(1) + ' mph' : 'Speed unavailable';
    const time = finite(point.t) ? (kind === 'recent' ? (-point.t).toFixed(1) + ' s before latest' : point.t.toFixed(1) + ' s') : 'Time unavailable';
    const gear = Number.isInteger(point.gear) ? ' · Gear ' + point.gear : '';
    return labels[kind] + ' · ' + speed + gear + ' · ' + time + (finite(point.distance_m) ? ' · ' + point.distance_m.toFixed(0) + ' m' : '');
  }
  class RecentHistory {
    constructor() {this.clear();}
    clear() {this.points = []; this.session = undefined; this.positionInterrupted = false;}
    add(packet, gear) {
      const fields = packet.fields || {}, age = packet.live_capture_age_s ?? packet.age_s;
      const time = fields.Pi_Elapsed_Time_s ?? fields.Sample_Time_s;
      if (packet.checksum_ok === false || fields.Checksum_OK === false || !finite(time) || !finite(age) || age < 0 || age >= MAX_GAP) {
        this.positionInterrupted = true;
        return false;
      }
      const coords = {lat: fields.Latitude_deg, lon: fields.Longitude_deg};
      const fix = fields.Gnss1Fix ?? fields.GpsFix;
      const positioned = hasPosition(coords) && (!finite(fix) || fix >= 2);
      if (!positioned && !finite(fields.Speed_mph)) {this.positionInterrupted = true;return false;}
      const session = packet.session || 'setup', last = this.points[this.points.length - 1];
      if (session !== this.session || last && time < last.time) this.points = [];
      this.session = session;
      if (this.points[this.points.length - 1]?.time === time) return false;
      this.points.push({time, key: time, speed_mph: fields.Speed_mph, gear,
        ...(positioned ? {...coords, pos_uncertainty_m: fields.PosUncertainty_m, breakBefore: this.positionInterrupted} : {})});
      this.positionInterrupted = !positioned;
      this.points = this.points.filter(p => p.time >= time - 60).slice(-300);
      return true;
    }
    series() {
      const latest = this.points[this.points.length - 1]?.time || 0;
      return [{kind: 'recent', points: this.points.map(p => ({...p, t: p.time - latest}))}];
    }
    gearAt(time) {
      let low = 0, high = this.points.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (this.points[mid].time <= time) low = mid + 1;
        else high = mid;
      }
      const point = this.points[low - 1];
      return point && time - point.time <= GEAR_SAMPLE_TOLERANCE ? point.gear : undefined;
    }
  }
  function createView({traceCanvas, tooltip, readout, windowLabel, referenceKey, onLapPoint, onCancelPick, onReplayPoint}) {
    const doc = traceCanvas.ownerDocument, view = doc.defaultView, recent = new RecentHistory();
    const recentAnchors = new Map();
    function theme() {
      const styles = view.getComputedStyle(traceCanvas);
      const token = name => styles.getPropertyValue('--' + name).trim();
      return {text:token('track-map-text'), background:token('track-map'), reference:token('plot-reference'),
        ink:token('ink'), mono:token('mono'), unknown:token('gear-unknown'),
        gears:Array.from({length:7}, (_, gear) => token('gear-' + gear))};
    }
    let palette = theme();
    const gearColor = value => palette.gears[value] || palette.unknown;
    let traceRevision = '';
    let timing = {}, traceSeries = [], selection = null, anchor = null, sticky = false, fresh = false, picking = false;
    let traceSize;
    function size(canvas) {
      const rect = canvas.getBoundingClientRect(), width = rect.width, height = rect.height;
      const ratio = Math.min(view?.devicePixelRatio || 1, 2), ctx = canvas.getContext('2d');
      if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
      if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, width, height);
      ctx.font = '12px ' + palette.mono; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      return {width, height, rect, ctx};
    }
    function referenceLine(ctx, points) {
      ctx.strokeStyle = palette.reference; ctx.lineWidth = 7; ctx.lineCap = 'butt'; ctx.setLineDash([7, 6]);
      ctx.beginPath();
      for (let i = 0; i < points.length; i++) {
        const point = points[i], previous = points[i-1];
        const joined = previous && !point.breakBefore && point.t - previous.t <= MAX_GAP;
        joined ? ctx.lineTo(point.px, point.py) : ctx.moveTo(point.px, point.py);
      }
      ctx.stroke(); ctx.setLineDash([]); ctx.lineCap = 'round';
    }
    function gearLine(ctx, points, routeColor) {
      ctx.lineWidth = routeColor ? 2 : 3.5;
      let color;
      ctx.beginPath();
      for (let i = 1; i < points.length; i++) {
        const a = points[i-1], b = points[i];
        if (b.breakBefore || b.t - a.t > MAX_GAP) continue;
        const next = routeColor || gearColor(a.gear);
        if (next !== color) {
          if (color) ctx.stroke();
          ctx.beginPath();
          ctx.strokeStyle = color = next;
        }
        ctx.moveTo(a.px, a.py); ctx.lineTo(b.px, b.py);
      }
      if (color) ctx.stroke();
    }
    function liveMarker(ctx, point) {
      if (!point) return;
      dot(ctx, point, palette.background, 7);
      dot(ctx, point, gearColor(point.gear), 4.5);
      if (!fresh || recent.positionInterrupted || !finite(point.speed_mph)) return;
      const label = point.speed_mph.toFixed(1) + ' mph';
      const width = ctx.measureText(label).width + 16;
      const left = point.px + width + 17 < traceSize.width ? point.px + 11 : Math.max(6, point.px - width - 11);
      const top = Math.max(6, point.py - 28);
      ctx.fillStyle = palette.background; ctx.fillRect(left, top, width, 21);
      ctx.strokeStyle = palette.text; ctx.lineWidth = 1; ctx.strokeRect(left+.5, top+.5, width-1, 20);
      ctx.fillStyle = palette.ink; ctx.fillText(label, left + 8, top + 14);
    }
    function dot(ctx, point, color, radius = 4) {
      if (!point) return;
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(point.px, point.py, radius, 0, Math.PI * 2); ctx.fill();
    }
    function selected() {
      if (!selection) return null;
      const point = traceSeries.find(s => s.kind === selection.kind)?.points.find(p => p.key === selection.key);
      return point ? {kind: selection.kind, point} : null;
    }
    function pick() {
      const hit = selected();
      if (!hit) {onLapPoint?.(); return;}
      const points = traceSeries.find(series => series.kind === hit.kind).points;
      const index = points.indexOf(hit.point);
      let before = index, after = index;
      while (before > 0 && !points[before].breakBefore && hit.point.t - points[before-1].t <= 1.25) before--;
      while (after < points.length - 1 && !points[after+1].breakBefore && points[after+1].t - hit.point.t <= 1.25) after++;
      const a = points[before], b = points[after];
      if (hit.point.stabilized || (hit.point.speed_mph ?? 0) < 3) {onLapPoint?.(); return;}
      onLapPoint?.(hit.point,b.x - a.x,b.y - a.y);
    }
    function draw() {
      if (!traceCanvas.getBoundingClientRect().width) return;
      traceSize = size(traceCanvas);
      const recentPoints = recent.series()[0].points.filter(hasPosition);
      const hasTimed = (timing.current_trace || []).some(hasPosition);
      const displayed = {...timing};
      if (hasTimed) {
        displayed.current_trace = timing.current_trace.map(point => ({...point,
          gear: point.gear ?? recent.gearAt(timing.current_start_s + point.elapsed_s)}));
        const last = recent.points.at(-1);
        const elapsed = last?.time - timing.current_start_s;
        if (fresh && last && hasPosition(last) && elapsed > displayed.current_trace.at(-1).elapsed_s) {
          const {lat, lon, gear, speed_mph, breakBefore, pos_uncertainty_m} = last;
          displayed.current_trace.push({lat, lon, gear, speed_mph, breakBefore, pos_uncertainty_m,
            elapsed_s: elapsed, distance_m: timing.current_distance_m});
        }
      } else if (!timing.recent_trace) {
        displayed.recent_trace = recentPoints.map(point => ({...point, elapsed_s: point.t}));
      }
      traceSeries = layoutTrace(displayed, traceSize.width, traceSize.height, recentAnchors);
      const [active, reference, replay] = traceSeries;
      if (!replay) traceCanvas.dataset.seeking = 'false';
      const ctx = traceSize.ctx;
      const hasTrace = traceSeries.some(s => s.points.length);
      if (!hasTrace) {
        ctx.fillStyle = palette.text; ctx.fillText('Waiting for a valid GPS fix', 16, 29);
      } else {
        ctx.fillStyle = palette.text; ctx.fillText('N', 17, 21);
        ctx.strokeStyle = palette.text; ctx.beginPath(); ctx.moveTo(20, 28); ctx.lineTo(20, 44); ctx.stroke();
      }
      const referenceLabel = reference.kind === 'previous' ? 'Previous lap' : 'Best lap';
      if (referenceKey) {
        referenceKey.hidden = !reference.points.length;
        if (referenceKey.textContent !== referenceLabel) referenceKey.textContent = referenceLabel;
      }
      if (windowLabel) {
        const latest = active.points.at(-1);
        const currentGear = latest?.gear;
        const description = replay && !picking ? 'Click or tap the lap to seek' : hasTimed ? 'Timed run' : active.points.length ? 'Last 60 s' :
          reference.points.length ? referenceLabel : 'Waiting for GPS';
        const caption = description + (fresh && latest?.stabilized ? ' · Stationary' : '') +
          (fresh && Number.isInteger(currentGear) ? ' · Gear ' + currentGear : '');
        if (windowLabel.textContent !== caption) windowLabel.textContent = caption;
      }
      referenceLine(ctx, reference.points);
      if (hasTimed && reference.kind === 'best') dot(ctx, pointAtElapsed(reference.points, timing.current_elapsed_s), palette.text, 3);
      if (replay) gearLine(ctx, replay.points, palette.unknown);
      gearLine(ctx, active.points);
      const gate = traceSeries.gate;
      if (gate && gate.px >= 0 && gate.px <= traceSize.width && gate.py >= 0 && gate.py <= traceSize.height) {
        const dx = -gate.north * gate.radius, dy = -gate.east * gate.radius;
        ctx.beginPath(); ctx.moveTo(gate.px - dx, gate.py - dy); ctx.lineTo(gate.px + dx, gate.py + dy);
        ctx.strokeStyle = palette.background; ctx.lineWidth = 5; ctx.stroke();
        ctx.strokeStyle = palette.ink; ctx.lineWidth = 2; ctx.setLineDash([4,3]); ctx.stroke(); ctx.setLineDash([]);
      }
      liveMarker(ctx, active.points.at(-1));
      const hit = selected();
      if (!hit) {selection = null; tooltip.hidden = true; if (readout.textContent) readout.textContent = ''; return;}
      const mapPoint = hit.point;
      dot(ctx, mapPoint, palette.ink, 7);
      dot(ctx, mapPoint, gearColor(mapPoint.gear), 4);
      const description = formatSample(hit.kind, hit.point);
      if (tooltip.textContent !== description) tooltip.textContent = description;
      if (readout.textContent !== description) readout.textContent = description;
      tooltip.hidden = false;
      const parent = tooltip.parentElement.getBoundingClientRect();
      const position = anchor || {x: traceSize.rect.left - parent.left + (mapPoint?.px || 20), y: traceSize.rect.top - parent.top + (mapPoint?.py || 20)};
      tooltip.style.left = Math.max(8, Math.min(position.x + 12, parent.width - tooltip.offsetWidth - 8)) + 'px';
      tooltip.style.top = Math.max(8, Math.min(position.y + 12, parent.height - tooltip.offsetHeight - 8)) + 'px';
    }
    function hitAt(event, series) {
      const rect = traceCanvas.getBoundingClientRect();
      return nearestTracePoint(series, {x:event.clientX - rect.left, y:event.clientY - rect.top});
    }
    function inspect(event) {
      if (!traceSize) return;
      const replay = traceSeries[2];
      const seekHit = replay && !picking && hitAt(event, [replay]);
      const hit = seekHit || hitAt(event, traceSeries);
      traceCanvas.dataset.seeking = String(!!seekHit);
      const point = hit?.point.transient ?
        (traceSeries.find(series => series.kind === hit.kind).points.findLast(sample => !sample.transient) || hit.point) : hit?.point;
      selection = point ? {kind: hit.kind, key: point.key} : null;
      const parent = tooltip.parentElement.getBoundingClientRect();
      anchor = {x: event.clientX - parent.left, y: event.clientY - parent.top}; draw();
    }
    traceCanvas.addEventListener('pointermove', event => {sticky = event.pointerType === 'touch'; inspect(event);});
    traceCanvas.addEventListener('pointerdown', event => {sticky = event.pointerType === 'touch'; inspect(event);});
    traceCanvas.addEventListener('click', event => {
      if (picking) {inspect(event); pick(); return;}
      const replay = traceSeries[2], hit = replay && hitAt(event, [replay]);
      if (hit) onReplayPoint?.(hit.point.t, timing.current_start_s);
    });
    traceCanvas.addEventListener('pointerleave', () => {
      traceCanvas.dataset.seeking = 'false';
      if (!sticky) {selection = null; anchor = null; draw();}
    });
    traceCanvas.addEventListener('keydown', event => {
      if (picking && event.key === 'Enter') {event.preventDefault(); pick(); return;}
      const replay = !picking && traceSeries[2];
      if (replay && event.key === 'Enter') {
        const hit = selected();
        if (hit?.kind === 'replay' || hit?.kind === 'current') {
          event.preventDefault();
          onReplayPoint?.(hit.point.t, timing.current_start_s);
        }
        return;
      }
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) return;
      event.preventDefault(); anchor = null;
      if (event.key === 'Escape') {
        selection = null; sticky = false; draw();
        if (picking) onCancelPick?.();
        return;
      }
      const series = replay || traceSeries.find(s => s.kind === selection?.kind) || traceSeries.find(s => s.points.length);
      if (!series?.points.length) return;
      const stable = series.points.filter(point => !point.transient);
      const points = stable.length ? stable : series.points;
      const index = points.findIndex(p => p.key === selection?.key);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? points.length - 1 :
        Math.max(0, Math.min(points.length - 1, index < 0 ? 0 : index + (event.key === 'ArrowLeft' ? -1 : 1)));
      selection = {kind: series.kind, key: points[next].key}; sticky = true; draw();
    });
    const observer = view?.ResizeObserver ? new view.ResizeObserver(draw) : null;
    observer?.observe(traceCanvas);
    view.addEventListener?.('srt-theme-change', () => {palette = theme(); draw();});
    return {update: (nextTiming, packet = {}, live = true, gear) => {
      const next = nextTiming || {};
      if (next.current_start_s !== timing.current_start_s || next.best_lap_s !== timing.best_lap_s) {selection = null; sticky = false;}
      timing = next;
      if (!live) recent.positionInterrupted = true;
      const priorSession = recent.session;
      const sampled = live && recent.add(packet, gear);
      if (recent.session !== priorSession) recentAnchors.clear();
      const signature = series => [series?.length, series?.[0]?.elapsed_s, series?.at(-1)?.elapsed_s].join('/');
      const revision = [live, next.current_start_s, next.best_lap_s, next.lap_count, packet.replay_position_s,
        next.lap_gate?.lat, next.lap_gate?.lon, signature(next.current_trace), signature(next.best_trace),
        signature(next.previous_trace), signature(next.replay_trace)].join('|');
      fresh = live;
      if (revision !== traceRevision || sampled && (!next.current_trace?.length || finite(recent.points.at(-1)?.lat))) {
        traceRevision = revision;
        draw();
      }
    }, setPicking: enabled => {
      picking = enabled;
      traceCanvas.dataset.picking = String(enabled);
      draw();
    }, reset: () => {
      recent.clear();
      recentAnchors.clear();
      timing = {};
      fresh = sticky = false;
      selection = anchor = null;
      traceRevision = '';
      draw();
    }, markStale: () => {if (fresh) {fresh = false;recent.positionInterrupted = true;draw();}},
      hasHistory: () => !!(recent.points.length || timing.recent_trace?.length || timing.current_trace?.length ||
        timing.previous_trace?.length || timing.best_trace?.length)};
  }
  return {projectTrace, layoutTrace, nearestTracePoint, pointAtElapsed, formatSample, stabilizeStationary, RecentHistory, createView};
});
