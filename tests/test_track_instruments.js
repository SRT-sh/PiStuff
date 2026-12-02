const assert = require('node:assert/strict');
const track = require('../web/track-instruments.js');

const oldGG = {x:30, y:30, time:1};
const recentGG = {x:31, y:30, time:2};
const otherGG = {x:41, y:30, time:3};
assert.equal(track.nearestGGSample([oldGG, recentGG, otherGG], 30, 30), recentGG);
assert.equal(track.nearestGGSample([recentGG, otherGG], 42, 30), otherGG);
assert.equal(track.nearestGGSample([otherGG], 10, 10), otherGG);
assert.equal(track.nearestGGSample([], 10, 10), undefined);
const firstGG = track.smoothGGSample(null, 0, 0, 1);
const smoothedGG = track.smoothGGSample(firstGG, 1, -1, 1.05);
assert.equal(smoothedGG.lat, 1);
assert.equal(smoothedGG.long, -1);
assert.ok(smoothedGG.plotLat > 0 && smoothedGG.plotLat < 1);
assert.equal(smoothedGG.plotLong, -smoothedGG.plotLat);
assert.equal(track.smoothGGSample(smoothedGG, 2, -1, 3).plotLat, 2);

assert.equal(track.validScale({min:10,max:1000}), true);
assert.equal(track.validScale({min:20,max:20}), false);
assert.equal(track.validScale({min:-1,max:20}), false);
assert.equal(track.fill(500,0,1000), .5);
assert.equal(track.fill(100,200,500), 0);
assert.equal(track.fill(600,200,500), 1);
assert.equal(track.decodedSignal({value:0,age_s:.05},'Live',2).value, 0);
assert.deepEqual(track.decodedSignal({value:5,age_s:2},'Live',2), {state:'Stale'});
assert.deepEqual(track.decodedSignal({value:5,age_s:.1},'Disconnected',2), {state:'Disconnected'});
assert.deepEqual(track.decodedSignal({value:null,age_s:0},'Live',2), {state:'Invalid'});
assert.deepEqual(track.canWarning({},'coolantTemp','Engine coolant','Unavailable'),
  {reason:'No CAN adapter data',tone:'danger'});
assert.deepEqual(track.canWarning({can:{status:'online'}},'coolantTemp','Engine coolant','Unavailable'),
  {reason:'Missing engine coolant CAN channel',tone:'danger'});
assert.equal(track.canWarning({can:{status:'online'},track_can:{coolantTemp:{invalid_unit:'°C',source_unit:'V'}}},
  'coolantTemp','Engine coolant','Invalid').tone,'caution');
assert.equal(track.canWarning({replaying:true},'coolantTemp','Engine coolant','Unavailable').tone,'danger');
assert.equal(track.canWarning({replaying:true,track_can:{coolantTemp:{value:null}}},
  'coolantTemp','Engine coolant','Invalid').tone,'caution');
assert.equal(track.vnWarning('ground speed','Live',false,false).tone,'danger');
assert.equal(track.vnWarning('ground speed','Live',false,true).tone,'caution');

const yaw = track.rotateBody([90,0,0])([1,0,0]);
const pitch = track.rotateBody([0,90,0])([1,0,0]);
const roll = track.rotateBody([0,0,90])([0,1,0]);
for (const [vector, expected] of [[yaw,[0,1,0]],[pitch,[0,0,-1]],[roll,[0,0,1]]]) {
  vector.forEach((value, i) => assert.ok(Math.abs(value-expected[i]) < 1e-10));
}
const sample = track.motion({Common_YPR_Yaw_deg:42,Pitch_deg:0,Roll_deg:-2,Common_AngularRate_Z_rps:.5,
  Attitude_LinBodyAcc_X_mps2:9.80665,Attitude_LinBodyAcc_Y_mps2:0,Attitude_LinBodyAcc_Z_mps2:-9.80665});
assert.deepEqual(sample.angles,[42,0,-2]);
assert.equal(sample.yawRate,.5);
assert.deepEqual(sample.acceleration,[1,0,-1]);
assert.equal(sample.accelerationLabel,'Linear acceleration');
assert.deepEqual(track.motion({Longitudinal_G:.2}).acceleration,[.2,undefined,undefined]);
assert.equal(track.gpsCourse({Vel_N_mps:10,Vel_E_mps:0,Gnss1Fix:3}),0);
assert.equal(track.gpsCourse({Vel_N_mps:10,Vel_E_mps:10,Gnss1Fix:3}),45);
assert.equal(track.gpsCourse({Vel_N_mps:0,Vel_E_mps:-10,VelUncertainty_mps:.3}),-90);
assert.equal(track.gpsCourse({Vel_N_mps:.2,Vel_E_mps:-.6}),undefined);
assert.equal(track.gpsCourse({Vel_N_mps:0,Vel_E_mps:-10,Gnss1Fix:1}),undefined);
assert.equal(track.gpsCourse({Vel_N_mps:2,Vel_E_mps:2,VelUncertainty_mps:1.2}),undefined);
assert.equal(track.angleDelta(179,-179),2);
assert.equal(track.angleDelta(-179,179),-2);
assert.ok(track.damp(0,1,.03,.08)>0 && track.damp(0,1,.03,.08)<1);
const estimated = track.wheelMotion({Speed_mps:10},undefined,.5,
  {wheelFL:{value:0,age_s:0},wheelFR:{value:1800,age_s:0}},'Live',2);
assert.ok(estimated.rates.every(rate => Math.abs(rate - 10 / (2 * Math.PI * .235)) < 1e-10));
assert.equal(estimated.steer, Math.atan(1.55 * .5 / 10) * 180 / Math.PI);
const measured = track.wheelMotion({Speed_mps:10,Longitudinal_G:-.8},-60,undefined,
  {wheelFL:{value:0,age_s:0},wheelFR:{value:12,age_s:0}},'Live',2);
assert.equal(measured.rates[0],0);
assert.ok(measured.rates[1] > measured.rates[2]);
assert.equal(measured.steer,-15);
const fast = track.wheelMotion({Vel_N_mps:null,Vel_E_mps:null,Speed_mps:25},undefined,0,
  {},'Waiting',2,[.25,.25,.3,.3]);
assert.ok(Math.abs(fast.rates[0] - 25 / (2 * Math.PI * .25)) < 1e-10);
assert.ok(fast.rates[2] > 3.4 && fast.rates[2] < fast.rates[0]);
assert.equal(track.steadyReading(-.011,0,.012,.02),0);
assert.equal(track.steadyReading(.015,0,.012,.02),0);
assert.equal(track.steadyReading(-.026,0,.012,.02),0);
assert.equal(track.steadyReading(-.036,0,.012,.02),-.036);
assert.equal(track.steadyReading(.582,.576,.012,.02),.576);
assert.equal(track.steadyReading(undefined,.576,.012,.02),undefined);
console.log('Track pressure scaling, fresh samples, acceleration units and VN300 rotation conventions passed');
