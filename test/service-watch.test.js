import {test} from 'node:test';
import assert from 'node:assert/strict';
import {serviceIssues} from '../src/service-watch.js';
import {routeTargets} from '../scripts/operator-route-monitor.mjs';
import {mergedSupportQueue} from '../scripts/support-queue.js';
import {stalledChatUpdates} from '../src/support-desk.js';
import {DatabaseSync} from 'node:sqlite';
const now=Date.parse('2026-12-24T00:02:00Z');
test('only active, aged Telegram or MAX updates trigger a queue warning, missing data stays unknown',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    assert.equal(stalledChatUpdates(db,'max',now),null);
    db.exec('CREATE TABLE max_inbox(status TEXT,created_at INTEGER); CREATE TABLE processed_updates(status TEXT,created_at TEXT,body TEXT)');
    assert.equal(stalledChatUpdates(db,'telegram',now),0);
    for(const state of ['processing','queued','done','failed']){
      db.prepare('INSERT INTO processed_updates VALUES(?,?,?)').run(state,new Date(now-300000).toISOString(),'{}');
      db.prepare('INSERT INTO max_inbox VALUES(?,?)').run(state==='queued'?'pending':state,now-300000);
    }
    db.prepare('INSERT INTO processed_updates VALUES(?,?,NULL)').run('processing',new Date(now-400000).toISOString());
    for(const channel of ['telegram','max']){
      assert.equal(stalledChatUpdates(db,channel,now-1),0);
      assert.equal(stalledChatUpdates(db,channel,now),2);
    }
  }finally{db.close();}
});
const lastSuccessAt=new Date(now).toISOString();
const normal={enabled:true,routeReady:true,stale:false,unavailable:false,lastSuccessAt,
  undelivered:0,unassigned:0,overdueDrafts:0,followUp:0,uncertain:0,stalledUpdates:0};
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
test('missing chat telemetry is unknown even with a healthy web page. Telegram and MAX alert separately',()=>{
  const a=serviceIssues({...state,max:{...normal,stalledUpdates:null},telegram:{...normal,stalledUpdates:1}},now);
  assert.deepEqual(a,['Telegram — есть необработанные сообщения или нажатия старше 5 минут',
    'MAX — нет данных об обработке входящих сообщений']);
});

test('a missing paid link is an early warning separate from the manual escalation',()=>{
  const missing={...state,orders:{...state.orders,missingLink:1}};
  assert.match(serviceIssues(missing,now)[0],/10 минут/);
  assert.equal(serviceIssues({...missing,orders:{...missing.orders,due:1}},now).length,2);
  assert.equal(serviceIssues({...missing,orders:{...missing.orders,missingLink:0}},now).length,0);
});

test('two unissued orders and one escalation have three independent private receipts',()=>{
  const keys=['a'.repeat(16),'b'.repeat(16)];
  const orders={...state.orders,missingLink:2,missingKeys:keys,due:1,dueKeys:keys.slice(0,1)};
  const issues=serviceIssues({...state,orders},now,true);
  assert.equal(new Set(issues).size,3);
  assert.equal(issues.filter(s=>s.endsWith(keys[0])).length,2);
  assert.doesNotMatch(serviceIssues({...state,orders},now).join(' '),/case=/);
  orders.missingKeys=[keys[0],'invalid'];
  assert.doesNotMatch(serviceIssues({...state,orders},now,true)[0],/invalid|case=/);
});
