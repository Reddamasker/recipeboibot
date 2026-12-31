// Isolated website and simulated browser. No real payment, credentials or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runInNewContext,Script} from 'node:vm';
import snapshot from '../src/family-web/moscow-20261218.json' with {type:'json'};
const directory=mkdtempSync(path.join(tmpdir(),'family-web-live-'));
const origin='https://dishfinder.ru',host='dishfinder.ru';
Object.assign(process.env,{
  NODE_ENV:'production',FAMILY_LIVE_ENABLED:'1',FAMILY_CHECKOUT_PREVIEW:'0',
  DATABASE_PATH:path.join(directory,'site.sqlite'),BOT_PLATFORM:'telegram',TEST_CONTOUR:'false',
  TELEGRAM_POLLING:'false',TEST_BOT_USERNAME:'',APP_URL:'https://recipeboibot.89-223-123-75.sslip.io',
  YANDEX_DIRECT_TOKEN:'',DASHBOARD_PREVIEW:'false',
  TELEGRAM_BOT_TOKEN:'isolated-fake-id',ROBOKASSA_MERCHANT_LOGIN:'fake-for-test',
  ROBOKASSA_PASSWORD1:'test-only-p1',ROBOKASSA_PASSWORD2:'test-only-p2',
  ROBOKASSA_HASH_ALGORITHM:'md5',ROBOKASSA_TEST:'false',PAYMENT_TAX:'none',YANDEX_METRIKA_COUNTER_ID:'114158743'
});
const {familySiteRoute,validatedFamilyMenu}=await import('../src/family-site.js');
const {db}=await import('../src/db.js');
const {moscowDate}=await import('../src/family-price-parser.js');
test.after(()=>{db.close();rmSync(directory,{recursive:true,force:true});});
const feed=structuredClone(snapshot);
feed.asOf=new Date().toISOString();
for(const store of feed.stores)for(const item of Object.values(store.items))item.age=moscowDate();
writeFileSync(path.join(directory,'family-menu-prices.json'),JSON.stringify(feed));
writeFileSync(path.join(directory,'family-sales.ready'),'isolated');

test('26 December Moscow: original Samokat data, single and split orders match server down to kopecks',async()=>{
  const now=Date.parse('2026-12-26T00:00:00+03:00');
  const {withExtraPrices}=await import('../src/family-prices.js');
  const raw=withExtraPrices(snapshot,now);
  const catalog={...raw,asOf:new Date(now).toISOString()};
  const S=FamilySavings(catalog,now), E=S.engine;
  const items=Object.values(snapshot.stores[12].items);
  assert.equal(items.length,21);
  assert.ok(items.every(p=>p.age==='18.12.2026'&&p.u.startsWith('https://samokat.ru/')));
  const before=FamilyMenuEngine.withPrices(raw,now-1).basket(E.fresh(),12);
  const after=E.basket(E.fresh(),12);
  assert.deepEqual([before.cost,before.stale,after.cost,after.found,after.stale],[711300,0,711300,21,21]);
  assert.deepEqual(after.staleDates,['18.12.2026']);
  for(const shops of [[12],[12,6]]){
    const report=S.calculate({...E.fresh(),store:12,shops}), quote=S.quote(report);
    const order={adults:2,kids:1,comparison:1,state:{...report.weeks[0].plan,shops},quote,basketCost:quote[0][1]};
    assert.equal(order.basketCost,shops.length===1?540900:405500);
    assert.equal(report.amount,shops.length===1?0:579100);
    const approved=validatedFamilyMenu(order,raw,now);
    assert.deepEqual(approved.bundle,S.pack(report));
    assert.deepEqual(approved.bundle.weeks.map(w=>w.list.reduce((s,p)=>s+p[3],0)),quote.map(q=>q[1]));
    assert.throws(()=>validatedFamilyMenu({...order,basketCost:order.basketCost+1},raw,now),{status:400});
    const receipt=FamilyReceipt(FamilySavings(null,now+30*86400000),JSON.parse(JSON.stringify(approved)));
    assert.equal(receipt.basket(receipt.initial(0),0).cost,order.basketCost);
    assert.deepEqual(receipt.basket(receipt.initial(0),0).staleDates,['18.12.2026']);
  }
  const ordinary=FamilyMenuEngine.withPrices(catalog,now);
  const state=ordinary.generate({...ordinary.fresh(),store:12,shops:[12]});
  const body={adults:2,kids:1,state,basketCost:ordinary.basket(state).cost};
  assert.deepEqual(validatedFamilyMenu(body,raw,now).state.plan,state.plan);
  const bad=structuredClone(raw);
  bad.stores[12].items={};
  assert.throws(()=>validatedFamilyMenu(body,bad,now),{status:400});
});

test('Lavka on 27 December: use the 20 confirmed base prices, never price the missing item at zero',async()=>{
  const now=Date.parse('2026-12-27T10:00:00+03:00');
  const {withExtraPrices}=await import('../src/family-prices.js');
  const raw=withExtraPrices(snapshot,now);
  const S=FamilySavings({...raw,asOf:new Date(now).toISOString()},now), E=S.engine;
  const store=E.stores.indexOf('Яндекс Лавка'), shops=[store];
  assert.deepEqual(E.info.availability[store],{
    required:21,found:20,stale:20,staleDates:['18.12.2026'],status:'partial',missing:true
  });
  assert.equal(E.basket(E.fresh(),store,{f:[100,0]}).cost,null);
  const report=S.calculate({...E.fresh(),store,shops}), quote=S.quote(report);
  assert.equal(quote.length,4);
  assert.ok(quote.every(q=>q[1]>0));
  assert.ok(report.weeks.every(w=>w.winner.staleDates.includes('18.12.2026')));
  const order={adults:2,kids:1,comparison:1,state:{...report.weeks[0].plan,shops},quote,basketCost:quote[0][1]};
  assert.deepEqual(validatedFamilyMenu(order,raw,now).bundle,S.pack(report));
});

