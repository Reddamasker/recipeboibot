import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import path from 'node:path';

const directory=mkdtempSync(path.join(tmpdir(),'family-web-events-'));
Object.assign(process.env,{DATABASE_PATH:path.join(directory,'events.sqlite'),NODE_ENV:'test',
  TELEGRAM_BOT_TOKEN:'local-preview-only',TELEGRAM_POLLING:'false',TEST_CONTOUR:'true',BOT_PLATFORM:'telegram',
  FAMILY_CHECKOUT_PREVIEW:'1',APP_URL:'http://127.0.0.1:3196',ROBOKASSA_MERCHANT_LOGIN:'',
  ROBOKASSA_PASSWORD1:'',ROBOKASSA_PASSWORD2:'',DINNER_LLM_ENABLED:'false',DINNER_IMAGES_ENABLED:'false'});
const {db,upsertTelegramUser}=await import('../src/db.js');
const {recordFamilyWebEvent:record,familyWebReport:report}=await import('../src/family-web-analytics.js');
const {createFamilyCheckout,confirmFamilyPreview,claimFamilyCheckout}=await import('../src/family-checkout.js');
const {productReport,apiStep,validProductReport}=await import('../src/product-analytics.js');
test.after(()=>{db.close();rmSync(directory,{recursive:true,force:true});});

test('anonymous actions are idempotent and reject identifiers, unbounded fields and client payment claims',()=>{
  const visit=randomUUID(),e={visit,action:'view',duration:null,attempt:1,dropped:0};
  assert.ok(record(e));
  assert.ok(record({...e,attempt:2}));
  for(const extra of [{action:'paid'},{action:'claimed'},{visit:'user'},{url:'hidden'},{action:'view',duration:2},
    {action:'calculated',duration:86400001},{token:'hidden'},{attempt:-1},{dropped:9}])assert.equal(record({...e,...extra}),false);
  assert.ok(record({...e,action:'calculated',duration:1250,attempt:2,dropped:1}));
  assert.ok(record({...e,action:'cancel',dropped:1}));
  db.prepare('INSERT INTO family_web_events VALUES(?,?,?,?,?,?,?)').run('test',randomUUID(),'view',null,1,0,new Date().toISOString());
  const a=report();
  assert.equal(a.visits.view,1);
  assert.equal(a.retries,1);
  assert.equal(a.dropped,1);
  assert.deepEqual(a.calculation,{samples:1,p50:1250,p95:1250});
  assert.equal(a.preview,1);
  assert.ok(!JSON.stringify(a).includes(visit));
  assert.equal(report('2020-01-01T00:00:00.000Z'),null);
  assert.equal(productReport([],true).familyWeb,undefined);
  assert.equal(productReport([]).familyWeb.visits.view,1);
  assert.equal(apiStep('/api/family-menu/events'),null);
  assert.equal(validProductReport({...productReport([]),platform:'max'}),false);
});

test('diagnostic counters start separately, reject selections, deduplicate and stay out of filtered reports',()=>{
  const visit=randomUUID(),e={visit,duration:null,attempt:1,dropped:0};
  for(const action of ['notice_shown','notice_declined','notice_saved','notice_failed','prices_error','menu_conflict','menu_error','unpriced','store_error','checkout_error','status_error']){
    assert.equal(record({...e,action}),true);
    assert.equal(record({...e,action,attempt:2}),true);
    assert.equal(record({...e,action,excluded:['a']}),false);
    assert.equal(record({...e,action,click:'1'}),false);
    assert.equal(report().visits[action],1);
  }
  assert.ok(report().diagnosticsSince);
  assert.equal(record({...e,action:'menu_error_private'}),false);
  assert.equal(report().visits.error,0);
  assert.equal(productReport([],true).familyWeb,undefined);
  assert.ok(!JSON.stringify(report()).includes(visit));
});

