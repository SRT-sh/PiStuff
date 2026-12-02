const ids=['start_lat1','start_lon1','start_lat2','start_lon2','finish_lat1','finish_lon1','finish_lat2','finish_lon2','min_speed_mph','min_gap_s'];
const metadataIds=['driver','test_type','course','test_location','car_config','tire_compound','cold_fl_psi','cold_fr_psi','cold_rl_psi','cold_rr_psi','brake_bias','aero_config','valid_run','notes'];
const steeringIds=['raw_left','raw_center','raw_right','left_angle_deg','right_angle_deg'];
let setupStreamActive=false, setupStreamBusy=false;
let latestSteering=null, steeringLogging=false, steeringCalibrationLoaded=false;
function fmt(v,n=2){return Number.isFinite(v)?v.toFixed(n):'—'}
function timeFmt(v){if(!Number.isFinite(v))return'—'; const m=Math.floor(v/60),s=v-m*60; return m?`${m}:${s.toFixed(3).padStart(6,'0')}`:s.toFixed(3)}
function deltaFmt(v){if(v===null||v===undefined||!Number.isFinite(v))return'—'; return (v>=0?'+':'')+v.toFixed(3)}
function setModeClass(){document.getElementById('setupPanel').className='panel '+document.getElementById('mode').value}
document.getElementById('mode').addEventListener('change',setModeClass); setModeClass();
function configPayload(){const p={mode:document.getElementById('mode').value}; ids.forEach(id=>p[id]=Number(document.getElementById(id).value)); return p}
function metadataPayload(){const p={}; metadataIds.forEach(id=>p[id]=document.getElementById(id).value); return p}
function setTimingSaveStatus(text,state=''){const el=document.getElementById('timingConfigSaveStatus'); el.textContent=text; el.className='save-status '+state}
function setMetadataSaveStatus(text,state=''){const el=document.getElementById('runMetadataSaveStatus'); el.textContent=text; el.className='save-status '+state}
function setSteeringSaveStatus(text,state=''){const el=document.getElementById('steeringCalibrationSaveStatus'); el.textContent=text; el.className='save-status '+state}
function fillSteeringCalibration(cal){if(!cal)return; steeringIds.forEach(id=>document.getElementById(id).value=cal[id]??''); steeringCalibrationLoaded=true}
steeringIds.forEach(id=>document.getElementById(id).addEventListener('input',()=>setSteeringSaveStatus('Unsaved calibration changes','dirty')));
document.querySelectorAll('.steering-capture').forEach(btn=>btn.onclick=()=>{
 if(!latestSteering||latestSteering.status!=='online'||!Number.isFinite(latestSteering.raw)||!Number.isFinite(latestSteering.last_age_s)||latestSteering.last_age_s>2){setSteeringSaveStatus('No fresh steering reading to capture','error');return}
 const id=btn.dataset.point; document.getElementById(id).value=latestSteering.raw; setSteeringSaveStatus(`${id.replace('raw_','')} captured at ${latestSteering.raw} raw. Unsaved calibration changes`,'dirty');
});
document.getElementById('saveSteeringCalibration').onclick=async()=>{
 const btn=document.getElementById('saveSteeringCalibration'); btn.disabled=true; setSteeringSaveStatus('Saving steering calibration...','saving');
 const payload={}; steeringIds.forEach(id=>payload[id]=Number(document.getElementById(id).value));
 if(steeringIds.some(id=>document.getElementById(id).value.trim()===''||!Number.isFinite(payload[id]))){setSteeringSaveStatus('Enter all five finite calibration values','error');btn.disabled=false;return}
 try{const r=await fetch('/api/steering_calibration',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const d=await r.json();if(!r.ok){setSteeringSaveStatus(d.error||'Steering calibration save failed','error')}else{fillSteeringCalibration(d.steering.calibration);setSteeringSaveStatus('Saved and applied to live steering','saved')}}
 catch(e){setSteeringSaveStatus('Steering calibration save failed','error')}
 finally{btn.disabled=false}
};
['mode'].concat(ids).forEach(id=>{const el=document.getElementById(id); el.addEventListener('input',()=>setTimingSaveStatus('Unsaved timing changes','dirty')); el.addEventListener('change',()=>setTimingSaveStatus('Unsaved timing changes','dirty'))});
metadataIds.forEach(id=>document.getElementById(id).addEventListener('input',()=>setMetadataSaveStatus('Unsaved metadata changes','dirty')));
document.getElementById('saveConfig').onclick=async()=>{
 const btn=document.getElementById('saveConfig'); btn.disabled=true; setTimingSaveStatus('Saving timing setup...','saving');
 try{const r=await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(configPayload())}); const d=await r.json(); if(!r.ok){setTimingSaveStatus(d.error||'Timing setup save failed','error')} else {fillConfig((d.timing&&d.timing.config)||d.config); setTimingSaveStatus('Timing setup saved','saved')}}
 catch(e){setTimingSaveStatus('Timing setup save failed','error')}
 finally{btn.disabled=false}
};
document.getElementById('resetTiming').onclick=async()=>{
 try{await api('/api/reset_timing',{});setTimingSaveStatus('Timing laps reset','saved');}
 catch(e){setTimingSaveStatus(e.message,'error');}
};
document.getElementById('setupStream').onclick=async()=>{
 const btn=$('setupStream'), enable=!setupStreamActive;
 if(setupStreamBusy)return;
 setupStreamBusy=true;
 btn.disabled=true;
 writeText(btn,enable?'Starting…':'Stopping…');
 controlFeedback('');
 try {
  const d=await api('/api/setup_stream',{enabled:enable},{timeout:5000});
  setupStreamActive=!!d.setup_streaming;
 } catch(e) {
  controlFeedback(e.name==='AbortError'?'Stream request timed out. Check the logger state.':e.message,'danger');
 } finally {
  setupStreamBusy=false;
  writeText(btn,setupStreamActive?'Stop stream':'Start stream');
  btn.disabled=!lastPacket||captureBusy(lastPacket);
 }
};
document.getElementById('saveRunMetadata').onclick=async()=>{
 const btn=document.getElementById('saveRunMetadata'); btn.disabled=true; setMetadataSaveStatus('Saving metadata...','saving');
 try{const r=await fetch('/api/run_metadata',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(metadataPayload())}); const d=await r.json(); if(!r.ok){setMetadataSaveStatus(d.error||'Metadata save failed','error')} else {fillRunMetadata(d); setMetadataSaveStatus(`Saved for ${d.next_run_id||'next run'}`,'saved')}}
 catch(e){setMetadataSaveStatus('Metadata save failed','error'); alert('Metadata failed')}
 finally{btn.disabled=false}
};
function fillConfig(cfg){if(!cfg||!cfg.mode)return; document.getElementById('mode').value=cfg.mode; setModeClass(); const s=cfg.start_line||{},f=cfg.finish_line||{};
 [['start_lat1',s.lat1],['start_lon1',s.lon1],['start_lat2',s.lat2],['start_lon2',s.lon2],['finish_lat1',f.lat1],['finish_lon1',f.lon1],['finish_lat2',f.lat2],['finish_lon2',f.lon2],['min_speed_mph',cfg.min_speed_mph],['min_gap_s',cfg.min_gap_s]].forEach(([id,v])=>{if(v!==undefined&&v!==null)document.getElementById(id).value=v}); gateEditor?.restore()}
async function loadConfig(){try{const d=await (await fetch('/api/config')).json(); fillConfig(d.config)}catch(e){}}
function fillRunMetadata(d){const m=(d&&d.metadata)||{}; metadataIds.forEach(id=>{if(m[id]!==undefined&&m[id]!==null)document.getElementById(id).value=m[id]}); document.getElementById('nextRun').textContent=d.next_run_id||'--'}
async function loadRunMetadata(){try{const d=await (await fetch('/api/run_metadata')).json(); fillRunMetadata(d)}catch(e){}}
let logControlBusy=false, logRequested=false;
let trackCompletedCount=0;
function updateTrackLayout(d){
 const t=d.timing||{}, age=packetAge(d);
 const timing=document.getElementById('timingStatus');
 writeText(timing,t.configured?(t.status||''):'Timing gates are unset. Open Timing setup to configure them.');
 tone(timing,t.configured?'neutral':'caution'); timing.hidden=!timing.textContent;
 const count=(t.completed||[]).length, completed=document.getElementById('completedRuns');
 if(!count&&trackCompletedCount)completed.open=false; else if(count&&!trackCompletedCount)completed.open=true;
 trackCompletedCount=count;
 writeText($('completedSummary'),count?`${count} completed`:'No completed runs yet');
 document.getElementById('completedTable').hidden=!count;
 const faults=[];
 if(['error','write error','low disk space'].includes(d.log_health)&&!d.log_write_error)faults.push(`Log: ${d.log_health}`);
 if((d.logging||d.setup_streaming)&&Number.isFinite(age)&&age>=2)faults.push(`Sensor data stale · ${fmt(age,1)} s old`);
 if(d.binary_crc_errors)faults.push(`${d.binary_crc_errors} CRC errors`);
 if(d.binary_time_gaps)faults.push(`${d.binary_time_gaps} sample gaps`);
 if(d.capture_queue_full_events)faults.push(`${d.capture_queue_full_events} queue full events`);
 if(d.capture_queue_age_s>=.25)faults.push(`VN300 backlog · ${fmt(d.capture_queue_age_s,2)} s`);
 const fault=document.getElementById('trackFaults');
 const text=faults.join(' · '); writeText(fault,text); fault.hidden=!text;
 renderReadiness($('runReadiness'),d);
}
function showLogControl(requested){
 logRequested=!!requested;
 const btn=$('logControl');
 writeText(btn,logRequested?'Stop Log':'Start Log');
 btn.classList.toggle('stop-log',logRequested);
 btn.disabled=logControlBusy;
}
document.getElementById('logControl').onclick=async()=>{
 if(logControlBusy)return;
 const button=$('logControl'), enabled=!logRequested;
 logControlBusy=true;
 button.disabled=true;
 controlFeedback(enabled?'Requesting recording…':'Requesting stop…');
 try{
  const d=await api('/api/logging',{enabled},{timeout:5000});
  logRequested=!!d.logging_requested;
  controlFeedback(logRequested?'Start requested. Waiting for the logger.':'Stop requested. The logger will finish saving.');
 }catch(e){
  controlFeedback(e.name==='AbortError'?'Log request timed out. Check the logger state.':e.message,'danger');
 }finally{
  logControlBusy=false;
  showLogControl(logRequested);
  button.disabled=!lastPacket;
 }
};

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const routes = {
 live:'Live telemetry', track:'Vehicle Dynamics', sensors:'Sensors', sessions:'Sessions', timeline:'Timeline',
 analysis:'Analysis', models:'Models', setup:'Setup', 'vehicle-info':'Vehicle Info'
};
const path = location.pathname.split('/')[1];
const page = Object.hasOwn(routes,path) ? path : 'live';
document.querySelectorAll('[data-page]').forEach(el => el.hidden = el.dataset.page !== page);
document.querySelector(`[data-route="${page}"]`).setAttribute('aria-current','page');
document.title = `${routes[page]} · Sooner Racing Team`;

