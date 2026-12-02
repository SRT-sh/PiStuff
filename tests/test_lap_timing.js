const assert = require('node:assert/strict');
const {LapTiming, makeGate, crossing, scanReplayLaps} = require('../web/lap-timing.js');

const period = 42, radius = 85, base = {lat:35, lon:-97};
const latitudeScale = 111195, longitudeScale = latitudeScale * Math.cos(base.lat * Math.PI / 180);
function position(time) {
  const angle = time * 2 * Math.PI / period;
  return {lat:base.lat + radius * Math.sin(angle) / latitudeScale,
    lon:base.lon + radius * Math.cos(angle) / longitudeScale, speed_mph:28};
}
function update(timer, time) {
  const {lat, lon, speed_mph} = position(time);
  return timer.update({session:'test',fields:{Latitude_deg:lat,Longitude_deg:lon,Speed_mph:speed_mph,
    PosUncertainty_m:.5,Gnss1Fix:3,Pi_Elapsed_Time_s:time}},true,2);
}

const picked = new LapTiming(), gate = makeGate(position(0),0,5);
picked.setGate(gate);
for(let time=-.5; time<=period*2+.5; time+=.25) update(picked,time);
assert.equal(picked.snapshot().lap_count, 2);
assert.ok(picked.snapshot().previous_trace.length > 1);
assert.ok(Math.abs(picked.snapshot().previous_trace.at(-1).elapsed_s-period) < .02);
assert.ok(Math.abs(picked.snapshot().best_lap_s-period) < .02);
assert.ok(Math.abs(picked.snapshot().live_delta_s) < .1);
assert.ok(picked.snapshot().current_trace.every(point => point.gear === 2));
const a = {...position(.5),time:0,distance:0};
const b = {...position(-.5),time:1,distance:1};
assert.equal(crossing(gate,a,b),null);
assert.equal(crossing(gate,{...b,pos_uncertainty_m:5},a),null);
picked.reset(true);
assert.deepEqual(picked.gate,gate);
assert.equal(picked.snapshot().lap_count,0);
assert.deepEqual(picked.snapshot().previous_trace,[]);

const detected = new LapTiming();
let acquired;
for(let time=0; time<=period*4; time+=.25) {
  const timing = update(detected,time);
  if(!acquired && timing.lap_gate) {
    acquired = time;
    assert.equal(timing.lap_count,0,'Detection uses observed history to choose a gate without backfilling laps');
  }
}
assert.ok(acquired >= period*2 && acquired < period*3, acquired);
assert.ok(detected.snapshot().lap_count >= 1);
assert.ok(Math.abs(detected.snapshot().best_lap_s-period)<.03);
detected.interrupt();
assert.equal(detected.snapshot().current_trace,undefined);
assert.ok(detected.snapshot().lap_count >= 1);

function roadSamples(start, duration, lapPeriod = period, east = 0) {
  return Array.from({length:duration * 10 + 1}, (_, i) => {
    const time = i / 10, {lat,lon} = position(time * period / lapPeriod);
    return [time + start, lat, lon + east / longitudeScale, 23, .5, 2];
  });
}

const samples = roadSamples(100, period * 3 + 2);
assert.equal(scanReplayLaps(samples.slice(0,period * 10)),null);
assert.equal(scanReplayLaps([null]),null);
const replay = scanReplayLaps(samples);
assert.ok(replay?.gate,'Detection uses circuits later in the recording');
assert.equal(replay.at(0).lap_count,0);
assert.equal(replay.at(100 + period + 3).lap_count,1,'Replay times the first complete circuit without polling its crossings');
assert.ok(Math.abs(replay.snapshot().best_lap_s-period)<.03);
assert.ok(replay.snapshot().previous_trace.every(point => point.gear === 2));
const [firstLap, secondLap] = replay.laps;
const inspectAt = secondLap.start.time + 6.23;
const midway = replay.at(inspectAt);
assert.equal(midway.lap_count,1);
assert.ok(Math.abs(midway.current_elapsed_s-6.23)<.001);
assert.ok(Math.abs(midway.live_delta_s)<.03);
assert.equal(replay.lapAt(inspectAt).number,2);
assert.equal(replay.at(228).lap_count,3);
assert.deepEqual(replay.at(inspectAt),midway,'A backward seek restores lap position, history and delta');
assert.equal(replay.at(firstLap.start.time + 2).live_delta_available,undefined);
assert.equal(replay.at(0).current_trace,undefined);
assert.deepEqual(replay.at(inspectAt),midway,'A forward seek uses the same state as sequential playback');
const recorded = replay.at(inspectAt, {Pi_Elapsed_Time_s:inspectAt, Latitude_deg:35.00001, Longitude_deg:-97.00001,
  Speed_mph:31, Gnss1Fix:3, PosUncertainty_m:.4});