test('the preview records server confirmations separately and excludes linked internal accounts',()=>{
  const at=new Date(),paid=new Date(+at+700),claimed=new Date(+paid+400);
  const external=upsertTelegramUser({id:271860}), internal=upsertTelegramUser({id:6971956699});
  for(const user of [external,internal]){
    const checkoutKey=randomBytes(32).toString('hex');
    const order=createFamilyCheckout({payload:{state:{plan:Array(7).fill([0,5,9])},adults:2,kids:1},consent:true,checkoutKey},at);
    const status=confirmFamilyPreview(order.id,checkoutKey,paid);
    claimFamilyCheckout(user.id,status.claimToken,claimed);
  }
  assert.equal(report(at.toISOString()).paid,0);
  assert.equal(report(paid.toISOString()).claimed,0);
  const result=report(claimed.toISOString());
  assert.equal(result.created,1);
  assert.equal(result.paid,1);
  assert.equal(result.claimed,1);
  assert.equal(result.confirmation.p50,700);
  assert.doesNotMatch(JSON.stringify(result),/claimed_at|user_id|token|plan|kopeks|payload/);
});

import {familyEditionScript,familyCampaign,familyEditions,familySearchId} from '../src/family-web/direct.mjs';
const script=['delivery','events'].map(name=>readFileSync(new URL('../src/family-web/'+name+'.js',import.meta.url),'utf8')).join('\n');
function browser({protocol='https:',search='',fail=false,internal=false,live=false,reload=false,store=new Map()}={}) {
  const events=[],listeners={},timers=[];
  let now=0;
  const document={visibilityState:'hidden',readyState:'complete',
    addEventListener:(k,fn)=>{listeners[k]=fn;},querySelector:()=>({getClientRects:()=>[1],getBoundingClientRect:()=>({top:10,bottom:200})})};
  const context={window:{},document,location:{protocol,search,origin:'https://dishfinder.ru'},crypto:{randomUUID},URLSearchParams,
    localStorage:{getItem:()=>internal?String(Date.now()+300000):null},
    sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},performance:{now:()=>now,getEntriesByType:()=>[{type:reload?'reload':'navigate'}]},getComputedStyle:()=>({visibility:'visible',opacity:'1'}),
    requestAnimationFrame:fn=>fn(),innerHeight:420,clearTimeout(){},setTimeout:fn=>timers.push(fn),AbortSignal,
    fetch:async(url,request)=>{
      events.push({url,params:JSON.parse(request.body),referrer:request.referrerPolicy});
      return {ok:!fail || events.length>1};
    }};
  runInNewContext((live?familyEditionScript():'')+script,context);
  return {events,timers,listeners,window:context.window,show(value,time) {
    now=time;document.visibilityState=value?'visible':'hidden';listeners.visibilitychange?.();
  }};
}
test('public offer survives a reload, never leaks the click and cannot spill into a new organic visit or return',async()=>{
  const store=new Map();
  const search='?'+new URLSearchParams({...familyCampaign,campaign_id:familySearchId,ad_id:familyEditions.list,yclid:'1234567890987654321012345'});
  const b=browser({store,search,live:true});
  assert.equal(b.window.familyLinkEdition(),undefined);
  assert.equal(b.events.length,0);
  b.show(true,5);b.window.familyTrack('quiz');await new Promise(r=>setImmediate(r));
  assert.equal(b.window.familyLinkEdition(),'list');
  assert.deepEqual(b.events.map(e=>e.params.edition),['list','list']);
  assert.doesNotMatch(JSON.stringify([b.events,...store.values()]),/yclid|1234567890987654321012345|1930174373516323421|campaign_id/);
  const r=browser({store,search,live:true,reload:true});r.show(true,5);r.window.familyTrack('checkout');
  assert.equal(r.events.length,1);assert.equal(r.events[0].params.visit,b.events[0].params.visit);
  const next=browser({store,search:'',live:true});next.show(true,5);
  assert.notEqual(next.events[0].params.visit,b.events[0].params.visit);
  assert.equal(next.events[0].params.edition,undefined);
  const back=browser({search:search+'&return=private',live:true});back.show(true,5);
  assert.equal(back.events.length,0);assert.equal(back.window.familyLinkEdition,undefined);
});
test('only visible views and results count, no URL or payment payload leaves the page, retries reuse the visit',async()=>{
  const b=browser({fail:true});
  assert.equal(b.events.length,0);
  b.show(true,10);
  await Promise.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  b.timers[0]();
  assert.equal(b.events[0].params.visit,b.events[1].params.visit);
  assert.equal(b.events[1].params.attempt,2);
  b.listeners.click({isTrusted:true,target:{closest:()=>true}});
  b.show(false,60);b.window.familyTrack('calculated');
  assert.equal(b.events.at(-1).params.action,'quiz');
  b.show(true,5000);b.window.familyTrack('calculated');
  assert.equal(b.events.at(-1).params.action,'calculated');
  assert.equal(b.events.at(-1).params.duration,50);
  assert.equal(b.events.length,4);
  const returned=browser({search:'?return=confidential'});
  returned.show(true,500);
  returned.window.familyTrack('redirect');
  assert.deepEqual(returned.events.map(e=>e.params.action),['redirect']);
  assert.doesNotMatch(JSON.stringify(returned.events),/confidential/);
  assert.equal(returned.events[0].referrer,'no-referrer');
  assert.equal(browser({protocol:'file:'}).window.familyTrack,undefined);
  assert.equal(browser({internal:true}).window.familyTrack,undefined);
});

