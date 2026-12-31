import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {recordFamilyDetails,setupFamilyDetails,purgeFamilyDetails,familyFormSent,recordFamilyBasket} from '../src/family-details.js';

Object.assign(process.env,{PAYMENT_TAX:'none',ROBOKASSA_TEST:'false',ROBOKASSA_MERCHANT_LOGIN:'fake',ROBOKASSA_PASSWORD1:'fakep1',
  ROBOKASSA_PASSWORD2:'fakep2',ROBOKASSA_HASH_ALGORITHM:'md5',TELEGRAM_POLLING:'false'});
const {familyDetailsReport,parseFamilyStatus,inspectFamilyPayment}=await import('../src/family-detail-report.js');
const {familyPeriod,familyLinkReport,setupFamilyLinks,countFamilyLink}=await import('../src/family-link-stats.js');
const {familyEditions}=await import('../src/family-web/direct.mjs');
const now=Date.parse('2026-12-19T13:00:00Z');
const at=new Date(now).toISOString();
const since=new Date(now-60000).toISOString();
const visit=randomUUID();
function fixture(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE family_web_events(mode,visit,action,duration_ms,attempt,dropped,created_at);
    CREATE TABLE family_web_orders(id TEXT PRIMARY KEY,mode,inv_id,amount_kopeks,created_at,paid_at,issued_at,claimed_at,payload_json,user_id,browser_hash);
    CREATE TABLE family_web_max_orders(order_id,owner_hash,internal);
    CREATE TABLE family_web_attribution(visit,campaign_id,ad_id);
    CREATE TABLE family_order_attribution(order_id,visit);
    CREATE TABLE users(id,telegram_id);
    CREATE TABLE product_analytics_metadata(key PRIMARY KEY,value);`);
  setupFamilyDetails(db,now-30000);
  setupFamilyLinks(db,now-30000);
  return db;
}
const ev=(seq,step,kind,value=null)=>({seq,step,kind,value,ms:1200,ago:100});
const batch=(...events)=>({visit,events,attempt:1,dropped:0});
const read=(db,filter,more='',time=now)=>familyDetailsReport(db,new URLSearchParams('filter='+filter+more),time);
const addEvent=(db,action,v=visit,date=since)=>db.prepare("INSERT INTO family_web_events VALUES('live',?,?,NULL,1,0,?)").run(v,action,date);
function order(db){
  const payload={adults:2,kids:1,state:{shops:[1],store:1,limit:8000,style:'quick',devices:['oven'],excluded:['secret'],home:{private:22},counts:Array(7).fill([0,2,3])}};
  db.prepare("INSERT INTO family_web_orders VALUES(?,'live',1234,34900,?,NULL,NULL,NULL,?,NULL,'web')").run('hidden-order',at,JSON.stringify(payload));
  db.prepare("INSERT INTO family_order_editions VALUES('hidden-order','budget',?)").run(at);
}
test('pre-quiz filter counts measured visits once, including visits without advertising consent',t=>{
  const db=fixture(t);
  addEvent(db,'view');addEvent(db,'view',randomUUID());
  const action=(n,key,ms=0)=>({...ev(n,0,'landing',key),ms});
  const events=batch(action(1,'seen_offer'),action(2,'time_offer',2400),action(3,'compare'),
    action(4,'compare'),action(5,'seen_comparison'),action(6,'faq_5'),action(7,'depth_95'),ev(8,7,'sample',[6,7]));
  assert.equal(recordFamilyDetails(db,events,now),true);
  assert.equal(recordFamilyDetails(db,{...events,attempt:2},now),true);
  const r=read(db,'landing');
  assert.equal(r.total,2);
  assert.equal(r.visits[0].steps.length,8);
  assert.equal(r.landingSince,new Date(now-30000).toISOString());
  assert.deepEqual(r.landing,{measured:1,comparison:1,compare:1,sample:1,depth25:0,depth50:0,depth75:0,details:0,faq:1,price:1,bottom:1,errors:0});
  assert.equal(read(db,'quiz').total,0);
  assert.equal(read(db,'landing','&edition=budget').total,0);
  for(const entry of [action(9,'https://private'),action(10,'faq_6'),action(11,'time_offer'),action(12,'compare',10),
    action(13,'seen_offer',-1),{...action(14,'seen_offer'),step:2},action(15,{data:'secret'})])
      assert.equal(recordFamilyDetails(db,batch(entry),now),false);
  addEvent(db,'quiz',visit,'2026-12-19T21:00:02.000Z');
  const next=read(db,'landing','&period=custom&from=2026-12-19&to=2026-12-19',now+86400000);
  assert.equal(next.total,1);
  assert.equal(next.landing.measured,0);
  db.prepare("DELETE FROM product_analytics_metadata WHERE key='family_landing_since'").run();
  assert.equal(read(db,'landing').landing,null);
});
test('berry actions stay in the public report and never imply a quiz, an experiment assignment or a personal quote',t=>{
  const db=fixture(t);
  addEvent(db,'view');
  const landing=(seq,value)=>({...ev(seq,0,'landing',value),ms:value.startsWith('time_')?700:0});
  const codes=['berry','berry_day','berry_recipe','berry_stock','berry_portions','berry_list',
    'seen_week','time_week','seen_dish','time_dish','seen_pantry','time_pantry'];
  for(let i=0;i<codes.length;i+=6){
    const part=batch(...codes.slice(i,i+6).map((code,j)=>landing(i+j+1,code)));
    assert.equal(recordFamilyDetails(db,part,now),true);
    assert.equal(recordFamilyDetails(db,{...part,attempt:2},now),true);
  }
  assert.equal(recordFamilyDetails(db,batch(landing(13,'berry_stock=q')),now),false);
  const report=read(db,'landing');
  assert.equal(report.total,1);
  assert.equal(report.visits[0].steps.length,codes.length);
  assert.deepEqual(report.landing.berry,{visits:1,week:1,day:1,recipe:1,portions:1,stock:1,list:1});
  assert.equal(read(db,'quiz').total,0);
  assert.equal(read(db,'landing','&edition=budget').total,0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM family_web_events WHERE action!='view'").get().n,0);
});

test('store split uses a visible hero, deduplicates choices and follows each visit for ten full minutes across midnight',t=>{
  const db=fixture(t);
  const entry=Date.parse('2026-12-19T20:59:30.000Z');
  const when=ms=>new Date(entry+ms).toISOString();
  const readAt=ms=>familyLinkReport(db,new URLSearchParams('period=custom&from=2026-12-19&to=2026-12-19'),entry+ms).shopTest;
  const add=(...codes)=>{
    const v=randomUUID();
    addEvent(db,'view',v,when(0));
    const payload={...batch(...codes.map((c,i)=>({...ev(i+1,0,'landing',c),ms:0}))),visit:v};
    assert.ok(recordFamilyDetails(db,payload,entry+100));
    assert.ok(recordFamilyDetails(db,{...payload,attempt:2},entry+200));
    return v;
  };
  const a=add('shop_control','shop_control'),b=add('shop_picker','shop_choice','shop_choice');
  add('seen_offer');add('shop_picker','shop_control');
  const internal=add('shop_picker');order(db);
  db.exec("INSERT INTO users VALUES(1,'private-test:check');UPDATE family_web_orders SET user_id=1");
  db.prepare("INSERT INTO family_order_attribution VALUES('hidden-order',?)").run(internal);
  addEvent(db,'quiz',a,when(600000));
  addEvent(db,'prices_error',a,when(6000));addEvent(db,'error',a,when(6000));
  addEvent(db,'quiz',b,when(10000));addEvent(db,'calculated',b,when(599999));
  assert.deepEqual(readAt(599999).picker,{seen:1,mature:0,picked:0,quiz:0,calculated:0,errors:0});
  const ready=readAt(600000);
  assert.deepEqual(ready.control,{seen:1,mature:1,picked:0,quiz:0,calculated:0,errors:1});
  assert.deepEqual(ready.picker,{seen:1,mature:1,picked:1,quiz:1,calculated:1,errors:0});
  assert.equal(familyLinkReport(db,'today',entry+600000).shopTest.picker.seen,0);
  assert.ok(!JSON.stringify(ready).includes(b));
  db.exec("DELETE FROM product_analytics_metadata WHERE key='family_hero_shop_since'");
  assert.equal(readAt(600000),null);
});
test('checkout controls count measured visits once, by first render, consented ad and later action',t=>{
  const db=fixture(t),start=Date.parse('2026-12-19T20:59:50Z');
  const signal=(seq,kind)=>({...ev(seq,7,kind,kind==='submit'?'telegram':kind==='pay_ready'&&seq===1?'shopping':null),ms:0});
  const add=(id,seq,kinds,ts=start)=>{
    const data={...batch(...kinds.map((k,i)=>signal(seq+i,k))),visit:id};
    assert.ok(recordFamilyDetails(db,data,ts));
    assert.ok(recordFamilyDetails(db,{...data,attempt:2},ts+10));
  };
  const query=()=>familyLinkReport(db,new URLSearchParams('period=custom&from=2026-12-19&to=2026-12-19'),start+60000).payControls;
  assert.equal(query().all.ready,0);
  add(visit,1,['pay_ready','pay_seen','terms_seen','pay_blocked','pay_blocked']);
  add(visit,6,['pay_ready','terms_on','submit'],start+20000);
  db.prepare('INSERT INTO family_web_attribution VALUES(?,?,?)').run(visit,'717740041',familyEditions.budget);
  add(randomUUID(),1,['terms_on','submit']); // Older clients have no exposure measurement.
  add(randomUUID(),1,['pay_ready','pay_seen','terms_on','terms_off','pay_blocked']);
  add(randomUUID(),1,['pay_ready']);
  const internal=randomUUID();
  add(internal,1,['pay_ready','pay_seen','pay_blocked']);
  order(db);
  db.prepare("INSERT INTO family_order_attribution VALUES('hidden-order',?)").run(internal);
  db.exec("INSERT INTO users VALUES(1,'private-test:check');UPDATE family_web_orders SET user_id=1");
  const data=query();
  assert.deepEqual(data.all,{ready:3,termsSeen:1,paySeen:2,blocked:2,accepted:2,submitted:1,acceptedAfter:1,submittedAfter:1});
  assert.equal(data.budget.ready,1);assert.equal(data.list.ready,0);
  assert.equal(data.budget.submittedAfter,1);
  assert.deepEqual(data.shopping.all,data.all);
  assert.equal(data.shopping.budget.blocked,1);
  assert.equal(data.calendar.all.ready,0);
  assert.ok(!JSON.stringify(data).includes(visit));
  db.exec("UPDATE family_web_orders SET user_id=NULL,claimed_at='2026-12-19';INSERT INTO family_web_max_orders VALUES('hidden-order','hash',1)");
  assert.equal(query().all.ready,3);
  db.exec('UPDATE family_web_max_orders SET internal=0');
  assert.equal(query().all.ready,4);
  assert.equal(familyLinkReport(db,'today',start+60000).payControls.all.ready,0);
  for(const entry of [{...signal(22,'pay_seen'),step:6},{...signal(23,'pay_blocked'),value:'private'},
    {...signal(24,'terms_seen'),ms:1},signal(25,'payment_tap')])assert.equal(recordFamilyDetails(db,batch(entry),now),false);
  db.exec("DELETE FROM product_analytics_metadata WHERE key='family_pay_controls_since'");
  assert.equal(query(),null);
  setupFamilyDetails(db,start+30000);
  assert.equal(query(),null);
});
test('family dates are inclusive Moscow days within the rolling window and never before launch',()=>{
  const time=Date.parse('2027-01-19T21:00:00Z');
  const range=query=>familyPeriod(new URLSearchParams(query),time);
  assert.equal(range('').from,'2026-12-22');
  assert.equal(range('period=today').from,'2027-01-20');
  assert.equal(range('period=custom&from=2026-12-22&to=2027-01-20').end,new Date(time).toISOString());
  const one=range('period=custom&from=2026-12-31&to=2026-12-31');
  assert.equal(one.start,'2026-12-30T21:00:00.000Z');
  assert.equal(one.end,'2026-12-31T20:59:59.999Z');
  for(const query of ['period=custom','period=custom&from=2026-12-22','period=custom&from=2026-12-21&to=2026-12-22',
    'period=custom&from=2026-12-31&to=2026-12-30','period=custom&from=2026-12-32&to=2027-01-02',
    'period=custom&from=2027-01-19&to=2027-01-21','period=today&from=2026-12-22','period=run&period=today',
    'period=custom&from=2026-12-22&to=2026-12-22&to=2027-01-01','period=other']){
    assert.throws(()=>range(query),{status:400});
  }
  assert.throws(()=>familyPeriod(new URLSearchParams('period=custom&from=2026-12-18&to=2026-12-19'),now),{status:400});
});
test('a past day filters visits, answers, links and created orders together and retains later payment status',t=>{
  const db=fixture(t),time=now+86400000;
  const query='&period=custom&from=2026-12-19&to=2026-12-19';
  const summary=()=>familyLinkReport(db,new URLSearchParams(query),time);
  const midnight='2026-12-19T21:00:00.000Z';
  addEvent(db,'quiz');
  addEvent(db,'calculated',visit,'2026-12-19T20:59:59.999Z');
  addEvent(db,'checkout',visit,midnight);
  addEvent(db,'quiz',randomUUID(),midnight);
  countFamilyLink(db,'budget','quiz',now);
  countFamilyLink(db,'list','quiz',Date.parse(midnight));
  assert.ok(recordFamilyDetails(db,batch(ev(1,1,'open')),now));
  assert.ok(recordFamilyDetails(db,batch(ev(2,1,'close')),time));
  order(db);
  db.prepare('UPDATE family_web_orders SET paid_at=?').run(midnight);
  db.prepare("INSERT INTO family_web_orders VALUES('later','live',1235,34900,?,NULL,NULL,NULL,'{}',NULL,'web')").run(midnight);
  const f=summary();
  assert.equal(f.site.quiz,1);
  assert.equal(f.site.calculated,1);
  assert.equal(f.site.checkout,0);
  assert.equal(f.byEdition.list.quiz,0);
  assert.equal(f.tagged.quiz,1);
  assert.equal(f.site.orders,1);
  assert.equal(f.tagged.paid,1);
  assert.equal(f.site.kopecks,34900);
  assert.equal(read(db,'paid',query,time).total,1);
  assert.equal(read(db,'unpaid',query,time).total,0);
  const details=read(db,'quiz',query,time);
  assert.equal(details.total,1);
  assert.deepEqual(details.visits[0].events.map(e=>e.action),['quiz','calculated']);
  assert.deepEqual(details.visits[0].steps.map(s=>s.kind),['open']);
  assert.equal(read(db,'quiz','&period=today',time).total,2);
  assert.equal(read(db,'orders','',time).total,2);
  assert.equal(familyLinkReport(db,new URLSearchParams('period=custom&from=2026-12-19&to=2026-12-20'),time).site.quiz,2);
});
test('first-party details accept only bounded typed values, no products, identifiers or payment claims',t=>{
  const db=fixture(t);
  const event=ev(1,1,'done',[2,2]);
  for(const entry of [{...event,text:'hi'},ev(1,0,'done',[13]),ev(1,0,'done',[1,1]),ev(1,1,'done',[3,4]),
    ev(1,2,'done',Array(21).fill(7)),ev(1,3,'done',0),ev(1,4,'done',{style:'quick',devices:['fake']}),
    ev(1,5,'change',['secret']),ev(1,6,'done',{product:'secret'}),ev(1,7,'result',{store:0,cost:-1}),
    ev(1,8,'paid'),ev(1,8,'reason','phone'),ev(129,0,'open'),{...event,ago:600001}]){
    assert.equal(recordFamilyDetails(db,batch(event,entry),now),false);
  }
  assert.equal(recordFamilyDetails(db,{...batch(event),yclid:'private'},now),false);
  assert.equal(recordFamilyDetails(db,{...batch(event),attempt:19},now),false);
  assert.equal(read(db,'all').total,0);
  assert.ok(recordFamilyDetails(db,batch(event,ev(2,2,'done',Array(21).fill(3)),ev(3,3,'block'),ev(4,3,'close'),ev(5,3,'reason','long')),now));
  assert.ok(recordFamilyDetails(db,{...batch(ev(1,1,'done',[1,0])),attempt:2},now));
  const result=read(db,'stopped');
  assert.equal(result.visits[0].steps.length,5);
  assert.deepEqual(result.visits[0].steps[0].value,[2,2]);
  assert.equal(result.visits[0].issue,true);
  assert.equal(read(db,'reason').total,1);
  assert.equal(read(db,'errors').total,1);
  assert.equal(read(db,'orders').total,0);
  assert.ok(!JSON.stringify(result).includes(visit));
  purgeFamilyDetails(db,now+30*86400000);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM family_quiz_steps').get().n,0);
});
test('historical, paused, incomplete and completed visits stay distinct across dates and pages',t=>{
  const db=fixture(t);
  addEvent(db,'quiz');
  addEvent(db,'calculated');
  addEvent(db,'view',randomUUID(),'2026-12-18T20:59:59.000Z');
  for(let i=0;i<16;i++)addEvent(db,'view',randomUUID());
  assert.equal(read(db,'all').total,17);
  assert.equal(read(db,'all','&page=1').visits.length,2);
  assert.equal(read(db,'before').total,0);
  assert.equal(read(db,'after').total,1);
  assert.equal(read(db,'stopped').total,0);
  assert.equal(read(db,'stopped','',now+1800000).total,1);
  assert.deepEqual(read(db,'quiz').visits[0].steps,[]);
  assert.equal(read(db,'quiz','&edition=budget').total,0);
  db.prepare("INSERT INTO family_web_attribution VALUES(?,'717740041',?)").run(visit,familyEditions.budget);
  assert.equal(read(db,'quiz','&edition=budget').total,1);
  assert.equal(read(db,'quiz','&edition=list').total,0);
  addEvent(db,'checkout');
  assert.equal(read(db,'after').total,0);
  assert.equal(read(db,'checkout').total,1);
});
test('order cards have only approved fields, no inferred joins, return without payment is distinct from confirmed fulfilment',t=>{
  const db=fixture(t);
  order(db);
  recordFamilyBasket(db,'hidden-order',623400,new Date(now));
  recordFamilyBasket(db,'hidden-order',600,new Date(now));
  familyFormSent(db,'hidden-order',new Date(now));
  addEvent(db,'checkout');
  recordFamilyDetails(db,batch(ev(1,8,'failed_return'),ev(2,8,'reason','payment')),now);
  const report=read(db,'unpaid','&edition=budget');
  const o=report.orders[0];
  assert.equal(o.basket,623400);
  assert.equal(o.handoffs,1);
  assert.equal(o.platform,'telegram');
  assert.equal(o.visit,null);
  assert.deepEqual(o.values.slice(5),[1,1]);
  assert.doesNotMatch(JSON.stringify(o),/secret|private|hidden-order|1234|payload_json|owner_hash/);
  assert.equal(read(db,'unpaid','&edition=list').total,0);
  assert.equal(read(db,'stopped').total,1);
  db.prepare("INSERT INTO family_order_attribution VALUES('hidden-order',?)").run(visit);
  const linked=read(db,'checkout').visits[0];
  assert.equal(linked.orders[0].order,o.key);
  assert.equal(linked.key,read(db,'unpaid').orders[0].visit);
  db.exec("UPDATE family_web_orders SET paid_at=created_at, claimed_at=created_at;INSERT INTO family_web_max_orders VALUES('hidden-order','private',0)");
  assert.equal(read(db,'stopped').total,0);
  assert.equal(read(db,'unpaid').total,0);
  assert.equal(read(db,'paid').orders[0].platform,'max');
  db.exec("UPDATE family_web_max_orders SET internal=1");
  assert.equal(read(db,'orders').total,0);
  assert.equal(read(db,'checkout').total,0);
  db.exec("DELETE FROM family_web_max_orders;UPDATE family_web_orders SET user_id='x';INSERT INTO users VALUES('x','private-test:owner')");
  assert.equal(read(db,'orders').total,0);
  db.exec('DELETE FROM family_order_attribution');
  assert.deepEqual(read(db,'checkout').visits[0].orders,[]);
});
const xml=(result,state)=>'<OperationStateResponse><Result><Code>'+result+'</Code></Result>'+
  (state?'<State><Code>'+state+'</Code></State>':'')+'</OperationStateResponse>';
test('payment status reads only direct codes, ignoring text CDATA and unrelated payment method codes',()=>{
  const result='<Result><Code>0</Code><Description><![CDATA[OK]]></Description></Result>';
  const state='<State><Code>10</Code><Description><![CDATA[отмена <State><Code>100</Code></State>]]></Description></State>';
  const info='<Info><PaymentMethod><Code>100</Code><Description><![CDATA[A & B]]></Description></PaymentMethod></Info>';
  const wrap=body=>'<?xml version="1.0" encoding="utf-8"?>\n<OperationStateResponse xmlns="http://merchant.roboxchange.com/WebService/">'+body+'</OperationStateResponse>';
  assert.equal(parseFamilyStatus(wrap(result+state+info)),'cancelled');
  assert.equal(parseFamilyStatus(wrap(result+state.replace('>10<','>100<')+info)),'success');
  assert.equal(parseFamilyStatus(wrap(result.replace('>0<','>3<'))),'missing');
  for(const body of [result+state+state,result+result+state,result+info,result+state.replace(']]>',']>'),
    result+state.replace('</Code>','</Code><Code>100</Code>'),result+state.replace('>10<','>101<'),
    result+state.replace('>10<','><![CDATA[100]]><'),result+state.replace(/<\/State>$/,'</X>'),
    result+'<!DOCTYPE fake>'+state,result+'<!ENTITY fake "100">'+state,result+'<Info>'+state+'</Info>',
    result+state+'<Broken>',result+state+'<!--<Code>100</Code>-->'])assert.equal(parseFamilyStatus(wrap(body)),null,body);
});
test('payment inspection only reads a visible live order, never confirms it and handles missing operations separately',async t=>{
  const db=fixture(t);order(db);
  let calls=0;
  const transport=async(url,params)=>{
    calls++;
    assert.equal(url,'https://auth.robokassa.ru/Merchant/WebService/Service.asmx/OpStateExt');
    assert.equal(params.body.get('InvoiceID'),'1234');
    return new Response(xml(0,100));
  };
  assert.equal(parseFamilyStatus(xml(3)),'missing');
  assert.equal(parseFamilyStatus(xml(0,10)),'cancelled');
  assert.equal(parseFamilyStatus(xml(0,60)),'returned');
  assert.equal(parseFamilyStatus(xml(1,100)),null);
  assert.equal(parseFamilyStatus('broken xml'),null);
  assert.equal(await inspectFamilyPayment(db,'hidden-order',now,transport),null);
  const token=read(db,'orders').orders[0].key;
  assert.deepEqual(await inspectFamilyPayment(db,token,now,transport),{status:'success'});
  assert.equal(calls,1);
  assert.equal(read(db,'paid').total,0);
  assert.deepEqual(await inspectFamilyPayment(db,token,now,async()=>{throw Error();}),{status:null});
  db.exec("UPDATE family_web_orders SET mode='test'");
  assert.equal(await inspectFamilyPayment(db,token,now,transport),null);
  assert.equal(calls,1);
});
test('detail queue freezes when hidden, retries the same sequence, never stores answers and cancels pending edits on confirmation',async()=>{
  const values=[],handlers={},timers=[],storage=new Map();
  let time=0;
  const ctx={location:{origin:'https://dishfinder.ru'},window:{addEventListener(){}},
    document:{addEventListener:(k,fn)=>handlers[k]=fn,getElementById:()=>null,visibilityState:'visible'},
    performance:{now:()=>time},sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    setTimeout:fn=>{timers.push(fn);return fn;},clearTimeout:fn=>{const i=timers.indexOf(fn);if(i!==-1)timers.splice(i,1);},
    AbortSignal,fetch:async(url,options)=>{values.push(JSON.parse(options.body));return {ok:values.length>1};}};
  ctx.window.top=ctx.window.self=ctx.window;
  runInNewContext(readFileSync('src/family-web/delivery.js','utf8')+'\n'+readFileSync('src/family-web/details.js','utf8'),ctx);
  ctx.startFamilyDetails(visit,()=>ctx.document.visibilityState==='visible');
  const send=ctx.window.familyDetail;
  send(3,'open');time=900;
  send(3,'edit',()=>4567);send(3,'done',7899);send(4,'open');
  time=1200;ctx.document.visibilityState='hidden';handlers.visibilitychange();
  send(4,'done',{style:'any',devices:[]});
  await new Promise(resolve=>setImmediate(resolve));
  await timers.shift()();
  assert.equal(values[0].events.length,4);
  assert.equal(values[0].events[1].value,7899);
  assert.equal(values[1].attempt,2);
  assert.equal(values[1].events[0].seq,values[0].events[0].seq);
  time=90000;ctx.document.visibilityState='visible';handlers.visibilitychange();
  time+=600;send(4,'done',{style:'quick',devices:['stove']});
  ctx.document.visibilityState='hidden';handlers.visibilitychange();
  assert.equal(values.at(-1).events.at(-1).ms,600);
  assert.doesNotMatch(JSON.stringify([...storage]),/7899|4567|quick|stove/);
});

test('checkout visibility respects occlusion, hidden tabs and native disabled taps without tracking a drag',()=>{
  const fired=[],handlers={},win={addEventListener(){}},doc={visibilityState:'visible',addEventListener(){},getElementById:()=>null};
  win.self=win.top=win;
  const element=top=>({isConnected:true,contains(node){return node===this;},getClientRects:()=>[1],
    getBoundingClientRect:()=>({left:0,width:100,right:100,top,bottom:top+30,height:30})});
  const pay=element(60),box=element(0);pay.disabled=true;box.checked=false;
  const bottom={querySelector:q=>q==='#fq-consent'?box:pay,addEventListener:(k,fn)=>handlers[k]=fn};
  const dialog={open:true,hasAttribute:()=>false,addEventListener(){}};
  let measure;
  const ctx={location:{origin:'https://dishfinder.ru'},window:win,document:doc,performance:{now:()=>1},
    innerWidth:320,innerHeight:200,AbortController,getComputedStyle:()=>({opacity:'1',visibility:'visible'}),
    requestAnimationFrame:fn=>{measure=fn;},cancelAnimationFrame(){},setTimeout(){},clearTimeout(){},
    deliverFamilySignal:(path,at,make,finish)=>{fired.push(...make(1).events);finish(true);}};
  runInNewContext(readFileSync('src/family-web/details.js','utf8'),ctx);
  ctx.startFamilyDetails(visit,()=>doc.visibilityState==='visible');
  win.familyDetail(7,'open');
  const stop=win.familyWatchPayment(dialog,bottom);
  const tap={isPrimary:true,isTrusted:true,button:0,pointerId:1,clientX:50,clientY:75};
  const attempt=props=>{handlers.pointerdown(tap);handlers.pointerup({...tap,...props});};
  doc.elementFromPoint=()=>null;
  doc.visibilityState='hidden';measure();attempt({});
  doc.visibilityState='visible';measure();attempt({});
  doc.elementFromPoint=(_,y)=>y<30?box:bottom;
  measure();measure();
  attempt({clientX:75});attempt({button:2});attempt({isTrusted:false});
  handlers.pointerdown(tap);handlers.pointercancel();handlers.pointerup(tap);
  pay.disabled=false;box.checked=true;attempt({});
  win.familyDetail(7,'terms_on');
  assert.deepEqual(fired.map(x=>x.kind),['open','pay_ready','terms_seen','pay_seen','terms_on']);
  pay.disabled=true;box.checked=false;attempt({});attempt({});
  stop();
  assert.equal(fired.filter(x=>x.kind==='pay_blocked').length,1);
  assert.equal(fired.at(-1).value,null);
  assert.equal(fired.at(-1).ms,0);
  assert.ok(!JSON.stringify(fired).includes('clientX'));
});

test('comparison actions keep sample interactions separate from personal results and limit fields',t=>{
  const db=fixture(t);
  const result={store:6,first:6,second:7,cost:528400,base:551344,single:551344,month:96198};
  const item=batch(ev(1,7,'sample',[6,7]),ev(2,7,'result',result),ev(3,7,'breakdown','month'));
  assert(recordFamilyDetails(db,item,now));
  assert(recordFamilyDetails(db,{...item,attempt:2},now));
  assert.equal(db.prepare('SELECT count(*) n FROM family_quiz_steps').get().n,3);
  assert(!recordFamilyDetails(db,batch(ev(4,7,'result',{...result,notes:'extra'})),now));
  assert(!recordFamilyDetails(db,batch(ev(4,7,'result',{...result,base:1})),now));
  assert(!recordFamilyDetails(db,batch(ev(4,7,'breakdown','recipe')),now));
});