assert.equal(recorded.current_trace.at(-1).lat,35.00001,'The current marker uses the GPS fix for the chosen replay frame');
assert.equal(recorded.current_trace.at(-1).speed_mph,31);
assert.equal(recorded.current_distance_m,midway.current_distance_m);
assert.equal(recorded.live_delta_s,midway.live_delta_s);
const manual = scanReplayLaps(samples,'',gate);
assert.equal(manual.at(150).lap_count,1);
assert.match(manual.at(150).status,/Selected lap point/);
assert.ok(Math.abs(manual.at(150).current_elapsed_s-8)<.03);
assert.equal(scanReplayLaps(samples,'acceleration'),null,'An acceleration return route is not timed as a road course');

const variableLaps = scanReplayLaps([
  ...roadSamples(0, 48, 48), ...roadSamples(48, 45, 45).slice(1),
  ...roadSamples(93, 38, 38).slice(1), ...roadSamples(131, 3, 40).slice(1),
]);
const [slow, middle, fast] = variableLaps.laps;
assert.ok(fast.duration < middle.duration && middle.duration < slow.duration);
assert.equal(variableLaps.at(134).best_lap_s,fast.duration);
const earlyDelta = variableLaps.at(middle.start.time + 8);
assert.equal(earlyDelta.best_lap_s,slow.duration,'Earlier positions use only already-completed laps as references');
assert.ok(earlyDelta.live_delta_s < 0);

const differentCourses = [...roadSamples(0, 82, 40), null, ...roadSamples(100, 148, 36, 400)];
const primary = scanReplayLaps(differentCourses);
assert.equal(primary.at(250).lap_count,4,'The more consistently repeated route wins over the first repeated route');
assert.ok(Math.abs(primary.snapshot().best_lap_s-36)<.03);

const withGap = roadSamples(0, period * 4 + 2);
withGap[200] = null;
const interrupted = scanReplayLaps(withGap);
assert.ok(interrupted.laps.every(lap => lap.start.time >= 20 || lap.end.time <= 20),'A lap cannot span a GPS fix gap');

function skidpadRun(lapLengths) {
  const angle = .63, radius = 9.125, approach = 2;
  const duration = lapLengths.reduce((total, lap) => total + lap, 0);
  return Array.from({length:Math.floor((duration + 2 * approach) * 10) + 1}, (_, i) => {
    const time = i / 10;
    let x = 0, y = time < approach ? (time - approach) * 8 : (time - duration - approach) * 8;
    let start = approach;
    for (const [index, length] of lapLengths.entries()) {
      if (time >= start && time < start + length) {
        const phase = (time - start) * 2 * Math.PI / length;
        x = (index < 2 ? 1 : -1) * radius * (1 - Math.cos(phase));
        y = radius * Math.sin(phase);
        break;
      }
      start += length;
    }
    const east = x * Math.cos(angle) - y * Math.sin(angle) + .12 * Math.sin(i * 1.1);
    const north = x * Math.sin(angle) + y * Math.cos(angle) + .12 * Math.cos(i * .7);
    return [time, base.lat + north / latitudeScale, base.lon + east / longitudeScale, 23, .8, 2];
  });
}

const pad = skidpadRun([5.9, 5.4, 6.1, 5.7]);
const skidpad = scanReplayLaps(pad, 'accel');
assert.match(skidpad.at(0).status, /GPS-detected skidpad/);
const skidpadResult = skidpad.at(30);
assert.deepEqual(skidpadResult.completed.map(lap => lap.type),
  ['Skidpad right', 'Skidpad right (timed lap)', 'Skidpad left', 'Skidpad left (timed lap)']);
assert.equal(skidpadResult.completed[2].delta_to_best_s, null,'The previous right lap is not a left-lap reference');
for (const [i, expected] of [5.9, 5.4, 6.1, 5.7].entries()) {
  assert.ok(Math.abs(skidpadResult.completed[i].duration_s - expected) < .08);
}
const partial = scanReplayLaps(skidpadRun([5.9, 5.4, 6.1]), 'skidpad');
assert.equal(partial.at(25).lap_count, 3);
assert.ok(partial.snapshot().completed.every(lap => !lap.type.includes('timed lap')));
assert.equal(scanReplayLaps(roadSamples(0, 125), 'skidpad'), null);
console.log('Live and replay timing, whole-recording route selection, GPS crossings, and FSAE skidpad detection verified');