if(page==='live'||page==='track'){
 const form=$('runInfo'), button=$(page==='live'?'liveEditRunInfo':'editRunInfo');
 $(page==='live'?'liveRunHeader':'trackRunHeader').after(form);
 button.onclick=()=>{
  form.hidden=!form.hidden;
  button.setAttribute('aria-expanded',String(!form.hidden));
 };
}
const lapTiming=page==='track'?new SRTLapTiming.LapTiming():null;
let replayAutoLapCleared=false;
const traceView=page==='track'?SRTTrace.createView({
 traceCanvas:$('trackPlot'),tooltip:$('traceTooltip'),readout:$('traceReadout'),
 windowLabel:$('traceWindow'),referenceKey:$('traceReferenceKey'),onLapPoint:pickLapPoint,
 onCancelPick:()=>showLapPicker(false),onReplayPoint:seekReplayPoint
}):null;
function showLapPicker(enabled, message=enabled?'Choose a moving point on the trace. Use the arrow keys and Enter to select with the keyboard.':''){
 const button=$('tracePickLap'), notice=$('traceLapNotice');
 button.setAttribute('aria-pressed',String(enabled));
 traceView?.setPicking(enabled);
 writeText(notice,message);
 notice.hidden=!message;
}
function pickLapPoint(point,east,north){
 const gate=point&&SRTLapTiming.makeGate(point,east,north);
 if(!gate){showLapPicker(true,'Choose a moving point with a clear direction of travel.');return;}
 lapTiming.setGate(gate);
 if(lastPacket?.replaying&&replayLapScan?.id===lastPacket.replay?.id&&replayLapScan.samples?.length){
  replayAutoLapCleared=false;
  replayLapScan.manualTiming=SRTLapTiming.scanReplayLaps(replayLapScan.samples,replayLapScan.testType,gate);
  renderReplayTimeline(lastPacket.replay,lastPacket.replay_position_s);
  showLapPicker(false,'Lap point applied to this replay.');
 }else showLapPicker(false,'Lap point set for this tab. Timing starts at the next crossing.');
 if(lastPacket)renderTrack(lastPacket);
}
if(traceView){
 $('tracePickLap').onclick=()=>{
  const enabled=$('tracePickLap').getAttribute('aria-pressed')!=='true';
  showLapPicker(enabled);
  if(enabled)$('trackPlot').focus();
 };
 $('traceClearLap').onclick=()=>{
  if(lastPacket?.replaying){
   if(!lapTiming.gate)replayAutoLapCleared=true;
   if(replayLapScan?.id===lastPacket.replay?.id)replayLapScan.manualTiming=null;
   renderReplayTimeline(lastPacket.replay,lastPacket.replay_position_s);
  }
  lapTiming.reset();
  showLapPicker(false);
  if(lastPacket)renderTrack(lastPacket);
 };
}
const gateEditor=page==='setup'?SRTGates.createEditor({onDirty:()=>setTimingSaveStatus('Unsaved gate changes','dirty')}):null;
const themeToggle=$('themeToggle'), themeRoot=document.documentElement;
themeToggle.setAttribute('aria-pressed',String(themeRoot.dataset.theme==='light'));
themeToggle.onclick=()=>{
 const theme=themeRoot.dataset.theme==='light'?'dark':'light';
 themeRoot.dataset.theme=theme;
 themeToggle.setAttribute('aria-pressed',String(theme==='light'));
 try{localStorage.setItem('srt-theme',theme);}catch{}
 window.dispatchEvent(new Event('srt-theme-change'));
};