async function route(pathname,body,headers={}){
  const req={method:body?'POST':'GET',headers:{host,origin,'content-type':'application/json',...headers}};
  const result={};
  const res={writeHead(status,headers){Object.assign(result,{status,headers});},end(bytes){result.text=bytes.toString();}};
  try{
    await familySiteRoute(req,res,new URL(pathname,origin),{
      bodyJson:async()=>body,json:(r,status,data)=>Object.assign(result,{status,data}),limit(){}
    });
  }catch(error){if(!error.status)throw error;result.status=error.status;}
  return result;
}
test('live HTML, CSP and contract are specific to the production site',async()=>{
  assert.equal((await route('/family-menu/',null,{host:'localhost'})).status,404);
  const page=await route('/family-menu/'),terms=await route('/family-menu/terms');
  assert.equal(page.status,200);
  assert.equal((await route('/api/family-menu/widget',{})).status,404);
  assert.equal((await route('/api/family-menu/widget-event',{})).status,404);
  assert.equal((await route('/api/family-menu/widget.js',null,{host:'localhost'})).status,404);
  assert.match(page.headers['content-security-policy'],/https:\/\/dishfinder\.ru\/api\/family-menu\/widget\.js;/);
  assert.match(page.headers['content-security-policy'],/frame-src [^;]*https:\/\/auth\.robokassa\.ru/);
  assert.match(page.text,/\/api\/family-menu\/widget-event/);
  assert.doesNotMatch(terms.headers['content-security-policy'],/robokassa|widget\.js/);
  assert.match(terms.text,/Ответ добровольный/);
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='family_test_widget'").get().n,0);
  const [markup,script]=page.text.split('<script>');
  assert.ok(markup.includes('200 ₽ за 30 дней'));
  assert.ok(!/тестов|без списания|\{\{/i.test(markup));
  const inline=script.split('</script>')[0];
  assert.doesNotThrow(()=>new Script(inline));
  assert.ok(inline.includes('familyPageMode="live"'));
  const hash=createHash('sha256').update(inline.replaceAll('\r\n','\n')).digest('base64');
  assert.ok(page.headers['content-security-policy'].includes("script-src 'sha256-"+hash+"'"));
  assert.equal(page.headers['referrer-policy'],'no-referrer');
  assert.match(terms.text,/href="\/offer.html"/);
  assert.match(terms.text,/href="\/privacy.html"/);
  assert.match(terms.text,/mailto:support@dishfinder.ru/);
  assert.doesNotMatch(terms.text,/тестов|без списания/i);
});
test('anonymous step reports require the public origin and reject extra parameters without changing funnel counts',async()=>{
  const url='/api/family-menu/steps',visit=randomUUID();
  const data={visit,events:[{step:3,kind:'done',value:7800,seq:1,ms:3500,ago:12}],attempt:1,dropped:0};
  assert.equal((await route(url,data,{origin:'https://other.invalid'})).status,403);
  assert.equal((await route(url,{...data,excluded:['private']})).status,400);
  assert.equal((await route(url,data)).status,200);
  assert.equal((await route(url,{...data,attempt:2})).status,200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM family_quiz_steps WHERE visit=?').get(visit).n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM family_web_events WHERE visit=?').get(visit).n,0);
});
test('live site requires a same-origin checkout, explicit live mode and consent before issuing the local form',async()=>{
  const endpoint='/api/family-menu/checkout',catalog=(await route('/api/family-menu/catalog')).data;
  const engine=FamilyMenuEngine.withPrices(catalog),state=engine.generate(engine.fresh());
  const order={state,adults:2,kids:1,consent:true,offerRub:200,checkoutKey:randomBytes(32).toString('hex'),basketCost:engine.basket(state).cost};
  assert.equal((await route(endpoint,order)).status,400);
  order.checkoutMode='live';
  for(const offerRub of [undefined,349,50,1])assert.equal((await route(endpoint,{...order,offerRub})).status,400);
  assert.equal((await route(endpoint,order,{origin:'https://other.invalid'})).status,403);
  assert.equal((await route(endpoint,{...order,consent:false})).status,400);
  const response=await route(endpoint,order);
  assert.equal(response.status,200);
  rmSync(path.join(directory,'family-sales.ready'));
  try {
    assert.equal((await route(endpoint,order)).status,503);
    assert.equal((await route('/api/family-menu/status',{id:response.data.id,checkoutKey:order.checkoutKey})).status,200);
  } finally { writeFileSync(path.join(directory,'family-sales.ready'),'isolated'); }
  assert.equal(response.data.mode,'live');
  assert.equal(response.data.priceRub,200);
  assert.equal(response.data.status,'pending');
  assert.equal(response.data.paymentUrl,origin+'/payment/start/'+response.data.id);
  assert.equal((await route(endpoint,order)).data.id,response.data.id);
  const params={id:response.data.id,checkoutKey:order.checkoutKey};
  const widget='/api/family-menu/widget',event=widget+'-event';
  const fields=(await route(widget,params)).data;
  assert.equal(fields.OutSum,'200.00');
  assert.equal(fields.Shp_contour,'production');
  assert.match(fields.InvId,/^8\d{11}$/);
  assert.ok(!('IsTest' in fields)&&!('Recurring' in fields)&&!('PaymentMethods' in fields));
  assert.equal(fields.SuccessUrl2,origin+'/family-menu/?return='+params.id);
  assert.equal((await route(widget,{...params,checkoutKey:'f'.repeat(64)})).status,404);
  assert.equal((await route(widget,{...params,IsTest:'1'})).status,400);
  assert.equal((await route(widget,params,{origin:'https://other.invalid'})).status,403);
  const ev={...params,run:randomUUID(),attempt:1,dropped:0,action:'launch',value:'',elapsed:null};
  assert.equal((await route(event,{...ev,extra:'no'})).status,400);
  assert.equal((await route(event,{...ev,action:'paid'})).status,400);
  for(const patch of [{},{attempt:2},{action:'window',elapsed:0},{action:'close',value:'not_started',elapsed:3150},
    {action:'survey'},{action:'answer',value:'method'}])assert.equal((await route(event,{...ev,...patch})).status,200);
  const {familyWidgetReport}=await import('../src/family-widget.js');
  const report=()=>familyWidgetReport(db,new Date().toISOString(),'live');
  assert.equal(report().total,1);
  assert.equal(report().median,3150);
  assert.equal(report().rows[0].events.answer,'method');
  const {familyDetailsReport}=await import('../src/family-detail-report.js');
  const card=familyDetailsReport(db,new URLSearchParams('filter=orders')).orders[0];
  assert.equal(card.widget.length,1);
  assert.equal(card.widget[0].events.close,'not_started');
  assert.equal(card.widget[0].events.answer,'method');
  assert.ok(!JSON.stringify(card).includes(params.id)&&!JSON.stringify(card).includes(ev.run));
  assert.equal((await route(event,{...ev,run:randomUUID(),action:'success'})).status,200);
  assert.equal((await route('/api/family-menu/status',params)).data.status,'pending');
  assert.equal(report().rows[0].paid,false);
});

test('only visible family offers enter the split, isolated from the visit, retries and later payments',async()=>{
  const {familyLinkReport}=await import('../src/family-link-stats.js');
  const {purgeFamilyPriceTest}=await import('../src/family-price-experiment.js');
  const receipt=randomUUID(),signal={receipt,offerRub:200,edition:'list',scenario:'single',variant:'week',action:'price_seen',attempt:1};
  const post=e=>route('/api/family-menu/events',e);
  for(const extra of [{visit:randomUUID()},{receipt:'bad'},{scenario:'custom'},{variant:'free'},{edition:'bad'},{attempt:0}])
    assert.equal((await post({...signal,...extra})).status,400);
  const time=Date.now();
  await post({...signal,receipt:randomUUID(),offerRub:undefined});
  const report=(at=time+60000)=>familyLinkReport(db,'run',at).priceTest.rows;
  const catalog=(await route('/api/family-menu/catalog')).data,planner=FamilySavings(catalog);
  const request={...planner.engine.fresh(),store:6,shops:[6]},r=planner.calculate(request);
  const state={...r.weeks[0].plan,shops:[6]},quote=planner.quote(r);
  const order={state,adults:2,kids:1,consent:true,offerRub:200,checkoutMode:'live',comparison:1,quote,
    priceReceipt:receipt,checkoutKey:randomBytes(32).toString('hex'),basketCost:quote[0][1]};
  const create=async data=>(await route('/api/family-menu/checkout',data)).data.id;
  const id=await create(order);
  assert.ok(id);
  assert.equal(await create({...order,priceReceipt:randomUUID()}),id);
  assert.deepEqual(report(),[]);
  assert.equal((await post({...signal,action:'price_intent'})).status,200);
  assert.equal((await post(signal)).status,200);
  assert.equal((await post({...signal,attempt:2,variant:'month',scenario:'flat'})).status,200);
  assert.deepEqual({...report()[0]},{edition:'list',scenario:'single',variant:'week',seen:1,intent:1,ordered:1,paid:0,claimed:0,mature:0,paid7:0});
  assert.equal(db.prepare('SELECT amount_kopeks FROM family_web_orders WHERE id=?').get(id).amount_kopeks,20000);
  db.prepare('UPDATE family_web_orders SET paid_at=created_at,claimed_at=created_at WHERE id=?').run(id);
  db.prepare('INSERT INTO family_web_max_orders VALUES(?,?,0)').run(id,'anonymous-max-price');
  assert.equal(report()[0].paid,1);
  assert.equal(report()[0].claimed,1);
  assert.equal(report(time+8*86400000)[0].paid7,1);
  assert.equal(report(time+8*86400000)[0].mature,1);
  assert.equal(report()[0].paid7,0);
  assert.equal(JSON.stringify(report()).includes(receipt),false);
  assert.equal(db.prepare('SELECT count(*) n FROM family_price_orders WHERE receipt=?').get(receipt).n,0);
  db.prepare('UPDATE family_web_max_orders SET internal=1 WHERE order_id=?').run(id);
  assert.deepEqual(report(),[]);
  for(const scenario of ['flat','partial','saving'])await post({...signal,receipt:randomUUID(),variant:'month',scenario,edition:undefined});
  assert.equal(report().length,3);
  assert.equal(report().every(r=>r.variant==='month'&&r.edition===null&&r.ordered===0),true);
  purgeFamilyPriceTest(db,new Date(time+60000).toISOString());
  assert.deepEqual(report(),[]);
  assert.equal(db.prepare('SELECT count(*) n FROM family_price_orders').get().n,0);
});

test('public counter is allowed on the landing only, returns and anonymous goals remain isolated',async()=>{
  const page=await route('/family-menu/?return=hidden-order-id');
  const frame=await route('/family-menu/metrics-frame');
  assert.equal(frame.status,200);
  assert.match(page.headers['content-security-policy'],/frame-src 'self'/);
  assert.match(page.headers['content-security-policy'],/frame-src 'self' https:\/\/auth\.robokassa\.ru/);
  assert.doesNotMatch(frame.headers['content-security-policy'],/robokassa|widget\.js/);
  assert.doesNotMatch(page.headers['content-security-policy'],/yandex/);
  assert.doesNotMatch(page.text,/hidden-order-id|<script[^>]+src=/);
  const publicPage=await route('/family-menu/');
  assert.match(publicPage.headers['content-security-policy'],/script-src 'sha256-[^']+' https:\/\/mc\.yandex\.ru/);
  assert.match(publicPage.headers['content-security-policy'],/frame-ancestors https:\/\/metrika\.yandex\.ru/);
  assert.match(publicPage.text,/webvisor:true,clickmap:true,trackLinks:true/);
  assert.doesNotMatch((await route('/family-menu/?failed=1')).headers['content-security-policy'],/yandex/);
  assert.match(frame.headers['content-security-policy'],/frame-ancestors 'self'; sandbox allow-scripts;/);
  assert.doesNotMatch(frame.headers['content-security-policy'],/allow-same-origin|unsafe-inline|unsafe-eval/);
  assert.equal(frame.headers['referrer-policy'],'no-referrer');
  const script=frame.text.split('<script>')[1].split('</script>')[0];
  assert.ok(frame.headers['content-security-policy'].includes(createHash('sha256').update(script.replaceAll('\r\n','\n')).digest('base64')));
  assert.doesNotThrow(()=>new Script(script));
  assert.equal((await route('/family-menu/metrics-frame?return=x')).status,404);
  assert.equal((await route('/family-menu/metrics-frame',null,{host:'localhost'})).status,404);
  assert.equal((await route('/family-menu/measure-v1')).status,404);
  assert.equal((await route('/family-menu/measure-v1?return=x',null,{host:'www.dishfinder.ru'})).status,404);
  const measure=await route('/family-menu/measure-v1',null,{host:'www.dishfinder.ru'});
  assert.equal(measure.status,200);
  assert.ok(measure.headers['content-security-policy'].includes("frame-ancestors https://dishfinder.ru; sandbox allow-scripts allow-same-origin;"));
  assert.ok(publicPage.headers['content-security-policy'].includes('https://www.dishfinder.ru'));
});

test('a consented click is linked exactly once, stays separate from the menu, and is erased on withdrawal',async()=>{
  const visit=randomUUID(),url='/api/family-menu/attribution',pay='/api/family-menu/checkout';
  const click={campaign:'ya-family-menu-202612',utm_source:'ya',utm_medium:'cpc',utm_campaign:'family_menu_search_202612',
    yclid:'111000111000111000111',campaign_id:'123456789',ad_id:'1844674407370955161'};
  const accept={visit,version:'family-ads-20261218-v1',allow:true,click};
  const catalog=(await route('/api/family-menu/catalog')).data,E=FamilyMenuEngine.withPrices(catalog);
  const state=E.generate(E.fresh()),order={state,adults:2,kids:1,consent:true,offerRub:200,checkoutMode:'live',
    checkoutKey:randomBytes(32).toString('hex'),basketCost:E.basket(state).cost};
  const raw=await route(pay,{...order,adVisit:visit});
  assert.equal(raw.status,200);
  assert.equal((await route(url,accept,{origin:'https://other.invalid'})).status,403);
  for(const other of [{version:'x'},{allow:1},{visit:'public'},{extra:'secret'},
    ...[{utm_source:'other'},{campaign:'ya-my-recipes-202612'},{utm_campaign:'other'},{yclid:'123abc'},
      {yclid:'1'.repeat(129)},{campaign_id:123},{ad_id:'-1'},{query:'secret'}].map(extra=>({click:{...click,...extra}}))]){
    assert.equal((await route(url,{...accept,...other})).status,400);
  }
  assert.equal((await route(url,accept)).status,200);
  assert.equal((await route(url,accept)).status,200);
  assert.equal((await route(url,{...accept,click:{...click,yclid:'2'}})).status,400);
  assert.equal((await route(pay,{...order,adVisit:visit})).data.id,raw.data.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_order_attribution').get().n,0);
  const attributed={...order,checkoutKey:randomBytes(32).toString('hex'),adVisit:visit};
  const response=await route(pay,attributed);
  assert.equal(response.status,200);
  assert.equal((await route(pay,attributed)).data.id,response.data.id);
  const row=db.prepare('SELECT a.*,o.payload_json,o.consent_version AS terms FROM family_web_attribution a JOIN family_order_attribution l USING(visit) JOIN family_web_orders o ON o.id=l.order_id WHERE o.id=?').get(response.data.id);
  assert.equal(row.yclid,click.yclid);
  assert.equal(row.ad_id,click.ad_id);
  assert.equal(row.terms,'family-live-20261221-v4');
  assert.doesNotMatch(row.payload_json+JSON.stringify(response),/yclid|adVisit|campaign_id|1844674407370955161/);
  const revoke={visit,version:accept.version,allow:false};
  assert.equal((await route(url,revoke)).status,200);
  assert.equal((await route(url,revoke)).status,200);
  assert.equal((await route(url,accept)).status,400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_order_attribution').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_web_attribution').get().n,0);
  assert.equal((await route('/api/family-menu/status',{id:response.data.id,checkoutKey:attributed.checkoutKey})).status,200);
});

test('anonymous link totals are separate from ad consent and survive retries without tying an order to a visit',async()=>{
  const {familyLinkReport}=await import('../src/family-link-stats.js');
  const visit=randomUUID(),post='/api/family-menu/events';
  const event={visit,edition:'budget',action:'view',duration:null,attempt:1,dropped:0};
  for(const other of [{edition:'invalid'},{edition:123},{yclid:'456'},{url:'private'}])
    assert.equal((await route(post,{...event,...other})).status,400);
  for(const action of ['view','quiz','calculated','checkout','notice_declined','cancel','error']){
    assert.equal((await route(post,{...event,action})).status,200);
    assert.equal((await route(post,{...event,action,attempt:2,edition:'list'})).status,200);
  }
  await route(post,{...event,visit:randomUUID(),edition:undefined});
  await route(post,{...event,visit:randomUUID(),edition:'campaign'});
  const catalog=(await route('/api/family-menu/catalog')).data,E=FamilyMenuEngine.withPrices(catalog);
  const state=E.generate(E.fresh()),order={state,adults:2,kids:1,consent:true,offerRub:200,checkoutMode:'live',
    checkoutKey:randomBytes(32).toString('hex'),basketCost:E.basket(state).cost,edition:'budget'};
  const pay='/api/family-menu/checkout',id=(await route(pay,order)).data.id;
  assert.equal((await route(pay,{...order,edition:'list'})).data.id,id);
  const read=()=>familyLinkReport(db,'today');
  assert.equal(read().tagged.paid,0);
  assert.equal(read().tagged.orders,1);
  assert.equal(read().tagged.view,2);
  assert.ok(read().site.view>read().tagged.view);
  assert.equal(read().byEdition.list.view,0);
  assert.equal(read().byEdition.budget.quiz,1);
  assert.equal(read().byEdition.budget.error,1);
  assert.equal(read().byEdition.budget.cancel,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM family_order_attribution').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM family_web_attribution').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM family_link_days').get().n,7);
  assert.deepEqual(db.prepare('PRAGMA table_info(family_link_days)').all().map(row=>row.name),['day','edition','action','n']);
  db.prepare('UPDATE family_web_orders SET paid_at=created_at WHERE id=?').run(id);
  assert.equal(read().byEdition.budget.kopecks,20000);
  assert.equal(read().byEdition.budget.paid,1);
  assert.equal(read().byEdition.budget.claimed,0);
  db.prepare('INSERT INTO family_web_max_orders VALUES(?,?,0)').run(id,'anonymous-max');
  db.prepare('UPDATE family_web_orders SET claimed_at=paid_at WHERE id=?').run(id);
  assert.equal(read().byEdition.budget.claimed,1);
  db.prepare('UPDATE family_web_max_orders SET internal=1 WHERE order_id=?').run(id);
  assert.equal(read().tagged.orders,0);
  assert.equal(read().tagged.paid,0);
  assert.ok(!JSON.stringify(read()).includes(visit)&&!JSON.stringify(read()).includes(id));
});

test('family campaign report requires owner login, never calls MAX or reports unavailable spend as zero',async()=>{
  const {createServer}=await import('../src/server.js');
  const {createDashboardPassword,openDashboardSession}=await import('../src/funnel-auth.js');
  const server=createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const url='http://127.0.0.1:'+server.address().port+'/api/dashboard/';
    const headers={cookie:'funnel_session='+openDashboardSession(createDashboardPassword())};
    for(const path of ['funnel?campaign=ya-family-menu-202612&','family-details?','family-spend?']){
      const request=url+path+'period=custom&from=2026-12-19&to=2026-12-18';
      assert.equal((await fetch(request)).status,401);
      assert.equal((await fetch(request,{headers})).status,400);
    }
    for(const path of ['funnel?campaign=ya-family-menu-202612','family-spend?period=today']){
      assert.equal((await fetch(url+path)).status,401);
      const r=await fetch(url+path,{headers});assert.equal(r.status,200);
      const data=await r.json();
      if(path.startsWith('family-spend'))assert.equal(data.stats,null);
      else {
        assert.ok(data.familyOnly && data.family.site && data.family.byEdition);
        assert.equal(data.campaign.slug,'ya-family-menu-202612');
        assert.equal(data.collectionAd.slug,'ya-my-recipes-202612');
        assert.doesNotMatch(JSON.stringify(data.family),/yclid|order_id|telegram_id|owner_hash|browser_hash|visit_id/);
      }
    }
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
const source=readFileSync(new URL('../src/family-web/checkout.js',import.meta.url),'utf8');
const runBrowser=async({priceRub=200,platform='telegram',status='paid',mode='live',base=origin,link,missing=false}={})=>{
  const id=randomUUID(),key=randomBytes(32).toString('hex'),requests=[],links=[],nodes={},actions=[];
  const element=selector=>nodes[selector]??={addEventListener(){},showModal(){this.open=true;},replaceChildren(){actions.length=0;},append(el){actions.push(el);}};
  const expected=platform==='max'?'https://max.ru/id500912857935_bot':'https://t.me/Recipeboibot';
  const botUrl=link||expected+'?start='+(status==='claimed'?'family_menu':'fl_'+'x'.repeat(43));
  const ctx={
    familyPageMode:'live',window:{addEventListener(){}},URLSearchParams,AbortSignal,
    document:{querySelector:element,querySelectorAll:()=>[],createElement:()=>({addEventListener(name,fn){this.click=fn;}})},
    location:{origin:base,search:'?return='+id,assign:u=>links.push(u)},
    sessionStorage:{getItem:k=>missing?null:k==='fw-checkout:latest'?id:key},
    fetch:async(url,options)=>{
      requests.push([url,options]);
      return {ok:true,json:async()=>({mode,id,priceRub,platform,status,botUrl})};
    },setTimeout:fn=>fn()
  };
  runInNewContext(source,ctx);
  await new Promise(resolve=>setImmediate(resolve));
  return {requests,links,actions,nodes,botUrl};
};
test('only authenticated live order status can open the selected production bot or restore access',async()=>{
  for(const platform of ['telegram','max']){
    const legacy=await runBrowser({platform,priceRub:349});
    assert.deepEqual(legacy.links,[legacy.botUrl]);
    const paid=await runBrowser({platform});
    assert.deepEqual(paid.links,[paid.botUrl]);
    assert.equal(paid.requests[0][0],'/api/family-menu/status');
    assert.equal(paid.requests[0][1].redirect,'error');
    assert.equal(paid.nodes['#resume-order'].hidden,false);
    const claimed=await runBrowser({platform,status:'claimed'});
    assert.deepEqual(claimed.links,[]);
    await claimed.actions[0].click();
    assert.deepEqual(claimed.links,[claimed.botUrl]);
  }
  for(const options of [{priceRub:50},{mode:'test'},{missing:true},{base:'https://other.invalid'},
    {link:'https://t.me/recipeboi_test_bot?start=fm_'+'x'.repeat(43)},
    {link:'https://t.me/Recipeboibot?start=fm_'+'x'.repeat(43)},
    {link:'https://max.ru/id500912857935_bot?start=fl_'+'x'.repeat(43)}]){
    const browser=await runBrowser(options);
    assert.deepEqual(browser.links,[]);
    if(options.missing||options.base)assert.equal(browser.requests.length,0);
  }
});

test('a live comparison is rebuilt on the server, not trusted from the anonymous request',async()=>{
  const prices=(await route('/api/family-menu/catalog')).data;
  const planner=FamilySavings(prices,Date.parse(prices.asOf));
  const config={...planner.engine.fresh(),store:6,shops:[6,7]};
  const report=planner.calculate(config);
  const quote=planner.quote(report);
  const state={...report.weeks[0].plan,shops:[6,7]};
  const body={state,comparison:1,quote,adults:2,kids:1,consent:true,offerRub:200,checkoutMode:'live',checkoutKey:randomBytes(32).toString('hex'),basketCost:quote[0][1]};
  const url='/api/family-menu/checkout';
  const altered=structuredClone(body);altered.quote[2][1]++;
  for(const invalid of [altered,{...body,basketCost:body.basketCost+1},{...body,quote:[]},{...body,consent:false},{...body,state:{...state,shops:[7,6]}}]){
    assert.equal((await route(url,invalid)).status,400);
  }
  const created=await route(url,{...body,bundle:{weeks:['untrusted']}});
  assert.equal(created.status,200);assert.equal(created.data.priceRub,200);
  assert.equal(created.data.status,'pending');
  assert.equal(created.data.paymentUrl,origin+'/payment/start/'+created.data.id);
  assert(!created.data.payload&&!created.data.bundle);
  assert.equal((await route(url,body)).data.id,created.data.id);
  const row=db.prepare('SELECT payload_json,paid_at FROM family_web_orders WHERE id=?').get(created.data.id);
  assert.equal(row.paid_at,null);
  assert.deepEqual(JSON.parse(row.payload_json).bundle,JSON.parse(JSON.stringify(planner.pack(report))));
});

test('checkout binds a fresh click without a visit, reports only totals and respects withdrawal',async()=>{
  const {familyLinkReport}=await import('../src/family-link-stats.js');
  const {expireOrderClicks,orderClickBasis}=await import('../src/family-web/order-clicks.mjs');
  const catalog=(await route('/api/family-menu/catalog')).data,E=FamilyMenuEngine.withPrices(catalog);
  const state=E.generate(E.fresh()),order={state,adults:2,kids:1,consent:true,offerRub:200,checkoutMode:'live',
    checkoutKey:randomBytes(32).toString('hex'),edition:'budget',basketCost:E.basket(state).cost};
  const link={key:randomUUID(),yclid:'999000111000111000111',campaign_id:'717740041',ad_id:'1930174373516323420'};
  const pay='/api/family-menu/checkout',off='/api/family-menu/attribution';
  const create=(orderClick,checkoutKey=randomBytes(32).toString('hex'))=>route(pay,{...order,orderClick,checkoutKey});
  const read=id=>db.prepare('SELECT * FROM family_order_clicks WHERE order_id=?').get(id);
  const result=await create(link,order.checkoutKey);
  assert.equal(result.status,200);
  const id=result.data.id;
  assert.equal(read(id).yclid,link.yclid);
  assert.equal(read(id).basis,orderClickBasis);
  assert.notEqual(read(id).removal_hash,link.key);
  assert.equal((await create({...link,yclid:'1'},order.checkoutKey)).data.id,id);
  assert.equal(read(id).yclid,link.yclid);
  assert.equal(db.prepare('SELECT * FROM family_order_attribution WHERE order_id=?').get(id),undefined);
  const report=()=>familyLinkReport(db,'today',Date.now()+1000);
  assert.deepEqual(report().orderClicks.all,{orders:1,paid:0});
  assert.deepEqual(report().orderClicks.budget,{orders:1,paid:0});
  assert.deepEqual(report().orderClicks.list,{orders:0,paid:0});
  const payload=db.prepare('SELECT payload_json FROM family_web_orders WHERE id=?').get(id).payload_json;
  assert.doesNotMatch(JSON.stringify([result,report(),payload]),/yclid|999000111000111000111|removal_hash|1930174373516323420/);
  for(const change of [{ad_id:'1'},{ad_id:undefined},{campaign_id:'321'},{key:'secret'},{yclid:'0'},{yclid:'1'.repeat(129)},{extra:'secret'}]){
    const response=await create({...link,...change});
    assert.equal(response.status,200);
    assert.equal(read(response.data.id),undefined);
  }
  assert.equal((await route(off,{orderOptOut:link.key},{origin:'https://other.invalid'})).status,403);
  assert.equal((await route(off,{orderOptOut:link.key,extra:1})).status,400);
  assert.equal((await route(off,{orderOptOut:'bad'})).status,400);
  assert.equal(read(id).yclid,link.yclid);
  for(let i=0;i<2;i++)assert.equal((await route(off,{orderOptOut:link.key})).status,200);
  assert.equal(read(id),undefined);
  assert.equal(read((await create(link)).data.id),undefined);
  assert.equal((await create({...link,key:randomUUID()},order.checkoutKey)).data.id,id);
  assert.equal(read(id),undefined);
  assert.equal(report().orderClicks.all.orders,0);
  assert.equal((await route('/api/family-menu/status',{id,checkoutKey:order.checkoutKey})).status,200);
  const pending=(await create({...link,key:randomUUID()})).data.id;
  const paid=(await create({...link,key:randomUUID()})).data.id;
  db.prepare('UPDATE family_web_orders SET paid_at=created_at WHERE id=?').run(paid);
  assert.equal(report().orderClicks.all.paid,1);
  expireOrderClicks(db,Date.now()+86400000);
  assert.equal(read(pending),undefined);
  assert.ok(read(paid));
  expireOrderClicks(db,Date.now()+21*86400000);
  assert.equal(read(paid),undefined);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM family_order_click_blocks').get().n,0);
});

test('funnel links only a granted browser, deduplicates checkout, and withdrawal wins over late acknowledgements',async()=>{
  const {familyLinkReport}=await import('../src/family-link-stats.js');
  const {familyFunnelVersion}=await import('../src/family-web/direct.mjs');
  const grant={version:familyFunnelVersion,entry:'hero',key:randomUUID(),state:'accepted',edition:'budget'};
  const attr='/api/family-menu/attribution',pay='/api/family-menu/checkout';
  const post=update=>route(attr,{funnel:{...grant,...update}});
  for(const invalid of [{key:'x'},{state:'paid'},{edition:'not-ad'},{entry:'other'},{client:'123'},{version:'stale'}])
    assert.equal((await post(invalid)).status,400);
  const E=FamilyMenuEngine.withPrices((await route('/api/family-menu/catalog')).data),state=E.generate(E.fresh());
  const order={state,adults:2,kids:1,consent:true,offerRub:200,checkoutMode:'live',edition:'budget',basketCost:E.basket(state).cost};
  const measurement={key:grant.key,client:'10023456789012345678'};
  const create=(changes={})=>route(pay,{...order,measurement,checkoutKey:randomBytes(32).toString('hex'),...changes});
  const read=id=>db.prepare('SELECT * FROM family_order_clients WHERE order_id=?').get(id);
  assert.equal(read((await create()).data.id),undefined);
  for(const state of ['accepted','ready','accepted'])assert.equal((await post({state})).status,200);
  assert.equal((await post({entry:'example'})).status,400);
  assert.equal(read((await create({measurement:{...measurement,client:'broken'}})).data.id),undefined);
  assert.equal(read((await create({edition:'list'})).data.id),undefined);
  const checkoutKey=randomBytes(32).toString('hex');
  const id=(await create({checkoutKey})).data.id;
  assert.equal(read(id).client_id,measurement.client);
  await create({checkoutKey,measurement:{...measurement,client:'555'}});
  assert.equal(read(id).client_id,measurement.client);
  const report=()=>familyLinkReport(db,'today',Date.now()+1000);
  assert.deepEqual(report().funnel.budget,{grants:1,ready:1,failed:0,clients:1,paid:0});
  assert.ok(!JSON.stringify(report()).includes(measurement.client));
  assert.equal((await route(attr,{orderOptOut:grant.key})).status,200);
  assert.equal(read(id),undefined);
  assert.equal((await post({state:'ready'})).status,400);
  assert.equal(report().funnel.budget.grants,0);
});

test('delivery is anonymous, cumulative per consent, segmented, revocable and distinct from retried visible results',async()=>{
  const {familyLinkReport}=await import('../src/family-link-stats.js');
  const {familyFunnelVersion}=await import('../src/family-web/direct.mjs');
  const attr='/api/family-menu/attribution', key=randomUUID();
  const base={entry:'hero',version:familyFunnelVersion,edition:'list',key};
  const post=async data=>(await route(attr,{funnel:{...base,...data}})).status;
  const progress=signals=>post({state:'progress',signals});
  const report=()=>familyLinkReport(db,'today',Date.now()+1000);
  const before=report();
  assert.equal(await progress(['result']),400);
  for(const source of ['valid','valid'])assert.equal(await post({state:'accepted',source}),200);
  for(const patch of [{source:'12345'},{source:'missing',edition:undefined},{yclid:'12345'},{source:'valid',signals:['goal']}])
    assert.equal(await post({state:'accepted',...patch}),400);
  for(const flags of [['paid'],[],['goal','goal'],['goal','other'],['goal'],['hit']])assert.equal(await progress(flags),400);
  for(const flags of [['tagged','hit','result','goal'],['tagged'],['result'],['tagged','hit','result','goal']])
    assert.equal(await progress(flags),200);
  assert.equal(await post({state:'progress',edition:'budget',signals:['hit']}),400);
  for(const source of ['missing','invalid']){
    const alt={key:randomUUID(),edition:'budget'};
    assert.equal(await post({...alt,state:'accepted',source}),200);
    assert.equal(await post({...alt,state:'progress',signals:['tagged']}),400);
    assert.equal(await post({...alt,state:'progress',signals:['result','goal']}),200);
  }
  const event={visit:randomUUID(),action:'calculated',attempt:5,duration:3500,dropped:0,ago:1800,edition:'list'};
  const send=async patch=>(await route('/api/family-menu/events',{...event,...patch})).status;
  for(const patch of [{ago:-1},{ago:600001},{attempt:19},{attempt:1},{ago:'7'},{yclid:'12345'}])
    assert.equal(await send(patch),400);
  const start=Date.now();
  assert.equal(await send({}),200);
  assert.equal(await send({attempt:6,ago:2100}),200);
  const logged=db.prepare('SELECT created_at FROM family_web_events WHERE visit=?').get(event.visit);
  assert.ok(Date.parse(logged.created_at)>=start-1800&&Date.parse(logged.created_at)<=Date.now()-1800);
  const snapshot=report(), d=snapshot.delivery;
  assert.equal(snapshot.tagged.calculated,before.tagged.calculated+1);
  assert.deepEqual(d.list,{valid:1,missing:0,invalid:0,tagged:1,hit:1,result:1,goal:1,retried:before.delivery.list.retried+1});
  assert.equal(d.all.missing,1);assert.equal(d.budget.invalid,1);assert.equal(d.all.goal,3);
  assert.ok(!JSON.stringify(d).includes(key));
  assert.equal((await route(attr,{orderOptOut:key})).status,200);
  assert.equal(await progress(['result','goal']),400);
  assert.equal(report().delivery.list.goal,0);
  assert.equal(report().delivery.list.retried,d.list.retried);
  assert.equal(report().delivery.all.goal,2);
});

test('price allocation is live-only, same-origin and independent of a visible offer or a retry',async()=>{
  const {familyLinkReport}=await import('../src/family-link-stats.js');
  const api='/api/family-menu/price-assignment',data={receipt:randomUUID(),offerRub:200};
  const report=()=>familyLinkReport(db,'today',Date.now()+1000).priceTest;
  assert.equal((await route(api,data,{host:'localhost'})).status,404);
  assert.equal((await route(api,data,{origin:'https://other.invalid'})).status,403);
  assert.equal((await route(api,null)).status,405);
  for(const bad of [{receipt:'bad'},{offerRub:349},{visit:randomUUID()},{variant:'month'}])
    assert.equal((await route(api,{...data,...bad})).status,400);
  assert.equal(report().allocation.month+report().allocation.week,0);
  const replies=await Promise.all(Array.from({length:8},()=>route(api,data)));
  const {variant}=replies[0].data;
  assert.ok(['month','week'].includes(variant));
  assert.ok(replies.every(r=>r.status===200&&r.data.variant===variant));
  assert.equal(report().allocation[variant],1);
  assert.ok(!report().rows.some(r=>r.blockAssignment));
  const signal={...data,variant,action:'price_seen',attempt:1,scenario:'single',edition:'budget'};
  const events='/api/family-menu/events';
  assert.equal((await route(events,{...signal,variant:variant==='week'?'month':'week'})).status,400);
  for(const attempt of [1,2])assert.equal((await route(events,{...signal,attempt})).status,200);
  await route(events,{...signal,receipt:randomUUID()});
  const first=report().rows.filter(r=>r.blockAssignment);
  assert.equal(first.length,1);
  assert.equal(first[0].seen,1);
  assert.equal(first[0].edition,'budget');
  assert.equal(first[0].variant,variant);
  assert.ok(report().rows.some(r=>!r.blockAssignment&&r.variant===variant));
  assert.ok(!JSON.stringify(report()).includes(data.receipt));
  assert.equal(db.prepare('SELECT count(*) n FROM family_price_assignments WHERE receipt=?').get(data.receipt).n,0);
  const failure={visit:randomUUID(),action:'price_assignment_error',attempt:1,dropped:0,duration:null};
  for(const attempt of [1,2])assert.equal((await route(events,{...failure,attempt})).status,200);
  assert.equal(report().allocation.errors,1);
});

test('paywall v1 uses independent balanced blocks and reports one mature payment with the exact consent shown',async()=>{
  const {familyLinkReport}=await import('../src/family-link-stats.js');
  const report=(at=Date.now()+1000)=>familyLinkReport(db,'run',at);
  const api='/api/family-menu/price-assignment',events='/api/family-menu/events';
  const legacy=report().priceTest,seen=legacy.rows.reduce((n,r)=>n+r.seen,0);
  const assignments=[];
  for(let i=0;i<4;i++){
    const data={receipt:randomUUID(),experiment:'paywall-v1',offerRub:200};
    const result=await route(api,data);
    assert.equal(result.status,200);
    assert.deepEqual((await route(api,data)).data,result.data);
    assert.equal((await route(api,{receipt:data.receipt,offerRub:200})).status,400);
    assignments.push({receipt:data.receipt,variant:result.data.variant});
  }
  assert.deepEqual(assignments.map(x=>x.variant).sort(),['calendar','calendar','shopping','shopping']);
  const {receipt,variant}=assignments[0];
  const signal={receipt,variant,offerRub:200,edition:'list',scenario:'single',action:'price_seen',attempt:1};
  assert.equal(report().paywallTest.rows.length,0);
  for(const wrong of ['month',variant==='calendar'?'shopping':'calendar'])
    assert.equal((await route(events,{...signal,variant:wrong})).status,400);
  for(const action of ['price_seen','price_seen','price_intent'])assert.equal((await route(events,{...signal,action})).status,200);
  assert.equal((await route(events,{...signal,receipt:randomUUID(),offerRub:undefined})).status,400);
  const planner=FamilySavings((await route('/api/family-menu/catalog')).data);
  const result=planner.calculate({...planner.engine.fresh(),store:6,shops:[6]}),quote=planner.quote(result);
  const order={state:{...result.weeks[0].plan,shops:[6]},adults:2,kids:1,consent:true,consentVersion:'paywall-v1',
    offerRub:200,checkoutMode:'live',comparison:1,quote,priceReceipt:receipt,
    checkoutKey:randomBytes(32).toString('hex'),basketCost:quote[0][1]};
  const {id}=(await route('/api/family-menu/checkout',order)).data;
  assert.ok(id);
  assert.equal((await route('/api/family-menu/checkout',order)).data.id,id);
  assert.deepEqual({...db.prepare('SELECT amount_kopeks,consent_version,consent_text FROM family_web_orders WHERE id=?').get(id)},
    {amount_kopeks:20000,consent_version:'family-live-20261222-v5',consent_text:'Принимаю условия доступа и оферту'});
  const wall=report().paywallTest;
  assert.equal(wall.allocation.shopping,2);
  assert.equal(wall.allocation.calendar,2);
  assert.deepEqual({...wall.rows[0]},{variant,edition:'list',scenario:'single',blockAssignment:true,seen:1,intent:1,ordered:1,paid:0,claimed:0,mature:0,paid7:0});
  db.prepare('UPDATE family_web_orders SET paid_at=created_at WHERE id=?').run(id);
  assert.equal(report().paywallTest.rows[0].paid,1);
  assert.equal(report().paywallTest.rows[0].mature,0);
  assert.equal(report(Date.now()+8*86400000).paywallTest.rows[0].paid7,1);
  assert.equal(report().priceTest.rows.reduce((n,r)=>n+r.seen,0),seen);
  assert.ok(!JSON.stringify(wall).includes(receipt));
});

test('campaign starts have a separate count, no acceptance and a revocable order link',async()=>{
  const {familyLinkReport}=await import('../src/family-link-stats.js');
  const {familyDirectVersion,familyFunnelVersion}=await import('../src/family-web/direct.mjs');
  const key=randomUUID(),url='/api/family-menu/attribution';
  const base={key,version:familyDirectVersion,entry:'nav',edition:'budget'};
  const post=update=>route(url,{funnel:{...base,...update}});
  const report=()=>familyLinkReport(db,'today',Date.now()+1000);
  const old=report().funnel.budget;
  for(const invalid of [{state:'accepted'},{state:'ready'},{state:'started'},{state:'started',edition:undefined,source:'valid'},
    {state:'started',source:'valid',version:familyFunnelVersion},{state:'started',source:'valid',yclid:'123'}])
    assert.equal((await post(invalid)).status,400);
  for(const update of [{state:'started',source:'valid'},{state:'started',source:'valid'},{state:'ready'},
    {state:'progress',signals:['tagged','hit','result','goal']}])assert.equal((await post(update)).status,200);
  assert.equal((await post({version:familyFunnelVersion,state:'accepted'})).status,400);
  assert.equal(report().funnel.budget.direct,1);
  assert.equal(report().funnel.budget.grants,old.grants);
  assert.equal(report().funnel.budget.ready,old.ready+1);
  assert.ok(report().funnel.directSince);
  const E=FamilyMenuEngine.withPrices((await route('/api/family-menu/catalog')).data),state=E.generate(E.fresh());
  const order={state,adults:2,kids:1,consent:true,offerRub:200,checkoutMode:'live',edition:'budget',
    basketCost:E.basket(state).cost,measurement:{key,client:'10023456789012345678'},checkoutKey:randomBytes(32).toString('hex')};
  const created=await route('/api/family-menu/checkout',order);
  assert.ok(created.data.id);
  assert.equal(report().funnel.budget.clients,old.clients+1);
  assert.equal((await route(url,{orderOptOut:key})).status,200);
  assert.equal((await post({state:'started',source:'valid'})).status,400);
  assert.equal((await post({state:'ready'})).status,400);
  assert.equal(report().funnel.budget.clients,old.clients);
  assert.equal(report().funnel.budget.direct,0);
});
