import {test} from 'node:test';
import assert from 'node:assert/strict';
import {serviceIssues} from '../src/service-watch.js';
import {routeTargets} from '../scripts/operator-route-monitor.mjs';
import {mergedSupportQueue} from '../scripts/support-queue.js';
const now=Date.parse('2026-12-24T00:02:00Z');
const lastSuccessAt=new Date(now).toISOString();
const normal={enabled:true,routeReady:true,stale:false,unavailable:false,lastSuccessAt,
  undelivered:0,unassigned:0,overdueDrafts:0,followUp:0,uncertain:0};
test('MAX network evidence comes from the primary timer, and expired samples are unknown',()=>{
  const key='MAX через Москву',bad={sampled:2,down:1,unknown:1};
  const input={network:{checkedAt:lastSuccessAt,targets:{[key]:bad}}};
  assert.deepEqual(mergedSupportQueue(input,null,now).network[key],bad);
  assert.equal(mergedSupportQueue(null,input,now).network[key],null);
  assert.equal(mergedSupportQueue(input,null,now+360000).network[key],null);
});
const state={max:normal,telegram:normal,orders:{...normal,due:0,urgent:0,open:1},
  ready:{ok:true,platform:'max',service:'recipeboibot'},routes:{checkedAt:lastSuccessAt,
    targets:Object.fromEntries(routeTargets().map(t=>[t.stateKey||t.target,{routes:{'full-page':{lastCheckedAt:now}}}]))}};
test('host distinguishes a healthy queue from stalled checks and missing data',()=>{
  assert.deepEqual(serviceIssues(state,now),[]);
  for(const field of Object.keys(state))assert.equal(serviceIssues({...state,[field]:null},now).length,1,field);
  assert.equal(serviceIssues(state,now+300000).length,4);
  const copy=structuredClone(state);
  delete copy.routes.targets['MAX через Москву'];
  assert.match(serviceIssues(copy,now)[0],/входов/);
});
test('only fixed, anonymous alert labels leave the service queues',()=>{
  const data={...state,max:{...normal,routeReady:false,undelivered:1,uncertain:1,followUp:1,overdueDrafts:1,unassigned:1,text:'sensitive'},
    orders:{...state.orders,due:1,urgent:1,unavailable:true},ready:{...state.ready,iphoneLaunchesStalled:true}};
  const issues=serviceIssues(data,now);
  assert.equal(issues.length,10);
  assert.doesNotMatch(issues.join(' '),/sensitive/);
  assert.match(issues.join(' '),/iPhone/);
  assert.equal(serviceIssues({...state,orders:{...state.orders,due:'1'}},now).length,1);
});