let library = {sessions:[],inputs:[]}, commands = {}, lastJobRender = '', savedSelection = new Set(), openedReports = {};
let sessionCaptureBusy = false, recoveringSession = null;
try { savedSelection = new Set(JSON.parse(localStorage.getItem('srt-sessions') || '[]')); } catch(e) {}
const initialSession = new URLSearchParams(location.search).get('session');
if(initialSession) savedSelection.add(initialSession);
function rememberSelection(){try{localStorage.setItem('srt-sessions',JSON.stringify([...savedSelection]));}catch(e){}}
function notice(message){const el=$('pageNotice');writeText(el,message);tone(el,'danger');el.hidden=!message;}
async function api(url, body, options={}){
 const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),options.timeout||15000);
 try {
  const r=await fetch(url,{cache:'no-store',...options,signal:controller.signal,...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const d=await r.json(); if(!r.ok)throw new Error(d.error||`Request failed (${r.status})`); return d;
 } finally {clearTimeout(timer);}
}
const archiveDownloads = SRTDownloads.create({api, panel:$('archivePanel'), heading:$('archiveHeading'), progress:$('archiveProgress'), status:$('archiveStatus'), currentFile:$('archiveFile'), ready:$('archiveReady'), cancel:$('archiveCancel'), startAll:$('downloadAll'), list:$('sessionList')});
function bytes(n){return n>=1024*1024?`${(n/1024/1024).toFixed(1)} MiB`:n>=1024?`${(n/1024).toFixed(1)} KiB`:`${n} B`;}
const SAMPLE_LIMIT_SECONDS=2;
const trackInstruments=page==='track'?SRTTrackInstruments.create(document,SAMPLE_LIMIT_SECONDS):null;
let lastPacket=null, lastLapsHTML='', lastCaptureState='';
const replayKey='srt-replay';
const replayControl=$('replayControl'), replayPosition=$('replayPosition');
const replayInput=$('replayInput'), replayLoadStatus=$('replayLoadStatus');
const replayChoose=$('replayChoose');
const replayPlay=$('replayPlay'), replayPrevious=$('replayPreviousLap'), replayNext=$('replayNextLap');
const replayWorkspace=['live','track','sensors'].includes(page);
let replayAnchor=null, replaySelection=0, showingReplay=null, replayLapScan=null, replayMarks=null;
let replayScrubPlaying=null, resetReplayTrace=false, tickTimer, ticking=false;
try{
 const saved=JSON.parse(sessionStorage.getItem(replayKey));
 if(saved?.id&&Number.isFinite(saved.position))replayAnchor=saved;
 else if(saved?.id&&Number.isFinite(saved.at))replayAnchor={id:saved.id, position:saved.startPosition??0,
  at:Number.isFinite(saved.startPosition)?null:saved.at, playing:true};
}catch{}
function saveReplayAnchor(){
 try{
  if(replayAnchor)sessionStorage.setItem(replayKey,JSON.stringify(replayAnchor));
  else sessionStorage.removeItem(replayKey);
 }catch{}
}
function replayPlayhead(){
 return replayAnchor.position+(replayAnchor.playing&&Number.isFinite(replayAnchor.at)?Math.max(0,Date.now()-replayAnchor.at)/1000:0);
}
function wakeTelemetry(){
 if(ticking)return;
 clearTimeout(tickTimer);
 tickTimer=setTimeout(tick,0);
}
function setReplay(position,{replay=lastPacket?.replay,playing=true,seek=true}={}){
 const id=replay?.id;
 const active=id&&Number.isFinite(position);
 if(seek){
  if(replayAnchor?.id===id)lapTiming?.reset(true);
  resetReplayTrace=true;
  trackInstruments?.resetDynamics();
 }
 if(!active&&id&&replayLapScan?.id===id){
  replayLapScan.manualTiming=null;
  replayAutoLapCleared=false;
 }
 replayAnchor=active?{id,position,playing,at:!seek&&replayLapScan?.id===id?Date.now():null}:null;
 replaySelection++;
 saveReplayAnchor();
 if(replay)renderReplayTimeline(replay,active?position:0);
 wakeTelemetry();
}
replayChoose.onclick=()=>replayInput.click();
replayInput.onchange=async()=>{
 const file=replayInput.files[0];
 if(!file)return;
 replayChoose.disabled=true;
 writeText(replayLoadStatus,'Opening '+file.name+'…');
 tone(replayLoadStatus,'neutral');
 try{
  const {replay}=await api('/api/replay?name='+encodeURIComponent(file.name),undefined,{method:'POST',body:file,timeout:120000});
  setReplay(0,{replay});
  writeText(replayLoadStatus,'Scanning recording…');
 }catch(error){
  writeText(replayLoadStatus,error.message||'Unable to open the recording');
  tone(replayLoadStatus,'danger');
 }finally{
  replayInput.value='';
  replayChoose.disabled=false;
 }
};
function replayClock(seconds){
 const hundredths=Math.round(seconds*100);
 return clockText(hundredths/100)+'.'+String(hundredths%100).padStart(2,'0');
}
function paintReplayPosition(position,duration){
 const value=replayClock(position)+' / '+replayClock(duration);
 replayPosition.value=position;
 replayPosition.style.setProperty('--replay-progress',`${duration?100*position/duration:0}%`);
 replayPosition.setAttribute('aria-valuetext',value);
 writeText($('replayTime'),value);
}
function selectedReplayTiming(replayId){
 if(replayAutoLapCleared||replayLapScan?.id!==replayId)return null;
 return replayLapScan.manualTiming||replayLapScan.timing;
}
function replayFrameAt(position,replay){
 return Math.min(replay.duration_s,Math.max(0,Math.ceil(position*replay.hz-1e-7)/replay.hz));
}
function replayLapLabel(lap){
 return lap.type==='Lap'?`Lap ${lap.number}`:`Lap ${lap.number} · ${lap.result.type}`;
}
function replayLapTargets(replay,position,timing=selectedReplayTiming(replay.id)){
 const laps=timing?.laps||[];
 const active=timing?.lapAt(position);
 const next=laps.find(lap=>replayFrameAt(lap.start.time,replay)>position);
 const previous=active?laps[active.number-2]:laps.findLast(lap=>replayFrameAt(lap.start.time,replay)<position);
 return {active,next,previous};
}
function replayEventLabel(event){
 if(event.kind==='speed')return `Top speed · ${fmt(event.speed_mph,1)} mph`;
 return `${event.kind==='gps'?'GPS signal gap':'Stopped'} · ${fmt(event.duration_s,1)} s`;
}
function paintReplayMarkers(replay,timing){
 const analysis=replayLapScan?.id===replay.id?replayLapScan:null;
 if(replayMarks?.id===replay.id&&replayMarks.analysis===analysis&&replayMarks.timing===timing)return;
 const laps=timing?.laps||[], duration=replay.duration_s;
 const lapMarks=laps.map(lap=>({at:lap.start.time, duration:lap.end.time-lap.start.time,
  label:replayLapLabel(lap), number:lap.number, kind:'lap'}));
 const stops=(analysis?.events||[]).filter(event=>event.kind==='stop').map((event,i)=>({
  at:event.at,duration:event.duration_s,label:'Stopped',number:i+1,kind:'stop'}));
 const events=(analysis?.events||[]).filter(event=>event.kind!=='stop').map(event=>({
  at:event.at,duration:event.duration_s||0,label:replayEventLabel(event),kind:event.kind}));
 const percent=time=>duration?100*time/duration:0;
 const boxes=marks=>marks.map(mark=>{
  const elapsed=mark.duration<60?`${fmt(mark.duration,mark.kind==='lap'?3:1)} s`:replayClock(mark.duration);
  const detail=mark.number?`${mark.label} · ${elapsed}`:mark.label;
  const label=esc(`${detail} · starts at ${replayClock(mark.at)}`);
  return `<button type="button" class="replay-block" data-kind="${mark.kind}"${mark.number?` data-${mark.kind}="${mark.number}"`:''} data-position="${mark.at}" style="--mark:${percent(mark.at)}%;--length:${percent(mark.duration)}%" title="${label}" aria-label="Jump to ${label}"></button>`;
 }).join('');
 for(const [name,marks] of [['Lap',lapMarks],['Stop',stops],['Event',events]]){
  $('replay'+name+'Lane').hidden=!marks.length;
  $('replay'+name+'Marks').innerHTML=boxes(marks);
 }
 const intervals=[1,2,5,10,15,30,60,120,300,600,900,1800,3600,7200,10800];
 const step=intervals.find(interval=>interval>=duration/4);
 const labels=[0];
 for(let time=step;time<=duration-step*.4;time+=step)labels.push(time);
 if(duration)labels.push(duration);
 $('replayScale').innerHTML=labels.map(time=>`<span style="--mark:${duration?100*time/duration:0}%">${clockText(time)}</span>`).join('');
 replayMarks={id:replay.id,analysis,timing,stops,active:null,stopped:null};
}
function renderReplayTimeline(replay,position){
 const {duration_s:duration}=replay;
 const activeReplay=replayAnchor?.id===replay.id;
 const playing=activeReplay&&replayAnchor.playing&&position<duration;
 writeText($('replayFile'),replay.name);
 $('replayFile').title=replay.name;
 replayControl.hidden=!activeReplay;
 replayPosition.max=duration;
 replayPosition.step=1/replay.hz;
 replayPosition.disabled=duration===0;
 replayPlay.disabled=duration===0&&activeReplay;
 writeText(replayPlay,duration===0?'Show frame':playing?'Pause':activeReplay&&position>=duration?'Restart':'Play');
 paintReplayPosition(position,duration);
 const timing=selectedReplayTiming(replay.id);
 paintReplayMarkers(replay,timing);
 const {active,next,previous}=replayLapTargets(replay,position,timing);
 replayPrevious.disabled=!previous;
 replayNext.disabled=!next;
 const laps=timing?.laps||[];
 let status='';
 if(active)status=replayLapLabel(active);
 else if(laps.length)status=position<laps[0].start.time?'Before first lap':next?'Between laps':'After last lap';
 else if(replayLapScan?.id===replay.id&&!replayAutoLapCleared&&!replayLapScan.failed){
  status=replayLapScan.samples.length?'No laps detected':'GPS unavailable for lap timing';
 }
 const stop=activeReplay&&replayMarks.stops.findLast(mark=>mark.at<=position);
 const stopped=stop&&position<replayFrameAt(stop.at+stop.duration,replay)?stop.number:null;
 writeText($('replayLapStatus'),stopped?[status,'Stopped'].filter(Boolean).join(' · '):status);
 const number=active?.number??null;
 if(replayMarks.active!==number){
  $('replayLapMarks').querySelector('[aria-current]')?.removeAttribute('aria-current');
  if(number)$('replayLapMarks').querySelector(`[data-lap="${number}"]`)?.setAttribute('aria-current','true');
  replayMarks.active=number;
 }
 if(replayMarks.stopped!==stopped){
  $('replayStopMarks').querySelector('[aria-current]')?.removeAttribute('aria-current');
  if(stopped)$('replayStopMarks').querySelector(`[data-stop="${stopped}"]`)?.setAttribute('aria-current','true');
  replayMarks.stopped=stopped;
 }
}
function isReplayPlaying(replay){
 return !!replay&&replayAnchor?.id===replay.id&&replayAnchor.playing&&replayPlayhead()<replay.duration_s;
}
function seekReplay(position,playing=replayScrubPlaying===null&&isReplayPlaying(lastPacket?.replay)){
 const replay=lastPacket?.replay;
 if(replay&&Number.isFinite(position))setReplay(replayFrameAt(position,replay),{replay,playing});
}
function seekReplayPoint(elapsed,start){
 if(!lastPacket?.replaying||!Number.isFinite(elapsed))return;
 const {replay,replay_position_s:position}=lastPacket;
 const lap=selectedReplayTiming(replay.id)?.lapAt(position);
 if(!lap||lap.start.time!==start)return;
 // The finish crossing belongs to the next lap when both share a boundary.
 const lastFrame=replayFrameAt(lap.end.time,replay)-1/replay.hz;
 seekReplay(Math.max(lap.start.time,Math.min(start+elapsed,lastFrame)));
}
replayControl.onclick=()=>setReplay(null);
replayPlay.onclick=()=>{
 const replay=lastPacket?.replay;
 if(!replay)return;
 const active=replayAnchor?.id===replay.id, position=active?replayPlayhead():0;
 if(!active||position>=replay.duration_s){
  if(replayLapScan?.id===replay.id&&replayLapScan.failed)replayLapScan=null;
  const start=active?0:Number(new URLSearchParams(location.search).get('replayStart'))||0;
  seekReplay(start,true);
 }else setReplay(position,{playing:!replayAnchor.playing,seek:false});
};
replayPosition.onpointerdown=()=>{
 replayScrubPlaying=isReplayPlaying(lastPacket?.replay);
 if(replayScrubPlaying)setReplay(Number(replayPosition.value),{playing:false,seek:false});
};
replayPosition.oninput=()=>seekReplay(replayPosition.valueAsNumber);
function finishReplayScrub(){
 const resume=replayScrubPlaying;
 replayScrubPlaying=null;
 if(resume&&replayAnchor&&!replayAnchor.playing)setReplay(replayAnchor.position,{playing:true,seek:false});
}
replayPosition.onchange=finishReplayScrub;
replayPosition.onpointerup=finishReplayScrub;
replayPosition.onpointercancel=finishReplayScrub;
for(const [button,direction] of [[replayPrevious,'previous'],[replayNext,'next']])button.onclick=()=>{
 const replay=lastPacket?.replay;
 if(!replay)return;
 const lap=replayLapTargets(replay,Number(replayPosition.value))[direction];
 if(lap)seekReplay(lap.start.time);
};
for(const id of ['replayLapMarks','replayStopMarks','replayEventMarks'])$(id).onclick=event=>{
 const marker=event.target.closest('button[data-position]');
 if(marker)seekReplay(Number(marker.dataset.position),id==='replayEventMarks'?undefined:true);
};
const liveRows=new Map([...document.querySelectorAll('[data-channel]')].map(row=>[
 row.dataset.channel,{number:row.querySelector('.live-number'),sample:row.querySelector('.live-sample')}
]));
const recordingLocks=document.querySelectorAll('#settingsForm button,#airForm button');
const steeringControls=document.querySelectorAll('.steering-capture,#saveSteeringCalibration');

function writeText(el,value){
 if(el.textContent!==value)el.textContent=value;
}
function tone(el,value){
 if(el.dataset.tone!==value)el.dataset.tone=value;
}
function controlFeedback(message,kind='neutral'){
 const el=$('logControlStatus');
 writeText(el,message);
 tone(el,kind);
}
function captureBusy(d){
 return !!(d.logging||d.logging_requested||d.recording_busy);
}
function packetAge(d){
 return d.live_capture_age_s??d.age_s;
}
function vnSampleState(d){
 const age=packetAge(d), status=d.vn300_status||'';
 if(status.startsWith('disconnected'))return 'Disconnected';
 if(d.status==='finalizing LD'||!d.logging&&!d.setup_streaming)return 'Inactive';
 if(!Number.isFinite(age))return 'Waiting';
 if(age>=SAMPLE_LIMIT_SECONDS)return 'Stale';
 if(d.checksum_ok===false||d.fields?.Checksum_OK===false)return 'Invalid';
 return 'Live';
}
function deviceSampleState(device,active=true){
 if(!device)return 'Unavailable';
 if(device.enabled===false)return 'Disabled';
 const status=device.status||'';
 if(status.startsWith('disconnected'))return 'Disconnected';
 if(status==='crc_error')return 'Invalid';
 if(/error|fault/.test(status))return 'Error';
 if(!active||status==='stopped'||status==='idle')return 'Inactive';
 if(status==='stale'||device.last_age_s>=SAMPLE_LIMIT_SECONDS)return 'Stale';
 if(status==='warming_up')return 'Warming up';
 if(!Number.isFinite(device.last_age_s)||status!=='online')return 'Waiting';
 return 'Live';
}
function sampleTone(state){
 if(['Live','Receiving','Ready','Writing','Healthy'].includes(state))return 'positive';
 if(['Disconnected','Offline','Invalid','Error'].includes(state))return 'danger';
 if(['Stale','Waiting','Warming up','Low storage'].includes(state))return 'caution';
 return 'neutral';
}
function paintSample(el,state,title='',kind=sampleTone(state)){
 writeText(el,state);
 tone(el,kind);
 if(el.title!==title)el.title=title;
}
function paintChannel(key,value,state,precision){
 const row=liveRows.get(key);
 if(state==='Live'&&!Number.isFinite(value))state='Unavailable';
 writeText(row.number,state==='Live'?value.toFixed(precision):'—');
 paintSample(row.sample,state);
}
function renderReadiness(el,d){
 const ready=d.readiness;
 if(!ready||d.replaying){el.hidden=true;return;}
 const notes=[...(ready.issues||[]),...(ready.notes||[])];
 const name={ready:'Ready to record',check:'Check before recording',bench:'Bench mode'}[ready.state];
 const text=d.logging&&!notes.length?'':[
  d.logging&&ready.state!=='bench'?'Recording check':name,...notes
 ].filter(Boolean).join(' · ');
 writeText(el,text);
 tone(el,ready.state==='check'?'caution':ready.state==='ready'?'positive':'neutral');
 el.hidden=!text;
}
function clockText(seconds){
 const total=Math.floor(seconds), h=Math.floor(total/3600), m=Math.floor(total/60)%60;
 return (h?h+':'+String(m).padStart(2,'0'):String(m))+':'+String(total%60).padStart(2,'0');
}
function renderCapture(d){
 const saving=d.status==='finalizing LD'||(!d.logging_requested&&d.recording_busy&&!d.logging);
 const failed=!!d.log_write_error||d.log_health==='low disk space'||/error/.test(d.status||'');
 const replay=d.replay&&replayAnchor?.id===d.replay.id;
 const ended=replay&&replayPlayhead()>=d.replay.duration_s;
 const label=replay?(ended?'Replay finished':replayAnchor.playing?'Replay active':'Replay paused'):saving?'Saving recording':d.logging?'Recording':d.logging_requested?'Start pending':
  failed?'Logger error':d.setup_streaming?'Streaming':'Idle';
 const state=$('status'), clock=$('recordingElapsed');
 writeText(state,label);
 tone(state,replay?'caution':d.logging&&!saving?'recording':failed?'danger':saving||d.logging_requested&&!d.logging?'caution':d.setup_streaming?'positive':'neutral');
 const elapsed=d.fields?.Pi_Elapsed_Time_s??d.fields?.Sample_Time_s??d.last_binary_sensor_time_s;
 const hasTime=Number.isFinite(elapsed)&&elapsed>=0;
 const lastSample=saving||vnSampleState(d)!=='Live';
 clock.hidden=!(d.logging||saving);
 writeText(clock,hasTime?clockText(elapsed):'—:—');
 clock.classList.toggle('last-sample',lastSample);
 const title=lastSample?'Recorded time at the last sample':'Elapsed recording time on the VN300 sample clock';
 if(clock.title!==title){
  clock.title=title;
  clock.setAttribute('aria-label',title);
 }
 if(lastCaptureState&&lastCaptureState!==label&&$('logControlStatus').dataset.tone!=='danger')controlFeedback('');
 lastCaptureState=label;
}
function renderRunIdentity(d,run,driver,label){
 const m=d.logging?(d.active_run_metadata||d.run_metadata?.metadata):(d.run_metadata?.metadata);
 writeText(label,d.logging?'Run':'Next run');
 writeText(run,(d.logging?d.session:d.run_metadata?.next_run_id)||'—');
 writeText(driver,m?.driver||'Unassigned');
}
function renderLive(d){
 const vn=vnSampleState(d), f=d.fields||{};
 const steering=deviceSampleState(d.steering), air=deviceSampleState(d.airspeed);
 let flow=deviceSampleState(d.mass_flow);
 if(flow==='Live'&&d.mass_flow.sample_status!=='ok')flow='Invalid';
 const can=deviceSampleState(d.can,d.can?.capturing??!!(d.logging||d.setup_streaming));
 paintChannel('speed',f.Speed_mph,vn,1);
 paintChannel('long',f.Longitudinal_G,vn,2);
 paintChannel('lat',f.Lateral_G,vn,2);
 paintChannel('yaw',f.Imu_AngularRate_Z_rps??f.Common_AngularRate_Z_rps??f.Common_Imu_Gyro_Z_rps??f.Gyro_Z_rps,vn,3);
 paintChannel('sats',f.NumSats??f.Gnss1NumSats,vn,0);
 paintChannel('steering',d.steering?.angle_deg,steering,1);
 paintChannel('airspeed',d.airspeed?.speed_mph,air,1);
 paintChannel('flow',d.mass_flow?.air_slm,flow,2);
 const hz=Number.isFinite(d.binary_effective_hz)?' · '+fmt(d.binary_effective_hz,1)+' Hz':'';
 paintSample($('imuState'),vn==='Live'?'Receiving'+hz:vn,d.vn300_status||'',sampleTone(vn));
 const canLabel=can!=='Live'?can:d.can.decoded_frames>0?'Receiving · decoded':'Receiving';
 paintSample($('canState'),canLabel,d.can?.status||'',sampleTone(can));
 paintSample($('arduinoState'),steering);
 paintSample($('flowState'),flow,d.mass_flow?.sample_status||'');
 const log=d.log_write_error||d.log_health==='write error'?'Error':({'low disk space':'Low storage', writing:'Writing', ready:'Ready',
  healthy:'Healthy', idle:'Idle', 'no device':'Unavailable', initializing:'Checking', opening:'Opening'})[d.log_health]||'Unavailable';
 paintSample($('liveLogHealth'),log);
 $('liveDestinationRow').hidden=!d.log_destination;
 writeText($('liveLogDestination'),d.log_destination||'');
 writeText($('liveCpu'),Number.isFinite(d.cpu_temp_c)?`${fmt(d.cpu_temp_c,1)} °C`:'Unavailable');
 renderRunIdentity(d,$('liveRun'),$('liveDriver'),$('liveRunLabel'));
 renderReadiness($('liveReadiness'),d);
}
function renderTrack(d){
 const f=d.fields||{}, sample=vnSampleState(d), live=sample==='Live';
 const canState=deviceSampleState(d.can,d.can?.capturing??false);
 const gear=d.track_can?.gear;
 const alignedGear=canState==='Live'&&Number.isInteger(gear?.value)&&Number.isFinite(gear.age_s)&&
  gear.age_s>=0&&Math.abs(gear.age_s-packetAge(d))<=.6?gear.value:undefined;
 let t=d.timing||{};
 if(lapTiming&&(d.replaying||lapTiming.gate||!t.configured)){
  const prepared=d.replaying?selectedReplayTiming(d.replay?.id):null;
  const local=prepared?prepared.at(d.replay_position_s,f):!d.replaying||lapTiming.gate?lapTiming.update(d,live,alignedGear):null;
  if(local)t={...local,recent_trace:local.current_trace?.length?undefined:t.recent_trace,
   replay_trace:prepared?.lapAt(d.replay_position_s)?.trace};
  else{
   const status=replayAutoLapCleared?'Lap point cleared':
    replayLapScan?.failed?'Could not scan recording for laps':'No repeated circuit found in recording';
   t={...t,lap_count:0,status};
  }
 }
 $('traceClearLap').hidden=!t.lap_gate||(!d.replaying&&!lapTiming?.gate);
 updateTrackLayout({...d,timing:t});
 const trackSample=live&&!Number.isFinite(f.Speed_mph)?'Unavailable':sample;
 const signals=d.track_can||{};
 const readings=[['speed',{state:trackSample,value:live?f.Speed_mph:undefined},1,'mph'],
  ['trackEngineRpm',SRTTrackInstruments.decodedSignal(signals.engineRpm,canState,SAMPLE_LIMIT_SECONDS),0,'rpm','engineRpm','Engine RPM'],
  ['trackCoolantTemp',SRTTrackInstruments.decodedSignal(signals.coolantTemp,canState,SAMPLE_LIMIT_SECONDS),0,'°C','coolantTemp','Engine coolant']];
 for(const [id,{state,value},places,unit,key,label] of readings){
  const el=$(id);
  writeText(el,state==='Live'?fmt(value,places)+' '+unit:'—');
  if(el.title!==state)el.title=state;
  trackInstruments?.warn(id,state==='Live'?null:key?SRTTrackInstruments.canWarning(d,key,label,state):
   SRTTrackInstruments.vnWarning('ground speed',state,d.replaying,Object.hasOwn(f,'Speed_mph')));
 }
 paintSample($('trackSample'),d.replaying?'VN300 replay':trackSample==='Live'?'VN300 live':trackSample,'',sampleTone(trackSample));
 writeText($('trackLapLabel'),d.replaying?'Completed laps':'Lap/Run');
 writeText($('lapCount'),Number.isFinite(t.lap_count)?String(t.lap_count):'—');
 writeText($('currentTime'),live?timeFmt(t.current_elapsed_s):'—');
 writeText($('bestTime'),timeFmt(t.best_lap_s));
 const delta=$('deltaTime');
 const deltaError=live&&t.live_delta_error;
 const difference=live&&t.live_delta_available&&Number.isFinite(t.live_delta_s)?Number(t.live_delta_s.toFixed(3)):0;
 writeText(delta,live?(deltaError||(t.live_delta_available?deltaFmt(t.live_delta_s):'—')):'—');
 delta.classList.toggle('small',!!deltaError);
 tone(delta,deltaError||difference>0?'danger':difference<0?'positive':'neutral');
 const laps=(t.completed||[]).slice().reverse().map(l=>`<tr><td>${esc(l.number)}</td><td>${esc(l.type)}</td><td>${timeFmt(l.duration_s)}</td><td>${deltaFmt(l.delta_to_best_s)}</td><td class="${l.warning?'bad':''}">${esc(l.warning||'')}</td></tr>`).join('');
 if(laps!==lastLapsHTML){$('laps').innerHTML=laps;lastLapsHTML=laps;}
 renderRunIdentity(d,$('globalRun'),$('globalDriver'),$('trackRunLabel'));
 trackInstruments?.update(d,sample,canState,deviceSampleState(d.steering));
 $('traceLiveStatus').hidden=live||!(t.current_trace?.length||t.best_trace?.length||traceView.hasHistory());
 if(!document.hidden)traceView.update(t,d,live,alignedGear);
}
function renderTelemetry(d){
 lastPacket=d;
 const replay=d.replaying ? d.replay?.id : null;
 if(showingReplay!==replay&&traceView){
  replayAutoLapCleared=false;
  lapTiming.reset();
  traceView.reset();
  showLapPicker(false);
 }else if(replay&&resetReplayTrace){
  traceView?.reset();
 }
 resetReplayTrace=false;
 showingReplay=replay;
 $('replayPicker').hidden=!d.replay_picker||!replayWorkspace;
 $('replaySeek').hidden=!d.replay||!replayWorkspace;
 $('replayPanel').hidden=$('replayPicker').hidden&&$('replaySeek').hidden;
 if(d.replay&&replayWorkspace){
  renderReplayTimeline(d.replay,d.replay_position_s??0);
 }else replayControl.hidden=true;
 $('logControl').hidden=$('setupStream').hidden=!!d.web_only;
 if(d.warning==='Logging to pi local fallback, not flash drive')d.warning=null;
 writeText($('connectionState'),d.web_only?'Bench mode':'Pi online');
 tone($('connectionDot'),'positive');
 renderCapture(d);
 if(!logControlBusy)showLogControl(d.logging_requested);
 if(!setupStreamBusy){
  setupStreamActive=!!d.setup_streaming;
  writeText($('setupStream'),setupStreamActive?'Stop stream':'Start stream');
  $('setupStream').disabled=captureBusy(d);
 }
 const warning=d.log_write_error||d.warning||'';
 writeText($('telemetryNotice'),warning);
 tone($('telemetryNotice'),d.log_write_error?'danger':'caution');
 $('telemetryNotice').hidden=!warning;
 if(page==='live')renderLive(d);
 if(page==='track')renderTrack(d);
 if((page==='live'||page==='track')&&d.run_metadata?.next_run_id)writeText($('nextRun'),d.run_metadata.next_run_id);
 if(page==='setup'){
  gateEditor.update(d);
  latestSteering=d.steering;
  steeringLogging=captureBusy(d);
  if(!steeringCalibrationLoaded&&latestSteering?.calibration)fillSteeringCalibration(latestSteering.calibration);
  steeringControls.forEach(btn=>btn.disabled=!latestSteering?.enabled||steeringLogging);
  recordingLocks.forEach(btn=>btn.disabled=steeringLogging);
 }
 const busy=captureBusy(d);
 if(page==='sessions'&&sessionCaptureBusy&&!busy)loadLibrary().catch(()=>{});
 sessionCaptureBusy=busy;
 if(page==='sensors')renderSensorChannels(d);
}
function renderOffline(){
 lastPacket=null;
 replayControl.hidden=$('replayPanel').hidden=true;
 if(showingReplay&&page==='track'){lapTiming.reset();traceView.reset();showLapPicker(false);renderTrack({});}
 else lapTiming?.interrupt();
 showingReplay=null;
 lastCaptureState='';
 writeText($('connectionState'),'Panel offline');
 tone($('connectionDot'),'danger');
 paintSample($('status'),'Logger unknown','','danger');
 $('recordingElapsed').hidden=true;
 $('logControl').disabled=true;
 $('setupStream').disabled=true;
 writeText($('telemetryNotice'),'Cannot reach the logger. Check your connection to the car Wi-Fi.');
 tone($('telemetryNotice'),'danger');
 $('telemetryNotice').hidden=false;
 if(page==='live'){
  for(const {number,sample} of liveRows.values()){
   writeText(number,'—');
   paintSample(sample,'Offline');
  }
  for(const id of ['imuState','canState','arduinoState','flowState','liveLogHealth','liveCpu'])paintSample($(id),'Unavailable');
  $('liveReadiness').hidden=true;
  $('liveDestinationRow').hidden=true;
 }
 if(page==='track'){
  for(const id of ['speed','trackEngineRpm','trackCoolantTemp','currentTime','deltaTime'])writeText($(id),'—');
  for(const id of ['speed','trackEngineRpm','trackCoolantTemp']){
   $(id).title='Offline';
   trackInstruments?.warn(id,SRTTrackInstruments.vnWarning('', 'Offline'));
  }
  tone($('deltaTime'),'neutral');$('deltaTime').classList.toggle('small',false);
  paintSample($('trackSample'),'Offline');
  trackInstruments?.update({},'Offline','Offline','Offline');
  traceView.markStale();
  $('traceLiveStatus').hidden=!traceView.hasHistory();
  $('runReadiness').hidden=true;
  $('trackFaults').hidden=true;
 }
 if(page==='setup'){
  gateEditor.offline();
  latestSteering=null;
  steeringControls.forEach(btn=>btn.disabled=true);
  recordingLocks.forEach(btn=>btn.disabled=true);
 }
 telemetryOffline=true;
 refreshSensorTree();
}
async function tick(){
 const started=performance.now();
 const selection=replaySelection;
 ticking=true;
 try {
  let url=page==='track'?'/api/latest?track=1':'/api/latest';
  const scanId=replayWorkspace&&(replayAnchor?.id||lastPacket?.replay?.id);
  if(scanId&&replayLapScan?.id!==scanId){
   const message='Scanning recording…';
   if(!replayChoose.disabled){writeText(replayLoadStatus,message);tone(replayLoadStatus,'neutral');}
   const data=await api('/api/replay/gps?replay='+encodeURIComponent(scanId)).catch(()=>null);
   const samples=data?.samples||[], testType=data?.test_type||'';
   const timing=data?SRTLapTiming.scanReplayLaps(samples,testType):null;
   replayLapScan={id:scanId,timing,samples,testType,events:data?.events||[],failed:!data};
   if(replayLoadStatus.textContent===message){
    writeText(replayLoadStatus,data?'':'Could not load lap and event markers');
    tone(replayLoadStatus,data?'neutral':'danger');
   }
  }
  if(selection!==replaySelection)return;
  if(replayWorkspace&&replayAnchor?.id){
   const position=replayPlayhead();
   if(replayAnchor.at===null){
    replayAnchor.at=Date.now();
    saveReplayAnchor();
   }
   const separator=page==='track'?'&':'?';
   url+=separator+'replay='+encodeURIComponent(replayAnchor.id)+'&at='+position;
  }
  const d=await api(url,undefined,{timeout:2000}).catch(()=>null);
  if(selection!==replaySelection)return;
  if(d){
   if(replayWorkspace&&replayAnchor&&replayAnchor.id!==d.replay?.id){
    replayAnchor=null;
    saveReplayAnchor();
   }else if(d.replaying&&replayAnchor?.playing&&d.replay_position_s>=d.replay.duration_s){
    replayAnchor.position=d.replay.duration_s;
    replayAnchor.playing=false;
    saveReplayAnchor();
   }
   renderTelemetry(d);
  }else renderOffline();
 } finally {
  ticking=false;
  const playing=lastPacket?.replaying&&replayAnchor?.playing;
  const needsScan=replayWorkspace&&lastPacket?.replay&&lastPacket.replay.id!==replayLapScan?.id;
  const period=document.hidden?1500:playing?1000/lastPacket.replay.hz:lastPacket?.replaying?750:
   ['live','track'].includes(page)?250:['sensors','setup'].includes(page)?500:1000;
  tickTimer=setTimeout(tick,selection!==replaySelection||needsScan?0:Math.max(0,period-(performance.now()-started)));
 }
}
function sessionDate(session) {
 const {date_source, sensor_start_time_utc, start_time_local, start_time_pi_clock}=session.metadata;
 const runName=session.name.match(/^VN300_(\d{4}-\d{2}-\d{2})(?:_(\d{2})-(\d{2})-(\d{2}))?(?:_|$)/i);
 const runTime=runName?.[2]?runName[1]+'T'+runName.slice(2).join(':')+'Z':runName?.[1];
 const starts=[date_source==='vn300_utc'?sensor_start_time_utc:null,start_time_local,start_time_pi_clock];
 const start=starts.find(value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}/.test(value)&&
  (!runName||value.slice(0,10)===runName[1])&&Number.isFinite(Date.parse(value)))||runTime;
 if(start&&Number.isFinite(Date.parse(start)))return {day:start.slice(0,10),time:Date.parse(start)};
 const modified=new Date(session.modified*1000);
 return Number.isFinite(modified.getTime())?{day:modified.toISOString().slice(0,10),time:modified.getTime()}:{day:'',time:0};
}
function sessionFilterOptions(id, label, values) {
 const select=$(id), selected=select.value, options=new Map();
 for(const value of values) {
  if(value&&!options.has(value.toLowerCase()))options.set(value.toLowerCase(),value);
 }
 const choices=[...options].sort((a,b)=>a[1].localeCompare(b[1]));
 select.innerHTML=`<option value="">${label}</option>`+
  choices.map(([key,value])=>`<option value="${esc(key)}">${esc(value)}</option>`).join('');
 select.value=options.has(selected)?selected:'';
}
function renderSessions(){
 const query=$('sessionSearch').value.trim().toLowerCase(), origin=$('sessionOrigin').value;
 const direction=$('sessionSort').value==='oldest'?1:-1;
 const rows=library.sessions.map(s=>{
  const m=s.metadata.run_metadata||{};
  return {s,date:sessionDate(s),driver:String(m.driver??'').trim(),course:String(m.course??'').trim(),
   type:String(m.test_type??'').trim()};
 });
 sessionFilterOptions('sessionDriver','All drivers',rows.map(row=>row.driver));
 sessionFilterOptions('sessionCourse','All courses',rows.map(row=>row.course));
 sessionFilterOptions('sessionType','All test types',rows.map(row=>row.type));
 const driver=$('sessionDriver').value, course=$('sessionCourse').value, type=$('sessionType').value;
 const filterCount=[driver,course,type,origin].filter(Boolean).length;
 writeText($('sessionFilterSummary'),filterCount?`Filter sessions (${filterCount} active)`:'Filter sessions');
 const order=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});
 const sessions=rows.filter(row=>
  (!origin||row.s.origin===origin)&&(!driver||row.driver.toLowerCase()===driver)&&
  (!course||row.course.toLowerCase()===course)&&(!type||row.type.toLowerCase()===type)&&
  (!query||JSON.stringify([row.s.name,row.s.metadata,row.date.day]).toLowerCase().includes(query))
 ).sort((a,b)=>{
  if(!a.date.day||!b.date.day)return Number(!a.date.day)-Number(!b.date.day);
  return direction*(order.compare(a.date.day,b.date.day)||a.date.time-b.date.time||order.compare(a.s.name,b.s.name));
 });
 $('sessionCount').textContent=`Showing ${sessions.length} of ${rows.length} ${rows.length===1?'session':'sessions'}`;
 $('sessionList').innerHTML=sessions.length?sessions.map(({s,date,driver,course,type})=>{
  const ld=s.primary_log;
  const actions=s.active?'<span class="job-state">Recording / flushing</span>':[
   ld?`<a class="button" href="/api/files/${ld.id}">Download .ld</a>`:'',
   s.recovery_available?`<button type="button" data-recover-session="${s.id}" ${recoveringSession?'disabled':''}>Recover .ld</button>`:'',
   s.files.length?`<button type="button" class="secondary" data-download-session="${s.id}">${ld?'Download ZIP':'Download session'}</button>`:'',
   s.has_timeline?`<a class="button secondary" href="/timeline?session=${s.id}">View timeline</a>`:'',
   s.analyzable?`<a class="button secondary" href="/analysis?session=${s.id}">Analyze</a>`:''
  ].join('');
  const status=s.active?'':s.metadata.recovery?'Recovered from an interrupted run. Check the recording for gaps.':s.recovery_available?'Interrupted capture available. Recover it between recordings.':s.metadata.clean_stop===false?'Session was interrupted. Check the recording for gaps.':'';
  const links=s.files.map(f=>{
   const label=`${esc(f.name)} · ${bytes(f.size)}`;
   return s.active?`<span>${label}</span>`:`<a href="/api/files/${f.id}">${label}</a>`;
  }).join('');
  const size=bytes(s.files.reduce((n,f)=>n+f.size,0));
  const details=links?`<details><summary>Files (${s.files.length})</summary><div class="file-list">${links}</div></details>`:'';
  const source={current:'Current storage','pi-local':'Pi local',imported:'Imported'}[s.origin]||s.origin;
  return `<article class="session-card">
   <header class="page-heading"><h3>${esc(s.name)}</h3><div class="actions">${actions}</div></header>
   <dl class="session-fields">
    <div><dt>Date</dt><dd class="technical">${date.day?`<time datetime="${date.day}">${date.day}</time>`:'—'}</dd></div>
    <div><dt>Driver</dt><dd>${esc(driver||'Unassigned')}</dd></div>
    <div><dt>Course / test</dt><dd>${esc(course||type||'—')}</dd></div>
    <div><dt>${esc(source||'Storage')}</dt><dd class="technical">${s.files.length} files · ${size}</dd></div>
   </dl>
   ${status?`<p class="bad">${status}</p>`:''}${s.metadata_error?`<p class="bad">${esc(s.metadata_error)}</p>`:''}${details}
  </article>`;
 }).join(''):`<div class="empty">${library.sessions.length?'No sessions match this filter.':'No saved sessions found. Start a recording in Live, or import saved logs below.'}</div>`;
}
function renderSessionPicker(prefix){
  const sessions=library.sessions.filter(s=>s.analyzable);
  $(prefix+'Sessions').innerHTML=sessions.length?sessions.map(s=>`<label class="session-option"><input type="checkbox" value="${s.id}" ${savedSelection.has(s.id)?'checked':''} ${s.active?'disabled':''}><span>${esc(s.name)}<small>${esc(s.metadata.run_metadata?.driver||'Unassigned')} · ${esc(s.origin)}${s.active?' · recording':''}</small></span></label>`).join(''):'<div class="empty">No analyzable sessions. Import an LD or legacy VN300 CSV in Sessions, or finish a recording.</div>';
  $(prefix+'Sessions').querySelectorAll('input').forEach(input=>input.onchange=()=>{if(input.checked)savedSelection.add(input.value);else savedSelection.delete(input.value);rememberSelection();});
}
async function loadLibrary(){
 library=await api('/api/sessions');
 if(page==='sessions')renderSessions();
 if(page==='analysis'||page==='models')renderSessionPicker(page);
}
$('sessionSearch').oninput=renderSessions;
['sessionSort','sessionDriver','sessionCourse','sessionType','sessionOrigin'].forEach(id=>$(id).onchange=renderSessions);
$('refreshSessions').onclick=async()=>{try{await loadLibrary();}catch(e){notice(e.message);}};
$('sessionList').addEventListener('click',async event=>{
 const button=event.target.closest('[data-recover-session]');
 if(!button||recoveringSession)return;
 recoveringSession=button.dataset.recoverSession;
 $('sessionRecoveryStatus').textContent='Rebuilding .ld…';
 renderSessions();
 try{
  const saved=await api(`/api/sessions/${recoveringSession}/recover`,{},{timeout:300000});
  $('sessionRecoveryStatus').textContent=`Recovered ${saved.name}.`;
  await loadLibrary();
 }catch(e){$('sessionRecoveryStatus').textContent=e.name==='AbortError'?'Recovery is taking longer than expected. Refresh the library to check for the file.':e.message;}
 finally{recoveringSession=null;renderSessions();}
});
$('importButton').onclick=async()=>{
 const files=[...$('importFiles').files], btn=$('importButton'); if(!files.length){$('importStatus').textContent='Choose saved files first.';return;}
 btn.disabled=true;
 try{for(const file of files){$('importStatus').textContent=`Importing ${file.name}…`;await api('/api/import?name='+encodeURIComponent(file.name),undefined,{method:'POST',body:file,timeout:120000});}
  $('importStatus').textContent='Files imported.'; $('importFiles').value=''; await loadLibrary();
 }catch(e){$('importStatus').textContent=e.message;}finally{btn.disabled=false;}
};
const toolDescriptions={
 laps:'Uses saved timing gates when available. Without gates, compares whole sessions.',
 gg:'CSVs need speed (mph), longitudinal and lateral G, and position uncertainty.',
 'tire-model':'Uses a measured G-G envelope. Assumes fixed loads, temperature, and grip.',
 'minimum-lap':'Uses the recorded line to estimate a quasi-steady-state lower bound. Reference CSVs need GPS, speed (m/s), longitudinal and lateral G, and yaw rate.',
 'tire-comparison':'Compares both fits at matched pressure, camber, load, and grip.'
};
function fieldLabel(name){const labels={laps:'Lap & sector analysis',gg:'G-G plots', 'tire-model':'Theoretical tire envelope','minimum-lap':'Minimum-lap model','tire-comparison':'Tire comparison',normal_load_n:'Normal load per tire (N)',pressure_kpa:'Pressure (kPa)',camber_deg:'Camber (deg)',reference_start_row:'Reference start row (zero-based)',reference_samples:'Reference sample count',reference_duration_s:'Reference duration (s)',tir:'LC0 tire fit (.TIR)',lc0_tir:'LC0 tire fit (.TIR)',r20_tir:'R20 tire fit (.TIR)',driver_envelope:'Measured driver envelope CSV',reference_csv:'Reference telemetry CSV',auto_sectors:'Sector count',min_lap_seconds:'Minimum lap / gate gap (s)',ellipse_exponent:'Ellipse exponent',driver_order:'Driver names in sorted session order',can_bitrate:'CAN bitrate (bit/s)',can_auto_log_enable:'Enable automatic RPM logging',can_auto_log_rpm:'Automatic logging threshold (RPM)',can_auto_log_stop_delay:'Automatic logging stop delay (s)',arduino_reference_voltage:'Arduino reference voltage (V)',steering_baud:'Arduino baud (bit/s)',baud:'VN300 baud (bit/s)',port:'VN300 serial device',steering_port:'Arduino serial device',mass_flow_enable:'Enable Pi I²C mass flow',mass_flow_i2c_bus:'Mass flow I²C bus',mass_flow_sample_hz:'Mass flow sample rate (Hz)'};return labels[name]||name.replaceAll('_',' ').replace(/\b\w/g,c=>c.toUpperCase());}
function inputFor(field,prefix,value){
 const id=prefix+'_'+field.name, common=`id="${id}" name="${field.name}" ${field.required?'required':''}`;
 if(field.type==='bool')return `<input type="checkbox" ${common} ${value?'checked':''}>`;
 if(field.choices)return `<select ${common}><option value="">Automatic / saved</option>${field.choices.map(v=>`<option value="${esc(v)}" ${value===v?'selected':''}>${esc(v)}</option>`).join('')}</select>`;
 if(field.type==='file'){
  const options=field.name==='propulsion_root'?library.sessions.filter(s=>s.analyzable&&!s.active).map(s=>({id:s.id,name:s.name})):library.inputs.filter(f=>{
   if(field.name.includes('tir'))return f.name.toLowerCase().endsWith('.tir');
   if(field.name==='driver_envelope')return ['angle_center_deg','lateral_g','longitudinal_g'].every(column=>(f.columns||[]).includes(column));
   if(field.name==='reference_csv')return ['Speed_mps','Longitudinal_G','Lateral_G','Latitude_deg','Longitude_deg'].every(column=>(f.columns||[]).includes(column))&&(f.columns||[]).some(column=>['Common_AngularRate_Z_rps','Imu_AngularRate_Z_rps'].includes(column));
   if(field.name==='lap_summary')return ['lap_number','lap_time_s','sector_1_s','sector_2_s','sector_3_s'].every(column=>(f.columns||[]).includes(column));
   return f.name.toLowerCase().endsWith('.csv');
  });
  return `<select ${common}><option value="">${options.length?'Select input file':'Missing input — import in Sessions'}</option>${options.map(f=>`<option value="${f.id}">${esc(f.name)}${f.origin?' · '+esc(f.origin):''}</option>`).join('')}</select>`;
 }
 return `<input ${common} type="${field.type==='number'&&!field.multiple?'number':'text'}" ${field.type==='number'&&!field.multiple?`step="${field.integer?'1':'any'}"`:''} value="${esc(value??'')}" ${field.multiple?'placeholder="Comma-separated values"':''}>`;
}
function fieldHTML(field,prefix,value){
 const input=inputFor(field,prefix,value);
 const control=field.type==='bool'?`<span class="checkbox-control">${input}</span>`:input;
 return `<label${field.help?` title="${esc(field.help)}"`:''}><span>${esc(fieldLabel(field.name))}${field.required?' <span class="required">(required)</span>':''}</span>${control}</label>`;
}
function renderTool(prefix){
 const command=$(prefix+'Command').value, spec=commands[command]; if(!spec)return;
 $(prefix+'Intro').innerHTML=`<details class="tool-notes"><summary>Input requirements &amp; assumptions</summary><p>${esc(toolDescriptions[command])}</p></details>${spec.missing_dependencies.length?`<p class="notice">Missing dependencies: ${esc(spec.missing_dependencies.join(', '))}.</p>`:''}`;
 const primaryNames=['auto_sectors','driver_order','metadata','driver_map','speed_min_mph','speed_max_mph','gps_uncertainty_max_m','normal_load_n','pressure_kpa','camber_deg','ellipse_exponent','grip_scales','grip_scale','track_grip_scale'];
 const primary=spec.fields.filter(f=>f.required||primaryNames.includes(f.name)), advanced=spec.fields.filter(f=>!primary.includes(f));
 const html=fields=>fields.map(f=>fieldHTML(f,prefix,Array.isArray(f.default)?f.default.join(', '):f.default)).join('');
 $(prefix+'Parameters').innerHTML=`<div class="form parameter-form">${html(primary)}</div>${advanced.length?`<details><summary>Advanced parameters</summary><div class="form parameter-form">${html(advanced)}</div></details>`:''}`;
 $(prefix==='models'?'runModel':'runAnalysis').disabled=!!spec.missing_dependencies.length;
}
function readFields(container,fields,prefix){const params={}; for(const field of fields){const el=$(prefix+'_'+field.name);if(!el)continue;
 if(field.type==='bool'){params[field.name]=el.checked;continue;}
 if(el.value.trim()==='')continue;
 params[field.name]=field.type==='number'?(field.multiple?el.value.split(/[\s,]+/).filter(Boolean).map(Number):Number(el.value)):el.value;
 }return params;}
