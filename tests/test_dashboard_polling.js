// Run with: node tests/test_dashboard_polling.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {decodedSignal} = require('../web/track-instruments.js');
const {LapTiming} = require('../web/lap-timing.js');

const script = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');
new vm.Script(script);
const section = (start, end) => script.slice(script.indexOf(start), script.indexOf(end, script.indexOf(start)));

function presentation(page, globals = {}) {
  const elements = new Map();
  function get(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        dataset: {}, title: '', value: '', textContent: '', open: false, hidden: true,
        classList: {toggle() {}}, style: {setProperty() {}}, setAttribute() {}, querySelector: () => null,
      });
    }
    return elements.get(id);
  }
  const channels = ['speed', 'long', 'lat', 'yaw', 'sats', 'steering', 'airspeed', 'flow'];
  const querySelectorAll = selector => selector === '[data-channel]' ? channels.map(channel => ({
    dataset: {channel},
    querySelector: name => get(channel + name),
  })) : [];
  const context = vm.createContext({
    AbortController, setTimeout, clearTimeout, page, $: get, esc: String,
    document: {getElementById: get, querySelectorAll, hidden: false},
    fmt: (value, places) => Number.isFinite(value) ? value.toFixed(places) : '—',
    timeFmt: () => '—', deltaFmt: () => '—', setupStreamBusy: false,
    lapTiming: null, traceView: {update() {}, markStale() {}, hasHistory: () => false},
    SRTTrackInstruments: {create: () => null, decodedSignal},
    sessionCaptureBusy: false, telemetryOffline: false,
    refreshSensorTree() {},
    ...globals,
  });
  vm.runInContext(section('let logControlBusy=', 'const $ ='), context);
  vm.runInContext(section('async function api(', 'const archiveDownloads'), context);
  vm.runInContext(section('const SAMPLE_LIMIT_SECONDS=', 'function sessionDate('), context);
  return {get, context};
}

async function checkPolling() {
  let now = 0, requests = 0, pending, nextTimer = 0;
  const timers = new Map();
  const {get, context} = presentation('track', {
    performance: {now: () => now},
    setTimeout: (fn, delay) => {const id = ++nextTimer; timers.set(id, {fn, delay}); return id;},
    clearTimeout: id => timers.delete(id),
    fetch: (url, options) => {
      assert.equal(url, '/api/latest?track=1');
      requests++;
      return new Promise((resolve, reject) => {
        pending = {resolve};
        options.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    },
  });
  function takeTimer() {
    assert.equal(timers.size, 1);
    const [id, timer] = [...timers][0];
    timers.delete(id);
    return timer;
  }

  const run = context.tick();
  assert.equal(requests, 1);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].delay, 2000);

  // A slow body keeps the same request and timeout until it finishes.
  let resolveBody;
  pending.resolve({ok: true, json: () => new Promise(resolve => {resolveBody = resolve;})});
  await new Promise(resolve => setImmediate(resolve));
  now = 750;
  assert.equal(requests, 1);
  assert.equal(timers.size, 1);
  resolveBody({
    fields: {Speed_mph: 24.2, Pi_Elapsed_Time_s: 13.6}, timing: {}, status: 'logging',
    logging: true, logging_requested: true, live_capture_age_s: 0.03, capture_queue_age_s: 0,
    binary_crc_errors: 0, binary_time_gaps: 0, vn300_disconnects: 0,
    warning: 'Logging to pi local fallback, not flash drive',
  });
  await run;
  assert.equal(get('status').textContent, 'Recording');
  assert.equal(get('recordingElapsed').textContent, '0:13');
  assert.equal(get('logControl').textContent, 'Stop Log');
  assert.equal(get('telemetryNotice').hidden, true);
  const retry = takeTimer();
  assert.equal(retry.delay, 0);

  const stalled = retry.fn();
  assert.equal(requests, 2);
  now += 2000;
  takeTimer().fn();
  await stalled;
  assert.equal(get('status').textContent, 'Logger unknown');
  assert.equal(get('telemetryNotice').hidden, false);
  assert.equal(get('logControl').disabled, true);
  assert.equal(get('speed').textContent, '—');
  assert.equal(get('deltaTime').dataset.tone, 'neutral');

  const recovered = takeTimer().fn();
  now += 20;
  pending.resolve({ok: true, json: async () => ({fields: {}, timing: {}, status: 'low disk space', log_health: 'low disk space',
    warning: 'Low disk space: 24 MB free'})});
  await recovered;
  assert.equal(get('status').textContent, 'Logger error');
  assert.equal(get('telemetryNotice').textContent, 'Low disk space: 24 MB free');
  assert.equal(get('logControl').disabled, false);

  const period = takeTimer();
  assert.equal(period.delay, 230);
  context.document.hidden = true;
  const hidden = period.fn();
  pending.resolve({ok: false, json: async () => ({error: 'Unavailable'})});
  await hidden;
  assert.equal(get('status').textContent, 'Logger unknown');
  assert.equal(takeTimer().delay, 1500);
}

