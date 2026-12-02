// Run with: node tests/test_trace_view.js
const assert = require('node:assert/strict');
const trace = require('../web/trace.js');
const timing = {current_start_s: 10, best_lap_s: 3, current_elapsed_s: 1,
  current_trace: [{lat: 35, lon: -97, elapsed_s: 0, distance_m: 0, speed_mph: 12.3},
    {lat: 35, lon: -96.999, elapsed_s: 1, distance_m: 90, speed_mph: 29.2}],
  best_trace: [{lat: 35.0002, lon: -97, elapsed_s: 0, speed_mph: 14},
    {lat: 35.0002, lon: -96.999, elapsed_s: 2, speed_mph: 32}]};
const layout = trace.layoutTrace(timing, 500, 360), [a, b] = layout[0].points;
assert.ok(a.px >= 32 - 1e-9 && b.px <= 468 + 1e-9);
const hit = trace.nearestTracePoint(layout, {x: a.px + 0.7 * (b.px - a.px), y: b.py});
assert.equal(hit.kind, 'current'); assert.equal(hit.point.speed_mph, 29.2);
assert.equal(trace.nearestTracePoint(layout, {x: -100, y: -100}), null);
assert.equal(trace.projectTrace([{lat: NaN, lon: -97}], timing.current_trace[0]).length, 0);
const halfway = trace.pointAtElapsed(layout[1].points, 1);
assert.ok(Math.abs(halfway.px - (layout[1].points[0].px + layout[1].points[1].px) / 2) < 1e-9);
assert.match(trace.formatSample('best', {t: 1, speed_mph: null}), /Speed unavailable/);
const previous = trace.layoutTrace({...timing,previous_trace:[{...timing.best_trace[0],speed_mph:21}]},500,360)[1];
assert.equal(previous.kind,'previous');
assert.match(trace.formatSample(previous.kind,previous.points[0]), /Previous lap · 21.0 mph/);
assert.match(trace.formatSample('current', {t: 1, speed_mph: 0}), /0.0 mph/);
const recent = new trace.RecentHistory();
const stationary = (elapsed_s, lat, speed_mph, pos_uncertainty_m = .6) =>
  ({key:elapsed_s, elapsed_s, lat, lon:-97, speed_mph, pos_uncertainty_m});
const jitter = [stationary(0,35,.2), stationary(.5,35.000006,.3,3), stationary(1,35.000001,.1),
  stationary(1.5,35.000002,.3), stationary(2,35.000009,1.0), stationary(2.5,35.000018,1.6)];
const anchors = new Map();
const steady = trace.stabilizeStationary(jitter, anchors);
assert.ok(trace.stabilizeStationary(jitter.slice(0,2))[1].stabilized,'The marker recognizes a stop in half a second');
assert.ok(steady.slice(0,5).every(point => point.stabilized && point.lat === steady[0].lat));
assert.ok(steady[0].lat < 35.000002);
assert.equal(steady[5], jitter[5]);
assert.equal(jitter[0].stabilized, undefined);
assert.equal(trace.stabilizeStationary(jitter.slice(4,5), anchors)[0].lat, steady[0].lat);
assert.equal(trace.stabilizeStationary([{...jitter[4],breakBefore:true}], anchors)[0].stabilized, undefined);
const packet = (time, speed, age = 0) => ({session: 'run1', live_capture_age_s: age, fields: {Sample_Time_s: time, Speed_mph: speed}});
recent.add(packet(0, 12)); recent.add(packet(0, 99)); recent.add(packet(1, 15, 3));
assert.equal(recent.points.length, 1); assert.equal(recent.points[0].speed_mph, 12);
recent.add(packet(61, 25)); assert.equal(recent.points.length, 1);
recent.add({...packet(62, 30), session: 'run2'}); assert.equal(recent.points.length, 1);
assert.equal(recent.series()[0].points[0].t, 0);
recent.add({...packet(63, 35), session: 'run2'}, 3);
assert.equal(recent.gearAt(63.2), 3);
assert.equal(recent.gearAt(63.7), undefined);
assert.equal(recent.gearAt(62.9), undefined);

// Exercise map inspection through live updates.
const calls = [];
const ctx = new Proxy({measureText: text => ({width: text.length * 7})}, {get: (target, key) => target[key] || ((...args) => {calls.push([key, args]);})});
const themeListeners = {};
const doc = {defaultView: {devicePixelRatio: 1, getComputedStyle: () => ({getPropertyValue: () => '#404040'}),
  addEventListener: (type, handler) => {themeListeners[type] = handler;}}};
const canvas = (left, width) => ({ownerDocument: doc, width, height: 360, listeners: {}, dataset: {},
  getBoundingClientRect: () => ({left, top: 0, width, height: 360}), getContext: () => ctx,
  addEventListener(name, handler) {this.listeners[name] = handler;}});
const map = canvas(0, 500);
const tooltip = {hidden: true, style: {}, offsetWidth: 220, offsetHeight: 40,
  parentElement: {getBoundingClientRect: () => ({left: 0, top: 0, width: 500, height: 360})}};