for(const prefix of ['analysis','models']){
 $(prefix+'Command').onchange=()=>renderTool(prefix);
 $(prefix+'Form').onsubmit=async event=>{
  event.preventDefault(); const command=$(prefix+'Command').value, button=$(prefix==='models'?'runModel':'runAnalysis');button.disabled=true;
  const selected=[...$(prefix+'Sessions').querySelectorAll('input:checked:not(:disabled)')].map(el=>el.value);
  try{const d=await api('/api/jobs',{command,sessions:selected,params:readFields(prefix+'Parameters',commands[command].fields,prefix)});$(prefix+'Status').textContent=`Job ${d.id.slice(0,8)} queued. It will wait while recording.`;await loadJobs();}
  catch(e){$(prefix+'Status').textContent=e.message;}finally{button.disabled=false;}
 };
}
function jobHTML(job){
 const done=job.state==='complete', active=['queued','running','paused'].includes(job.state);
 const source=job.sessions.map(s=>s.name).join(' / ')||job.inputs.map(f=>f.name).join(' / ')||'Model';
 const renderFile=f=>`<a href="${esc(f.url)}?download=1">Export ${esc(f.name)}</a>${f.name.endsWith('.html')?`<button type="button" class="secondary view-result" data-job="${job.id}" data-url="${esc(f.url)}">View ${esc(f.name)}</button>`:''}`;
 const reports=job.files.filter(f=>f.name.endsWith('.html'));
 const exports=job.files.filter(f=>!f.name.endsWith('.html'));
 const files=reports.map(renderFile).join('')+(exports.length?`<details class="exports"><summary>CSV, JSON &amp; other exports (${exports.length})</summary><div class="file-list">${exports.map(renderFile).join('')}</div></details>`:'');
 const lastLine=(job.log||'').trim().split('\n').slice(-1)[0];
 return `<article class="job-card" data-job="${job.id}"><div class="job-title"><h3>${esc(fieldLabel(job.command))} <small>/${job.id.slice(0,8)}</small></h3><span class="job-state">${esc(job.state)}</span></div><p>${esc(source)}<br>${esc(new Date(job.created*1000).toLocaleString())} · ${esc(job.progress)}</p>${active?`<progress aria-label="${esc(job.progress)}"></progress><p>${esc(lastLine||'Waiting for the worker')}</p><button type="button" class="secondary cancel-job" data-job="${job.id}">Cancel job</button>`:''}${job.error?`<p class="bad">${esc(job.error)}</p>`:''}<div class="file-list">${done?files:''}</div><details class="worker-details"><summary>Parameters, inputs &amp; worker output</summary><pre>${esc(JSON.stringify(job.params,null,2))}\n${esc(job.log||'No worker output yet.')}</pre></details>${openedReports[job.id]?`<iframe class="result-view" title="Analysis result" sandbox="allow-scripts" src="${esc(openedReports[job.id])}"></iframe>`:''}</article>`;
}
async function loadJobs(){
 const d=await api('/api/jobs'); const key=JSON.stringify(d); if(key===lastJobRender)return; lastJobRender=key;
 const open=new Set([...document.querySelectorAll('.job-card .worker-details[open]')].map(el=>el.closest('.job-card').dataset.job));
 for(const prefix of ['analysis','models']){
  const jobs=d.jobs.filter(j=>prefix==='analysis'?['laps','gg'].includes(j.command):!['laps','gg'].includes(j.command));
  $(prefix+'Jobs').innerHTML=jobs.length?jobs.map(jobHTML).join(''):'<div class="empty">No jobs yet.</div>';
 }
 document.querySelectorAll('.job-card .worker-details').forEach(el=>el.open=open.has(el.closest('.job-card').dataset.job));
 document.querySelectorAll('.cancel-job').forEach(btn=>btn.onclick=async()=>{btn.disabled=true;try{await api(`/api/jobs/${btn.dataset.job}/cancel`,{});await loadJobs();}catch(e){notice(e.message);btn.disabled=false;}});
 document.querySelectorAll('.view-result').forEach(btn=>btn.onclick=()=>{openedReports[btn.dataset.job]=btn.dataset.url;lastJobRender='';loadJobs().catch(e=>notice(e.message));});
}
function renderDeviceSettings(data){
 const primary=['port','baud','steering_port','steering_baud','parse_mode','arduino_format','steering_calibration','airspeed_calibration','mass_flow_enable','mass_flow_i2c_bus','mass_flow_sample_hz'];
 const fieldsByName=new Map(data.fields.map(field=>[field.name,field]));
 const groups={
  deviceFields:primary.map(name=>fieldsByName.get(name)).filter(Boolean),
  canFields:data.fields.filter(field=>field.name.startsWith('can_')),
  advancedDeviceFields:data.fields.filter(field=>!primary.includes(field.name)&&!field.name.startsWith('can_'))
 };
 for(const [id,fields] of Object.entries(groups)){
  $(id).innerHTML=fields.map(f=>fieldHTML(f,'settings',data.saved[f.name]??f.default)).join('');
 }
 $('settingsFilePath').textContent=data.settings_file;
 $('settingsDataPath').textContent=data.runtime_directory;
 $('settingsEffectiveValues').textContent=JSON.stringify(data.effective,null,2);
 $('effectiveSettings').hidden=false;
 $('settingsForm').onsubmit=async event=>{event.preventDefault();const button=$('settingsForm').querySelector('[type="submit"]');button.disabled=true;try{
  const params=readFields('',data.fields,'settings');for(const f of data.fields){if(!$('settings_'+f.name).value.trim()&&f.type!=='bool')params[f.name]=null;}
  const response=await api('/api/settings',params);$('deviceSettingsStatus').textContent=response.message;
 }catch(e){$('deviceSettingsStatus').textContent=e.message;}finally{button.disabled=false;}};
}
// CAN address and display-unit editor. Drafts survive channel filtering.
let canMapping=null,canMappingSaving=false;
const canMappingDrafts=new Map();
function normalizedCanAddress(value){
 const text=String(value).trim();return /^(?:0x)?[0-9a-f]{1,8}$/i.test(text)?'0x'+parseInt(text,16).toString(16).toUpperCase():text;
}
function canMappingChanges(){
 return (canMapping?.rows||[]).flatMap(row=>{
  const draft=canMappingDrafts.get(row.row_id);if(!draft)return [];
  return normalizedCanAddress(draft.can_id)!==normalizedCanAddress(row.can_id)||draft.display_unit!==row.display_unit?[{row_id:row.row_id,can_id:draft.can_id,display_unit:draft.display_unit}]:[];
 });
}
function updateCanMappingCount(visible){
 const total=canMapping?.rows.length||0,changed=canMappingChanges().length;
 $('canMappingCount').textContent=`${visible??$('canMappingRows').children.length} of ${total} channels${changed?' · '+changed+' edited':''}`;
 $('saveCanMapping').disabled=canMappingSaving||!canMapping?.editable||changed===0;
}
function renderCanMapping(){
 const query=$('canMappingSearch').value.trim().toLowerCase(),rows=canMapping?.rows||[];
 const visible=rows.filter(row=>[row.channel,row.name,row.can_id,row.unit,canMappingDrafts.get(row.row_id)?.can_id].join(' ').toLowerCase().includes(query));
 $('canMappingRows').innerHTML=visible.map(row=>{
  const draft=canMappingDrafts.get(row.row_id)||row,disabled=!canMapping.editable||canMappingSaving;
  return `<tr data-row="${row.row_id}"><td><b>${esc(row.name)}</b><small>${esc(row.channel)}</small></td><td><input name="can_id" aria-label="CAN address for ${esc(row.channel)}" title="${row.extended?'Extended · 29-bit':'Standard · 11-bit'}" value="${esc(draft.can_id)}" pattern="(?:0[xX])?[0-9a-fA-F]{1,8}" maxlength="10" required spellcheck="false" ${disabled?'disabled':''}></td><td>${row.start_bit} start bit · ${row.length_bits} bits<small>${row.signed?'Signed':'Unsigned'} · ${esc(row.byte_order)}-endian</small></td><td>${esc(row.unit)||'Unitless'}</td><td><select name="display_unit" aria-label="Display unit for ${esc(row.channel)}" ${disabled||row.unit_options.length<2?'disabled':''}>${row.unit_options.map(unit=>`<option value="${esc(unit)}" ${unit===draft.display_unit?'selected':''}>${esc(unit)||'Unitless'}</option>`).join('')}</select></td></tr>`;
 }).join('');
 $('canMappingEmpty').hidden=visible.length>0;
 $('downloadCanMap').title=canMapping?.path||'';
 $('downloadCanMap').hidden=!rows.length;
 $('reloadCanMapping').disabled=canMappingSaving;
 updateCanMappingCount(visible.length);
}
async function loadCanMapping(){
 $('reloadCanMapping').disabled=true;
 try{canMapping=await api('/api/can_mapping');canMappingDrafts.clear();renderCanMapping();$('canMappingStatus').textContent=canMapping.reason||'';}
 catch(e){$('canMappingStatus').textContent=e.message;}
 finally{$('reloadCanMapping').disabled=false;}
}
$('canMappingSearch').oninput=()=>renderCanMapping();
$('reloadCanMapping').onclick=()=>loadCanMapping();
$('canMappingRows').oninput=event=>{
 const tr=event.target.closest('tr[data-row]');if(!tr)return;
 const row=Number(tr.dataset.row);
 canMappingDrafts.set(row,{can_id:tr.querySelector('[name=can_id]').value,display_unit:tr.querySelector('[name=display_unit]').value});
 $('canMappingStatus').textContent='Unsaved changes.';updateCanMappingCount();
};
$('canMappingRows').onchange=$('canMappingRows').oninput;
$('canMappingForm').onsubmit=async event=>{
 event.preventDefault();if(canMappingSaving||!canMapping?.editable)return;
 const changes=canMappingChanges();if(!changes.length)return;
 canMappingSaving=true;renderCanMapping();$('canMappingStatus').textContent='Saving mappings and units…';
 try{canMapping=await api('/api/can_mapping',{revision:canMapping.revision,changes});canMappingDrafts.clear();$('canMappingStatus').textContent=canMapping.message;}
 catch(e){$('canMappingStatus').textContent=e.message;}
 finally{canMappingSaving=false;renderCanMapping();}
};
$('airForm').onsubmit=async event=>{event.preventDefault();try{const d=await api('/api/airspeed_calibration',JSON.parse($('airCalibration').value));$('airStatus').textContent=d.message;}catch(e){$('airStatus').textContent=e.message;}};
$('airExample').onclick=async()=>{try{$('airCalibration').value=JSON.stringify(await api('/examples/airspeed_calibration.example.json'),null,2);$('airStatus').textContent='Example loaded. Save to apply.';}catch(e){$('airStatus').textContent=e.message;}};
function mountVehicleInfo(){
 const form=$('vehicleInfoForm'), fields=$('vehicleInfoFields'), status=$('vehicleInfoStatus');
 const inputs=new Map();
 for(const input of form.querySelectorAll('input')){
  if(!inputs.has(input.name))inputs.set(input.name,[]);
  inputs.get(input.name).push(input);
 }
 let saved;
 function feedback(message,color='neutral'){writeText(status,message);tone(status,color);}
 async function load(){
  feedback('Loading vehicle info…');
  try{
   saved=await api('/api/vehicle_info');
   for(const [name,group] of inputs){
    const value=saved[name]??saved.values[name];
    group.forEach((input,index)=>input.value=(Array.isArray(value)?value[index]:value)??'');
   }
   fields.disabled=false;
   feedback('');
  }catch(e){feedback(e.message,'danger');}
 }
 load();
 form.oninput=()=>feedback('Unsaved vehicle info','caution');
 form.onsubmit=async event=>{
  event.preventDefault();
  if(!saved||fields.disabled)return;
  const identity={}, values={}, source=form.elements.namedItem('source').value;
  for(const [name,group] of inputs){
   const first=group[0];
   if(first.type==='text'){
    const value=first.value.trim();
    if(value!==saved[name])identity[name]=value;
    continue;
   }
   const readings=group.map(input=>input.value===''?null:input.valueAsNumber);
   const filled=readings.filter(value=>value!==null).length;
   if(filled&&filled!==group.length){
    feedback('Enter every value for '+first.closest('fieldset').dataset.vehicleGroup.toLowerCase()+' or leave all blank.','danger');
    return;
   }
   const value=!filled?null:group.length===1?readings[0]:readings;
   if(JSON.stringify(value)!==JSON.stringify(saved.values[name]??null))values[name]=value;
  }
  if(Object.values(values).some(value=>value!==null)&&!source){feedback('Select the source of the changed values.','danger');return;}
  if(!Object.keys(identity).length&&!Object.keys(values).length){feedback('No changes to save.');return;}
  fields.disabled=true;
  feedback('Saving vehicle info…');
  try{
   await api('/api/vehicle_info',{...identity,values,source});
   saved={...saved,...identity,values:{...saved.values,...values}};
   feedback('Vehicle info saved. Live estimates and new logs use the updated profile.','positive');
  }catch(e){feedback(e.message,'danger');}
  finally{fields.disabled=false;}
 };
}
async function initializePage(){
 try{
  if(page==='vehicle-info'){
   mountVehicleInfo();
   SRTTrackInstruments.mountBrakeScale(document);
  }
  if(['sessions','timeline','analysis','models','setup'].includes(page))await loadLibrary();
  if(page==='sessions'){
   const request=new URLSearchParams(location.search), sid=request.get('download_session');
   if(sid)await archiveDownloads.start({session:sid});
   else if(request.get('download_all')==='1')await archiveDownloads.start({all:true});
   else await archiveDownloads.restore();
  }
  if(page==='timeline')await SRTTimeline.mount({api, sessions:library.sessions, initialSession});
  if(['analysis','models'].includes(page)){commands=(await api('/api/analysis')).commands;renderTool(page);await loadJobs();}
  if(page==='setup'){
   renderDeviceSettings(await api('/api/settings'));
   await loadCanMapping();
   const air=await api('/api/airspeed_calibration');$('airCalibration').value=air.calibration?JSON.stringify(air.calibration,null,2):'';
   $('canLibrary').innerHTML=library.inputs.filter(f=>f.name.toLowerCase().endsWith('.dbc')||(f.columns||[]).includes('can_id')).map(f=>`<p class="inline-file">${esc(f.name)} <button type="button" class="secondary use-can-file" data-id="${f.id}" data-kind="${f.name.toLowerCase().endsWith('.dbc')?'can_dbc':'can_signal_map'}">Use for CAN</button></p>`).join('');
   document.querySelectorAll('.use-can-file').forEach(btn=>btn.onclick=async()=>{try{const d=await api('/api/input_path?id='+btn.dataset.id);$('settings_'+btn.dataset.kind).value=d.path;$('deviceSettingsStatus').textContent='Input selected. Save device settings to keep it.';}catch(e){notice(e.message);}});
  }
 }catch(e){
  notice(e.message);
  if(page==='sessions')writeText($('sessionCount'),'Could not load the session library.');
  if(page==='timeline')writeText($('timelineStatus'),'Could not load recordings.');
 }
}
async function pollJobs(){if(['analysis','models'].includes(page)){try{await loadJobs();}catch(e){notice(e.message);}setTimeout(pollJobs,2000);}}
initializePage().then(()=>{
 if(['analysis','models'].includes(page))pollJobs();
 if(location.hash.length>1)document.getElementById(location.hash.slice(1))?.scrollIntoView({block:'start'});
});