test('a visible offline result survives three failures, online, BFCache and reload without replaying a goal',async()=>{
  const store=new Map(),id=randomUUID(),requests=[],goals=[],timers=new Set();
  const tick=()=>new Promise(r=>setImmediate(r));
  let online=false,now=1734000000000;
  function load(reload=false){
    const handlers={};
    const window={addEventListener:(name,fn)=>handlers[name]=fn,familyFunnel:{track:a=>goals.push(a)}};
    window.self=window.top=window;
    const document={readyState:'complete',visibilityState:'visible',addEventListener(){},
      querySelector:()=>({getClientRects:()=>[1],getBoundingClientRect:()=>({top:20,bottom:400})})};
    runInNewContext(script,{window,document,URLSearchParams,crypto:{randomUUID:()=>id},Date:{now:()=>now},
      performance:{now:()=>now,getEntriesByType:()=>[{type:reload?'reload':'navigate'}]},
      location:{protocol:'https:',origin:'https://dishfinder.ru',search:''},innerHeight:680,
      getComputedStyle:()=>({opacity:'1',visibility:'visible'}),requestAnimationFrame:fn=>fn(),
      sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},AbortSignal,
      setTimeout:fn=>{timers.add(fn);return fn;},clearTimeout:fn=>timers.delete(fn),
      fetch:async(_,opts)=>{const body=JSON.parse(opts.body);requests.push(body);
        if(!online&&body.action==='calculated')throw Error('offline');return {ok:true};}});
    return {window,handlers};
  }
  const page=load();page.window.familyTrack('quiz');page.window.familyTrack('calculated');await tick();
  for(let n=0;n<2;n++){now+=2000;[...timers][0]();await tick();}
  assert.equal(requests.filter(r=>r.action==='calculated').length,3);
  now+=90000;online=true;page.handlers.online();page.handlers.pageshow();await tick();
  assert.equal(timers.size,0);
  assert.deepEqual(requests.at(-1),{action:'calculated',duration:0,visit:id,attempt:4,dropped:0,ago:94000});
  assert.equal(goals.filter(x=>x==='calculated').length,1);
  const n=requests.length;load(true);await tick();assert.equal(requests.length,n);
  store.clear();online=false;
  load().window.familyTrack('calculated');await tick();timers.clear();
  now+=45000;online=true;
  load(true);await tick();
  assert.equal(requests.at(-1).ago,45000);assert.equal(requests.at(-1).visit,id);
  assert.equal(goals.filter(x=>x==='calculated').length,2);
  store.clear();online=false;load().window.familyTrack('calculated');await tick();
  const count=requests.length;now+=600001;online=true;[...timers][0]();await tick();
  assert.equal(requests.length,count);assert.equal(timers.size,0);
});