const readout = {};
const view = trace.createView({traceCanvas: map, tooltip, readout});
view.update(timing, packet(0, 99));
map.listeners.pointermove({clientX: b.px, clientY: b.py, pointerType: 'mouse'});
assert.equal(tooltip.hidden, false); assert.match(readout.textContent, /Current · 29.2 mph · 1.0 s/);
assert.ok(calls.some(([name, args]) => name === 'arc' && args[0] > 42));
const drawCalls = calls.length;
view.update(timing, packet(1, 120));
assert.equal(calls.length, drawCalls, 'An unchanged timing trace does not redraw');
assert.match(readout.textContent, /29.2 mph/);
map.listeners.pointerleave(); assert.equal(tooltip.hidden, true);
const best = layout[1].points[1];
map.listeners.pointerdown({clientX: best.px, clientY: best.py, pointerType: 'touch'});
map.listeners.pointerleave(); assert.equal(tooltip.hidden, false); assert.match(readout.textContent, /Best · 32.0 mph/);
map.listeners.keydown({key: 'Home', preventDefault() {}}); assert.match(readout.textContent, /Best · 14.0 mph/);
map.listeners.keydown({key: 'ArrowRight', preventDefault() {}}); assert.match(readout.textContent, /Best · 32.0 mph/);
map.listeners.keydown({key: 'Escape', preventDefault() {}}); assert.equal(tooltip.hidden, true);
map.listeners.pointermove({clientX: best.px, clientY: best.py, pointerType: 'mouse'});
assert.match(readout.textContent, /Best · 32.0 mph/);
const beforeTheme = calls.length;
themeListeners['srt-theme-change']();
assert.ok(calls.length > beforeTheme);
assert.match(readout.textContent, /Best · 32.0 mph/);
view.update({...timing, current_start_s: 15}, packet(2, 200)); assert.equal(tooltip.hidden, true);
view.update({...timing, current_trace: [{...timing.current_trace[0], speed_mph: null}], best_trace: []});
map.listeners.keydown({key: 'Home', preventDefault() {}}); assert.match(readout.textContent, /Speed unavailable/);
assert.equal(calls.filter(([name, args]) => ['moveTo', 'lineTo', 'arc'].includes(name)).some(([, args]) => args.some(value => typeof value === 'number' && !Number.isFinite(value))), false);

// A gate is optional. The recent trail retains captured speed and gear samples.
const position = (t, lat, mph) => ({session: 'stream', age_s: .01, fields: {Pi_Elapsed_Time_s:t, Latitude_deg:lat, Longitude_deg:-97, Speed_mph:mph, Gnss1Fix:3}});
view.update({}, position(0,35,9), true, 1);
view.update({}, position(1,35.001,16), true, 2);
assert.ok(calls.some(([name,args]) => name === 'fillText' && args[0] === '16.0 mph'));
map.listeners.keydown({key: 'Home', preventDefault() {}});
assert.match(readout.textContent, /Recent · 9.0 mph · Gear 1/);
map.listeners.keydown({key: 'End', preventDefault() {}});
assert.match(readout.textContent, /Recent · 16.0 mph · Gear 2/);

const replayMap = canvas(0, 500), seeks = [], gates = [];
const replayTiming = {...timing, replay_trace:[...timing.current_trace,
  {lat:34.9997,lon:-96.999,elapsed_s:2,speed_mph:34}]};
const [ , reference, fullLap] = trace.layoutTrace(replayTiming,500,360);
const replayView = trace.createView({traceCanvas:replayMap, tooltip, readout,
  onReplayPoint:(...args)=>seeks.push(args), onLapPoint:point=>gates.push(point)});
const cursor = point => ({clientX:point.px,clientY:point.py});
replayView.update(replayTiming,{replaying:true,replay_position_s:11});
replayMap.listeners.click(cursor(fullLap.points[2]));
assert.deepEqual(seeks,[[2,10]],'A click can seek to the unplayed part of the current lap');
replayMap.listeners.click(cursor(reference.points[0]));
replayMap.listeners.click({clientX:0,clientY:0});
assert.equal(seeks.length,1,'The reference lap and empty map do not seek');
replayMap.listeners.keydown({key:'Home',preventDefault(){}});
replayMap.listeners.keydown({key:'Enter',preventDefault(){}});
assert.deepEqual(seeks.at(-1),[0,10]);
replayView.setPicking(true);
replayMap.listeners.click(cursor(fullLap.points[2]));
assert.equal(gates[0].t,2);
assert.equal(seeks.length,2,'Set lap point takes precedence over replay seeking');
replayView.setPicking(false);
replayView.update(timing,packet(3,20));
replayMap.listeners.click(cursor(b));
assert.equal(seeks.length,2,'Live trace clicks stay in inspection mode');
console.log('Trace speed labels, hit testing, history freshness, touch, keyboard inspection, and replay seeking passed');