// Shared storage is queried at 5 s; CAN details at 1 s only on Sensors.
async function pollStorage(){
 const system=$('globalStorage'), logs=$('logStorage'), meter=$('storageMeter');
 try{
  const d=await api('/api/storage',undefined,{timeout:4000}), v=d.system;
  meter.hidden=!(v?.total_bytes>0&&Number.isFinite(v.free_bytes));
  if(!meter.hidden){
   writeText(system,`${(v.free_bytes/2**30).toFixed(1)} / ${(v.total_bytes/2**30).toFixed(1)} GiB free`);
   meter.max=v.total_bytes;
   meter.value=v.free_bytes;
   }else writeText(system,'Unavailable');
  writeText(logs,d.logs?.total_bytes>0&&Number.isFinite(d.logs.free_bytes)?`${(d.logs.free_bytes/2**30).toFixed(1)} GiB free`:'Unavailable');
  logs.title=d.logs?.path||'';
 }catch(e){
  writeText(system,'Unavailable');
  writeText(logs,'Unavailable');
  logs.title='';
  meter.hidden=true;
 }finally{
  setTimeout(pollStorage,5000);
 }
}
let sensorPacket=null,canSnapshot=null,telemetryOffline=false,canOffline=false;
const canScalingDrafts=new Map();
let canScalingBusy=false;
const sensorTreeView=page==='sensors'?SRTSensors.createTree($('sensorTree')):null;
function refreshSensorTree(){
 if(page!=='sensors')return;
 const query=$('sensorSearch').value;
 const nodes=SRTSensors.buildTree(sensorPacket||{},canSnapshot||{},{query,drafts:canScalingDrafts,scalingBusy:canScalingBusy,telemetryOffline,canOffline});
 sensorTreeView.render(nodes,{filtering:!!query.trim(),query:query.trim()});$('sensorTreeEmpty').hidden=nodes.length>0;
}
function renderSensorChannels(d){sensorPacket=d;telemetryOffline=false;refreshSensorTree();}
function renderCan(){refreshSensorTree();}
$('sensorTree').oninput=event=>{const form=event.target.closest('.can-scaling');if(form)canScalingDrafts.set(form.dataset.key,{multiplier:form.elements.multiplier.value,divider:form.elements.divider.value});};
$('sensorTree').onsubmit=async event=>{
 const form=event.target.closest('.can-scaling');if(!form)return;event.preventDefault();if(canScalingBusy)return;
 const key=form.dataset.key,multiplier=Number(form.elements.multiplier.value),divider=Number(form.elements.divider.value);
 if(!Number.isFinite(multiplier)||!Number.isFinite(divider)||divider===0){$('canScalingStatus').textContent='Use finite values; divider cannot be zero.';return;}
 canScalingBusy=true;form.querySelector('button').disabled=true;
 try{const response=await api('/api/can_scaling',{key,multiplier,divider});canScalingDrafts.delete(key);
  const row=canSnapshot?.signals.find(row=>row.key===key);if(row)Object.assign(row,response.signal||{scaling:response.scaling,display_value:row.value*multiplier/divider});
  $('canScalingStatus').textContent='Display scaling saved.';
 }catch(e){$('canScalingStatus').textContent=e.message;}finally{canScalingBusy=false;form.querySelector('button').disabled=false;refreshSensorTree();}
};
async function pollCan(){try{canSnapshot=await api('/api/can',undefined,{timeout:2000});canOffline=false;renderCan();}catch(e){canOffline=true;renderCan();}finally{setTimeout(pollCan,1000);}}
$('sensorSearch').oninput=refreshSensorTree;
$('sensorExpand').onclick=()=>sensorTreeView.expandAll();
$('sensorCollapse').onclick=()=>sensorTreeView.collapseAll();
if(page==='live')pollStorage();
if(page==='sensors')pollCan();
if(page==='setup')loadConfig();
if(page==='live'||page==='track')loadRunMetadata();
tick();