async function checkReplayPreScan() {
  let now = 1000, resolveScan;
  const requests = [], positions = [], samples = [[0, 35, -97, 25, .5, null]];
  const laps = [[20.17,60.14],[60.14,100]].map(([start,end],i)=>({number:i+1,type:'Lap',start:{time:start},end:{time:end}}));
  const replay = {id:'circuit', name:'circuit.ld', hz:20, duration_s:180};
  const gate = {lat:35, lon:-97, east:0, north:1};
  const lapTiming = new LapTiming();
  const {get, context} = presentation('track', {
    Date:{now:() => now}, location:{search:''}, URLSearchParams,
    lapTiming, replayAutoLapCleared:false, showLapPicker() {},
    traceView:{reset() {}, update() {}, hasHistory:() => false},
    SRTLapTiming:{scanReplayLaps(rows, testType) {
      assert.equal(rows,samples);
      assert.equal(testType, 'endurance');
      return {laps, lapAt:position=>laps.find(lap=>lap.start.time<=position&&position<lap.end.time), at(position) {
        positions.push(position);
        return {configured:true, status:'GPS-detected lap point', lap_gate:gate, lap_count:0};
      }};
    }},
    performance:{now:() => now}, setTimeout:() => 0, clearTimeout() {},
    fetch: url => {
      requests.push(url);
      if(url.startsWith('/api/replay/gps')) return new Promise(resolve => {resolveScan=resolve;});
      const position = Number(new URL(url, 'http://localhost').searchParams.get('at'));
      return Promise.resolve({ok:true, json:async () => ({replay, replaying:true, replay_position_s:position,
        setup_streaming:true, live_capture_age_s:0, timing:{configured:true},
        fields:{Pi_Elapsed_Time_s:0, Latitude_deg:35, Longitude_deg:-97, Speed_mph:25}})});
    },
  });
  context.renderTelemetry({replay, replay_picker:true, timing:{configured:true}});
  get('replayPlay').onclick();
  const first = context.tick();
  assert.deepEqual(requests, ['/api/replay/gps?replay=circuit']);
  now += 5000;
  resolveScan({ok:true, json:async () => ({samples, test_type:'endurance',events:[
    {kind:'speed',at:80.01,speed_mph:25},{kind:'stop',at:110,duration_s:.8}]})});
  await first;
  assert.equal(requests[1], '/api/latest?track=1&replay=circuit&at=0');
  assert.match(get('timingStatus').textContent, /GPS-detected lap point/);
  assert.equal(get('traceClearLap').hidden, false);
  assert.equal(get('replayLapStatus').textContent,'Before first lap');
  assert.match(get('replayLapMarks').innerHTML,/title="Lap 2 · 39\.860 s · starts at/);
  assert.match(get('replayStopMarks').innerHTML,/title="Stopped · 0\.8 s · starts at/);
  assert.match(get('replayEventMarks').innerHTML,/title="Top speed.*><\/button>/);
  for(const kind of ['Lap','Stop','Event'])assert.equal(get('replay'+kind+'Lane').hidden,false);

  now += 5000;
  get('replayPlay').onclick();
  await context.tick();
  assert.equal(positions.at(-1),5);
  assert.equal(get('status').textContent,'Replay paused');
  now += 8000;
  await context.tick();
  assert.equal(positions.at(-1),5,'Paused replay time does not advance');

  get('replayNextLap').onclick();
  await context.tick();
  assert.equal(positions.at(-1),20.2,'Lap jumps land on the first replay frame after the crossing');
  assert.equal(get('replayLapStatus').textContent,'Lap 1');
  assert.equal(get('replayPreviousLap').disabled,true);
  get('replayNextLap').onclick();
  await context.tick();
  assert.equal(positions.at(-1),60.15);
  assert.equal(get('replayLapStatus').textContent,'Lap 2');
  get('replayPreviousLap').onclick();
  await context.tick();
  assert.equal(positions.at(-1),20.2);

  get('replayPosition').valueAsNumber = 95;
  get('replayPosition').oninput();
  await context.tick();
  assert.equal(requests.at(-1), '/api/latest?track=1&replay=circuit&at=95');
  assert.equal(get('replayLapStatus').textContent,'Lap 2');
  const click = (id, position) => get(id).onclick({target:{closest:()=>({dataset:{position}})}});
  click('replayEventMarks','80.01');
  await context.tick();
  assert.equal(positions.at(-1),80.05);
  assert.equal(get('replayPlay').textContent,'Play');
  context.seekReplayPoint(100,60.14);
  await context.tick();
  assert.equal(positions.at(-1),99.95,'A trace seek stays on the current side of the finish crossing');
  context.seekReplayPoint(0,20.17);
  await context.tick();
  assert.equal(positions.at(-1),99.95,'A click from a stale lap cannot seek the current replay');
  assert.equal(get('replayPlay').textContent,'Play');
  get('replayPlay').onclick();
  await context.tick();
  get('replayPosition').onpointerdown();
  get('replayPosition').valueAsNumber=40;
  get('replayPosition').oninput();
  now+=2000;
  await context.tick();
  assert.equal(positions.at(-1),40,'Scrubbing holds the selected frame');
  get('replayPosition').onpointerup();
  now+=1000;
  await context.tick();
  assert.equal(positions.at(-1),41,'Playback resumes after releasing the scrubber');
  get('replayPlay').onclick();
  click('replayStopMarks','110');
  now+=2000;
  await context.tick();
  assert.equal(positions.at(-1),110,'The stop box plays from the first frame of the stop');
  assert.equal(get('replayLapStatus').textContent,'After last lap · Stopped');
  assert.equal(get('replayPlay').textContent,'Pause');
  get('replayPlay').onclick();
  click('replayLapMarks','20.17');
  await context.tick();
  assert.equal(positions.at(-1),20.2);
  assert.equal(get('replayPlay').textContent,'Pause');
  assert.equal(requests.filter(url=>url.startsWith('/api/replay/gps')).length,1);
  assert.equal(lapTiming.gate, null);
}

function checkLiveDeltaTone() {
  const {get, context} = presentation('track');
  for (const [seconds, tone] of [[-.121,'positive'], [.121,'danger'], [0,'neutral'], [.0001,'neutral']]) {
    context.renderTrack({logging:true, live_capture_age_s:.03,
      timing:{live_delta_available:true,live_delta_s:seconds}});
    assert.equal(get('deltaTime').dataset.tone, tone);
  }
  context.renderTrack({logging:true, live_capture_age_s:3,
    timing:{live_delta_available:true,live_delta_s:-.121}});
  assert.equal(get('deltaTime').dataset.tone, 'neutral');
  assert.equal(get('deltaTime').textContent, '—');
}

checkLiveDeltaTone();

async function checkLogControl() {
  let request, resolve;
  const {get, context} = presentation('live', {
    fetch: (url, options) => {request = {url, options}; return new Promise(r => {resolve = r;});},
  });
  context.renderTelemetry({logging: false});
  const btn = get('logControl');
  for (const enabled of [true, false]) {
    const pending = btn.onclick();
    assert.equal(btn.disabled, true);
    assert.equal(request.url, '/api/logging');
    assert.deepEqual(JSON.parse(request.options.body), {enabled});
    resolve({ok: true, json: async () => ({logging_requested: enabled})});
    await pending;
    assert.equal(btn.textContent, enabled ? 'Stop Log' : 'Start Log');
    assert.equal(btn.disabled, false);
  }
  const pending = btn.onclick();
  resolve({ok: false, json: async () => ({error: 'Logger is shutting down'})});
  await pending;
  assert.equal(get('logControlStatus').textContent, 'Logger is shutting down');
}

function checkLiveStates() {
  const {get, context} = presentation('live');
  const packet = {logging: true, logging_requested: true, vn300_status: 'online', live_capture_age_s: .1,
    fields: {Speed_mph: 0, Pi_Elapsed_Time_s: 73, Gnss1NumSats: 11}, can: {enabled: true, status: 'online', last_age_s: .1, decoded_frames: 2}};
  const sample = (state, reading) => {
    assert.equal(get('speed.live-sample').textContent, state);
    assert.equal(get('speed.live-number').textContent, reading);
  };
  context.renderTelemetry(packet);
  sample('Live', '0.0');
  assert.equal(get('sats.live-number').textContent, '11');
  assert.equal(get('recordingElapsed').textContent, '1:13');
  assert.equal(get('canState').textContent, 'Receiving · decoded');
  assert.equal(get('yaw.live-sample').textContent, 'Unavailable');
  context.renderTelemetry({...packet, live_capture_age_s: 2});
  sample('Stale', '—');
  context.renderTelemetry({...packet, checksum_ok: false});
  sample('Invalid', '—');
  context.renderTelemetry({...packet, vn300_status: 'disconnected'});
  sample('Disconnected', '—');
  context.renderTelemetry({...packet, vn300_status: 'connecting', live_capture_age_s: null});
  sample('Waiting', '—');
  context.renderTelemetry({...packet, status: 'finalizing LD', logging_requested: false});
  sample('Inactive', '—');
  assert.equal(get('status').textContent, 'Saving recording');
  context.renderOffline();
  sample('Offline', '—');
  assert.equal(get('recordingElapsed').hidden, true);
}

function checkTrackDetails() {
  const {get, context} = presentation('track');
  const healthy = {timing: {configured: true, status: 'Lap running', completed: []}, logging: true, live_capture_age_s: .02, binary_effective_hz: 100};
  context.updateTrackLayout(healthy);
  assert.equal(get('completedRuns').open, false);
  assert.equal(get('trackFaults').hidden, true);
  assert.equal(get('timingStatus').textContent, 'Lap running');
  context.updateTrackLayout({...healthy, timing: {...healthy.timing, completed: [{number: 1}]}});
  assert.equal(get('completedRuns').open, true);
  assert.equal(get('completedTable').hidden, false);
  get('completedRuns').open = false;
  context.updateTrackLayout({...healthy, timing: {...healthy.timing, completed: [{number: 1}, {number: 2}]}});
  assert.equal(get('completedRuns').open, false);
  assert.equal(get('completedSummary').textContent, '2 completed');
  context.updateTrackLayout({...healthy, live_capture_age_s: 3.2, binary_crc_errors: 4, capture_queue_full_events: 2, log_health: 'low disk space'});
  assert.equal(get('completedRuns').open, false);
  assert.equal(get('trackFaults').hidden, false);
  assert.match(get('trackFaults').textContent, /low disk space.*stale.*4 CRC errors.*2 queue full events/);
  context.updateTrackLayout(healthy);
  assert.equal(get('trackFaults').hidden, true);
  context.updateTrackLayout({...healthy, capture_queue_age_s: .30, readiness: {state: 'check', issues: ['RPM trigger missing or stale'], notes: ['Using Pi storage']}});
  assert.match(get('trackFaults').textContent, /VN300 backlog · 0.30 s/);
  assert.match(get('runReadiness').textContent, /RPM trigger missing or stale.*Using Pi storage/);
  context.updateTrackLayout({timing: {configured: false}});
  assert.match(get('timingStatus').textContent, /Timing gates are unset/);
  assert.equal(get('timingStatus').dataset.tone, 'caution');
  get('completedRuns').open = true;
  context.updateTrackLayout({timing: {configured: false}});
  assert.equal(get('completedRuns').open, true);
}

checkLiveStates();
checkTrackDetails();

const engine = presentation('track');
const enginePacket = {
  can: {status:'online', capturing:true, last_age_s:.01},
  track_can: {engineRpm:{value:8800, age_s:.01}, coolantTemp:{value:98, age_s:1.4}},
};
engine.context.renderTrack(enginePacket);
assert.equal(engine.get('trackEngineRpm').textContent,'8800 rpm');
assert.equal(engine.get('trackCoolantTemp').textContent,'98 °C');
engine.context.renderTrack({...enginePacket, track_can:{engineRpm:{value:0,age_s:0},coolantTemp:{value:98,age_s:2}}});
assert.equal(engine.get('trackEngineRpm').textContent,'0 rpm');
assert.equal(engine.get('trackCoolantTemp').textContent,'—');
assert.equal(engine.get('trackCoolantTemp').title,'Stale');

function checkSessionsPrimaryDownload() {
  const elements = Object.fromEntries(
    ['sessionSearch', 'sessionOrigin', 'sessionSort', 'sessionDriver', 'sessionCourse', 'sessionType', 'sessionCount', 'sessionList', 'sessionFilterSummary']
      .map(id => [id, {value: '', innerHTML: '', textContent: ''}])
  );
  const context = vm.createContext({
    $: id => elements[id], esc: value => value, writeText: (element, value) => {element.textContent = value;}, bytes: value => `${value} B`, recoveringSession: null,
    library: {sessions: [
      {id: 'done', origin: 'current', name: 'VN300_2026-10-24_RUN001', has_timeline: true,
        metadata: {date_source: 'vn300_utc', sensor_start_time_utc: '2026-10-24T12:00:00Z',
          start_time_local: '2026-10-19T15:00:00-05:00', run_metadata: {driver: 'Jules', course: 'South', test_type: 'Autocross'}},
        primary_log: {id: 'ld', name: 'RUN001.ld', size: 42}, files: [
          {id: 'ld', name: 'RUN001.ld', size: 42}, {id: 'raw', name: 'RUN001.bin', size: 2},
          {id: 'json', name: 'RUN001_session_metadata.json', size: 3}
        ]},
      {id: 'interrupted', origin: 'imported', name: 'VN300_2026-10-22_RUN002',
        metadata: {run_metadata: {driver: 'jules', course: 'North', test_type: 'Skidpad'}}, recovery_available: true, files: []},
      {id: 'active', origin: 'current', name: 'VN300_2026-10-20_RUN003', metadata: {}, active: true,
        files: [{id: 'active-raw', name: 'RUN003.bin', size: 1}]},
    ]}
  });
  vm.runInContext(section('function sessionDate(', 'function renderSessionPicker('), context);
  context.renderSessions();
  const html = elements.sessionList.innerHTML;
  assert.match(html, /2026-10-24_RUN001.*2026-10-22_RUN002.*2026-10-20_RUN003/s);
  assert.match(html, /datetime="2026-10-24"/);
  assert.match(html, /href="\/api\/files\/ld">Download \.ld/);
  assert.match(html, /data-download-session="done">Download ZIP/);
  assert.match(html, /Files \(3\).*\/api\/files\/ld.*\/api\/files\/raw.*\/api\/files\/json/);
  assert.doesNotMatch(html, /<pre>|sensor_start_time_utc/);
  assert.match(html, /data-recover-session="interrupted"\s*>Recover \.ld/);
  assert.match(html, /Recording \/ flushing/);
  assert.match(html, /<span>RUN003\.bin/);
  assert.doesNotMatch(html, /\/api\/files\/active-raw/);
  assert.equal((elements.sessionDriver.innerHTML.match(/value="jules"/g) || []).length, 1);
  elements.sessionSort.value = 'oldest';
  context.renderSessions();
  assert.match(elements.sessionList.innerHTML, /2026-10-20_RUN003.*2026-10-22_RUN002.*2026-10-24_RUN001/s);
  elements.sessionDriver.value = 'jules';
  elements.sessionCourse.value = 'north';
  elements.sessionType.value = 'skidpad';
  elements.sessionOrigin.value = 'imported';
  context.renderSessions();
  assert.match(elements.sessionList.innerHTML, /2026-10-22_RUN002/);
  assert.doesNotMatch(elements.sessionList.innerHTML, /2026-10-24_RUN001|2026-10-20_RUN003/);
  assert.equal(elements.sessionCount.textContent, 'Showing 1 of 3 sessions');
  elements.sessionSearch.value = 'south';
  context.renderSessions();
  assert.match(elements.sessionList.innerHTML, /No sessions match/);
}

checkSessionsPrimaryDownload();
Promise.all([checkPolling(), checkLogControl(), checkReplayPreScan()]).then(() => console.log('Dashboard polling, replay scan, log control, Track alerts, and disclosure refresh checks passed')).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
