import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,rmSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';
import {setupFulfillment,issueFulfillment,recordFulfillmentWeek,markFulfillmentIssue,
  markFulfillmentComplaint,fulfillmentSummary,fulfillmentCustomer,fulfillmentCases,fulfillmentKey,
  addFulfillmentReport,reconcileFulfillment} from '../src/family-fulfillment.js';
import {receiveFulfillment,exchangeFulfillment} from '../src/family-fulfillment-max.js';

const minute=60000,day=86400000,epoch=Date.now()-day*2,at=m=>epoch+m*minute,iso=m=>new Date(at(m)).toISOString();
const secret='b'.repeat(64),token='c'.repeat(48),origin='https://recipeboibot-max.89-223-123-75.sslip.io';
const owner=id=>createHash('sha256').update('family-live-owner-v1:'+id).digest('hex');
function setup(t,primary=true,file=':memory:'){
  const d=new DatabaseSync(file);
  d.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE users(id TEXT PRIMARY KEY,telegram_id TEXT);
    INSERT INTO users VALUES('u','123456'),('v','123457'),('m','max:910212'),('n','max:910213'),
    ('staff','6971956699'),('test','private-test:001');
    CREATE TABLE family_web_orders(id TEXT PRIMARY KEY,user_id,mode,browser_hash,claimed_at,paid_at,created_at,expires_at,confirmation_hash);
    CREATE TABLE family_web_max_orders(order_id,owner_hash,internal);
    CREATE TABLE family_order_editions(order_id,edition);`);
  setupFulfillment(d,primary,at(-1));
  t.after(()=>d.close());
  return d;
}
function pay(db,{id=randomUUID(),uid='u',max=false,bot=false,paid=0,claim=bot?paid:1,
  mode='live',confirmed=true,internal=0,expiry=paid+30*1440}={}){
  const claimedAt=claim==null?null:iso(claim);
  db.prepare('INSERT OR IGNORE INTO family_web_orders VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id,max||claim==null?null:uid,mode,bot?'bot:hash':'site',claimedAt,iso(paid),iso(-500),iso(expiry),confirmed?'1'.repeat(64):null);
  if(max)db.prepare('INSERT INTO family_web_max_orders VALUES(?,?,?)').run(id,claim==null?null:owner(uid),internal);
  return {id,paidAt:iso(paid),expiresAt:iso(expiry)};
}
const bridge=remote=>(items,now)=>exchangeFulfillment(items,now,{origin,secret,token,
  transport:async(url,opt)=>{
    assert.equal(url,origin+'/api/internal/family-fulfillment');
    assert.equal(opt.headers.authorization,'Bearer '+token);
    assert.equal(opt.redirect,'error');
    const req=JSON.parse(opt.body);
    assert.ok(!opt.body.includes('max:910212'));
    assert.equal(req.items.some(o=>o.id||o.payload||o.userId),false);
    return Response.json(receiveFulfillment(remote,req,{secret}));
  }});
const cases=(db,m)=>fulfillmentCases(db,{now:at(m)});
for(const max of [false,true])for(const bot of [false,true]){
  const route=(bot?'bot':'site')+' → '+(max?'MAX':'Telegram');
  test(route+' · payment, request, visible week, duplicate and silent exit',async t=>{
    const db=setup(t),remote=setup(t,false),local=max?remote:db,uid=max?'m':'u';
    const order=pay(db,{uid,max,bot});
    const abandoned=pay(db,{uid:max?'n':'v',max,bot,claim:bot?0:null});
    const check=m=>reconcileFulfillment(db,{now:at(m),exchange:bridge(remote)});
    assert.equal((await check(2)).open,0);
    assert.equal(fulfillmentCustomer(local,uid,at(2)).state,'waiting');
    const marker=issueFulfillment(local,uid,order,at(3));
    assert.match(marker,/^[a-f0-9]{48}$/);
    assert.equal(issueFulfillment(local,uid,order,at(4)),marker);
    assert.equal(recordFulfillmentWeek(local,'v',marker,iso(4)),false);
    assert.equal(recordFulfillmentWeek(local,uid,marker,iso(2)),false);
    assert.equal(recordFulfillmentWeek(local,uid,marker,iso(4)),true);
    assert.equal(recordFulfillmentWeek(local,uid,marker,iso(5)),false);
    assert.equal((await check(10)).open,1);
    const card=fulfillmentCustomer(local,uid,at(10));
    assert.equal(card.requestedAt,iso(3));
    assert.equal(card.visibleAt,iso(4));
    assert.equal(card.state,'visible');
    assert.deepEqual(cases(db,10).map(c=>[c.key,c.state,c.dueAt]),
      [[fulfillmentKey(abandoned.id),bot?'unconfirmed':'unclaimed',iso(40)]]);
    assert.equal((await check(39)).due,0);
    assert.equal((await check(40)).due,1);
    assert.equal(db.prepare('SELECT count(*) n FROM family_delivery_orders').get().n,2);
    const report=addFulfillmentReport(db,{items:[{key:card.key}]},new URLSearchParams(),{now:at(40),start:iso(-2),end:iso(40)});
    assert.equal(report.items[0].delivery.visibleAt,iso(4));
    const selected=report.delivery.routes.find(r=>r.total);
    assert.deepEqual(selected.ten,{mature:2,shown:1});
    assert.deepEqual(selected.day,{mature:0,shown:0});
    assert.equal(JSON.stringify(report).includes(order.id),false);
    assert.equal(JSON.stringify(report).includes(marker),false);
    assert.equal(JSON.stringify(report).includes(owner(uid)),false);
    if(max)assert.equal(remote.prepare('SELECT local_order FROM family_delivery_orders LIMIT 1').get().local_order,null);
  });
}

test('restart catches delayed payments exactly once, excludes grants, test, staff and pre-launch payments',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'delivery-check-')),file=join(dir,'fixture.sqlite');
  const db=setup(t,true,file);
  pay(db,{uid:'staff'});pay(db,{uid:'test'});pay(db,{mode:'test'});pay(db,{mode:'preview'});
  pay(db,{max:true,uid:'m',internal:1});pay(db,{confirmed:false});pay(db,{paid:-70,claim:-50});
  const order=pay(db,{uid:'v',claim:null});
  pay(db,{id:order.id,uid:'v',claim:null});
  assert.equal(issueFulfillment(db,'staff',order,at(2)),null);
  assert.equal(issueFulfillment(db,'v',{...order,ownerGrant:true},at(2)),null);
  const reopened=new DatabaseSync(file);
  t.after(()=>reopened.close());
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  setupFulfillment(reopened,true,at(80));
  assert.equal(fulfillmentSummary(reopened,at(80)).stale,true);
  await reconcileFulfillment(reopened,{now:at(80)});
  assert.equal(fulfillmentSummary(reopened,at(80)).stale,false);
  assert.deepEqual(cases(reopened,80).map(c=>c.key),[fulfillmentKey(order.id)]);
  const result=spawnSync(process.execPath,['src/family-fulfillment-summary.js'],{env:{...process.env,DATABASE_PATH:file},encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const summary=JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(summary).sort(),['due','enabled','lastSuccessAt','missingLink','open','stale','unavailable','urgent']);
  assert.equal(summary.open,1);
  assert.equal(result.stdout.includes('123456'),false);
  reopened.prepare("UPDATE family_web_orders SET user_id='staff',claimed_at=? WHERE id=?").run(iso(81),order.id);
  assert.equal((await reconcileFulfillment(reopened,{now:at(82)})).open,0);
});
test('late claim starts its own clock, a stale tab cannot satisfy a new purchase, late display updates the same case',async t=>{
  const db=setup(t),old=pay(db,{claim:null});
  const check=m=>reconcileFulfillment(db,{now:at(m)});
  await check(15);
  assert.equal(cases(db,15)[0].state,'unclaimed');
  db.prepare("UPDATE family_web_orders SET user_id='u',claimed_at=? WHERE id=?").run(iso(16),old.id);
  assert.equal((await check(25)).open,0);
  const receipt=issueFulfillment(db,'u',old,at(17));
  await check(26);
  assert.equal(cases(db,26)[0].requestedAt,iso(17));
  assert.equal(cases(db,26)[0].dueAt,iso(56));
  const next=pay(db,{bot:true,paid:27});
  await check(39);
  assert.equal(cases(db,39).length,2);
  assert.equal(fulfillmentCustomer(db,'u',at(39)),null);
  assert.equal(recordFulfillmentWeek(db,'u',receipt,iso(19)),true);
  await check(42);
  assert.deepEqual(cases(db,42).map(c=>c.key),[fulfillmentKey(next.id)]);
  const other=issueFulfillment(db,'u',next,at(43));
  assert.notEqual(other,receipt);
  assert.equal(recordFulfillmentWeek(db,'u',other,iso(44)),true);
  assert.equal((await check(45)).open,0);
  assert.equal(db.prepare('SELECT count(*) n FROM family_delivery_orders').get().n,2);
});
test('complaints from the site and chat survive the scan, delivery errors skip the grace period',async t=>{
  const {markFulfillmentSiteComplaint}=await import('../src/family-fulfillment.js');
  const db=setup(t),site=pay(db,{claim:null}),bot=pay(db,{bot:true});
  assert.equal(markFulfillmentSiteComplaint(db,site.id,at(1)),true);
  assert.equal(markFulfillmentSiteComplaint(db,'not-an-order',at(1)),false);
  assert.equal(markFulfillmentComplaint(db,'u',at(2)),true);
  assert.equal((await reconcileFulfillment(db,{now:at(3)})).urgent,2);
  assert.equal(fulfillmentCustomer(db,'u',at(3)).complaintAt,iso(2));
  assert.equal((await reconcileFulfillment(db,{now:at(31)})).due,1);
  assert.equal((await reconcileFulfillment(db,{now:at(32)})).due,2);
  const receipt=issueFulfillment(db,'u',bot,at(33));
  recordFulfillmentWeek(db,'u',receipt,iso(34));
  await reconcileFulfillment(db,{now:at(35)});
  assert.equal(fulfillmentCustomer(db,'u',at(35)).state,'visible');
  assert.equal(fulfillmentCustomer(db,'u',at(35)).complaintAt,iso(2));
  pay(db,{uid:'v',bot:true,paid:35});
  markFulfillmentIssue(db,'v','error',at(36));
  await reconcileFulfillment(db,{now:at(37)});
  assert.equal(fulfillmentCustomer(db,'v',at(37)).state,'error');
  assert.equal(fulfillmentCustomer(db,'v',at(37)).dueAt,iso(66));
});
test('unavailable MAX, unknown owner, stale monitor and dropped telemetry are not proof of failure',async t=>{
  const db=setup(t),max=setup(t,false),order=pay(db,{uid:'m',max:true,bot:true});
  const offline=async()=>{throw Error('offline');};
  const check=(m,exchange=bridge(max))=>reconcileFulfillment(db,{now:at(m),exchange});
  assert.equal((await check(11,offline)).unavailable,true);
  assert.equal(cases(db,11)[0].state,'unavailable');
  assert.equal(fulfillmentSummary(db,at(17)).stale,true);
  assert.equal((await check(20)).unavailable,false);
  assert.equal(cases(db,20)[0].state,'unconfirmed');
  markFulfillmentIssue(max,'m','lost',at(21));
  assert.equal((await check(22)).unavailable,true);
  markFulfillmentComplaint(max,'m',at(23));
  assert.equal((await check(24)).urgent,1);
  const receipt=issueFulfillment(max,'m',order,at(25));
  recordFulfillmentWeek(max,'m',receipt,iso(26));
  assert.equal((await check(27)).open,0);
  assert.equal((await check(29,offline)).open,0);
  pay(db,{max:true,uid:'missing'});
  assert.equal((await check(35)).unavailable,true);
  assert.equal(cases(db,35)[0].state,'unavailable');
});

test('MAX refuses tampered snapshots, replayed replies and unsupported response schemas',async t=>{
  const remote=setup(t,false),payload=[{key:'a'.repeat(16),platform:'max',source:'site',
    owner:owner('m'),paidAt:iso(0),claimedAt:iso(1),expiresAt:iso(4000)}];
  let original;
  await exchangeFulfillment(payload,0,{origin,token,secret,transport:async(_,init)=>{
    const data=JSON.parse(init.body);
    for(const mutate of [s=>s.items[0].owner=owner('n'),s=>s.items[0].email='private',
      s=>s.items[0].expiresAt=iso(8000),s=>s.version=2,s=>s.time-=60000]){
      const bad=structuredClone(data);mutate(bad);
      assert.throws(()=>receiveFulfillment(remote,bad,{secret}),{status:400});
    }
    assert.equal(fulfillmentCustomer(remote,'m',at(2)),null);
    original=receiveFulfillment(remote,data,{secret});
    return Response.json(original);
  }});
  assert.equal(fulfillmentCustomer(remote,'n',at(2)),null);
  for(const body of [original,{...original,version:0},{...original,extra:1}]){
    await assert.rejects(exchangeFulfillment(payload,0,{origin,token,secret,transport:async()=>Response.json(body)}));
  }
});
test('a paid week is acknowledged only in a visible, attached tab with rendered dishes',()=>{
  const frames=[],events=[],listeners={};
  const ctx=vm.createContext({document:{visibilityState:'hidden',addEventListener(){},removeEventListener(){}},
    requestAnimationFrame(fn){frames.push(fn);return frames.length;},addEventListener(k,f){listeners[k]=f;},removeEventListener(){},
    RecipeAnalytics:{visible:e=>e.shown,event:(name,step,data)=>events.push(data)}});
  ctx.window=ctx;
  vm.runInContext(readFileSync(new URL('../public/family-menu-analytics.js',import.meta.url),'utf8'),ctx);
  let dish=null;
  const main={shown:true,isConnected:true,querySelectorAll:selector=>selector==='.fm-dish'&&dish?[{shown:false},dish]:[]};
  const marker='a'.repeat(48),watch=ctx.FamilyMenuAnalytics.watch(main,1,marker);
  const draw=()=>{watch.draw('week',0);frames.splice(0).forEach(f=>f());};
  draw();ctx.document.visibilityState='visible';draw();main.isConnected=false;dish={};draw();
  assert.equal(events.length,0);
  main.isConnected=true;draw();draw();
  assert.equal(events.length,0,'a visible header above off-screen meals is not delivery');
  dish.shown=true;listeners.scroll();frames.splice(0).forEach(f=>f());
  draw();watch.stop();
  assert.equal(events.length,1);
  assert.equal(events[0].deliveryMarker,marker);
  assert.equal(events[0].menu.view,'week');
});
test('seven extra days keep the original Monday, checked shopping items and swaps on both platforms',async()=>{
  for(const platform of ['telegram','max']){
    const ctx=vm.createContext({AbortSignal,platform});ctx.window=ctx;
    vm.runInContext(readFileSync(new URL('../public/unified-menu.js',import.meta.url),'utf8'),ctx);
    const paidAt=new Date(Date.now()-day).toISOString();
    const initial={scope:'order-a',deliveryMarker:'a'.repeat(48),weeks:[],prices:{region:'Москва',stores:[]},
      access:{id:'order-a',paidAt,expiresAt:new Date(Date.parse(paidAt)+30*day).toISOString(),payload:{bundle:{version:1}}}};
    const load=async data=>{
      const c=ctx.UnifiedMenu.create({api:async()=>structuredClone(data)});
      await c.load();return c;
    };
    const first=await load(initial);
    const value={week:first.first,checked:['item-a'],state:{picks:{'0-1':'dish-a'}}};
    initial.weeks=[{value,version:2}];
    const before=await load(initial);
    initial.access.expiresAt=new Date(Date.parse(paidAt)+37*day).toISOString();
    const after=await load(initial);
    assert.equal(after.first,first.first);
    assert.equal(after.week,before.week);
    assert.equal(after.slot,0);
    assert.deepEqual(after.value,value);
    assert.equal(after.access.deliveryMarker,initial.deliveryMarker);
  }
});

test('pilot counts detection before a complaint only after a real scan and keeps mature denominators separate',async t=>{
  const db=setup(t);
  pay(db,{uid:'u',bot:true});
  pay(db,{uid:'v',bot:true});
  pay(db,{uid:'v',claim:null,paid:50});
  markFulfillmentComplaint(db,'u',at(5));
  await reconcileFulfillment(db,{now:at(12)});
  markFulfillmentComplaint(db,'v',at(20));
  await reconcileFulfillment(db,{now:at(55)});
  const report=addFulfillmentReport(db,{items:[]},new URLSearchParams('platform=telegram'),
    {start:iso(-1),end:iso(55),now:at(55)});
  const routes=report.delivery.routes;
  assert.equal(routes.length,2);
  assert.equal(routes[0].ten.mature,0);
  assert.equal(routes[1].ten.mature,2);
  assert.equal(routes[1].complaints,2);
  assert.equal(routes[1].beforeComplaint,1);
  assert.equal(routes[1].manual,2);
});

test('old unbound payments stay actionable, with distinct ten and forty minute signals and no invented history',async t=>{
  const db=setup(t);
  const past=pay(db,{paid:-570,claim:null}),active=pay(db,{claim:null});
  pay(db,{paid:-570,claim:-558});
  const check=m=>reconcileFulfillment(db,{now:at(m)});
  const first=await check(0);
  assert.deepEqual([first.open,first.missingLink,first.due],[1,1,1]);
  assert.equal(cases(db,0)[0].detectedAt,iso(0));
  assert.equal(cases(db,0)[0].key,fulfillmentKey(past.id));
  const ten=await check(10);
  assert.deepEqual([ten.missingLink,ten.due],[2,1]);
  const summary=(await import('../src/family-fulfillment.js')).fulfillmentSummary;
  assert.equal(summary(db,at(10)).missingKeys,undefined);
  assert.deepEqual(summary(db,at(10),true).missingKeys.sort(),[past,active].map(o=>fulfillmentKey(o.id)).sort());
  assert.deepEqual(summary(db,at(10),true).dueKeys,[fulfillmentKey(past.id)]);
  const {recordDeliveryStep}=await import('../src/family-fulfillment.js');
  recordDeliveryStep(db,fulfillmentKey(active.id),'issued',iso(11));
  assert.equal((await check(12)).missingLink,1);
  assert.equal((await check(40)).due,2);
  assert.equal((await check(42)).open,2);
  assert.equal(db.prepare('SELECT count(*) n FROM family_web_orders WHERE claimed_at IS NULL').get().n,2);
});
test('MAX chat response, chat failure, link attempt and a visible week remain separate',async t=>{
  const db=setup(t),remote=setup(t,false),order=pay(db,{max:true,uid:'m',claim:1});
  const {recordFamilyChat,recordDeliveryStep}=await import('../src/family-fulfillment.js');
  recordDeliveryStep(db,fulfillmentKey(order.id),'redirect',iso(0));
  recordFamilyChat(remote,order,false,at(2));
  await reconcileFulfillment(db,{now:at(3),exchange:bridge(remote)});
  const item=cases(db,3)[0];
  assert.equal(item.state,'error');assert.equal(item.chatFailedAt,iso(2));assert.equal(item.chatAt,null);
  assert.equal(item.redirectAt,iso(0));assert.equal(item.visibleAt,null);
  recordFamilyChat(remote,{id:order.id},true,at(4),true);
  await reconcileFulfillment(db,{now:at(5),exchange:bridge(remote)});
  assert.equal(cases(db,5)[0].chatAt,iso(4));
  assert.equal(cases(db,5)[0].visibleAt,null);
});
