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
  TELEGRAM_BOT_TOKEN:'isolated-fake-id',ROBOKASSA_MERCHANT_LOGIN:'fake-for-test',
  ROBOKASSA_PASSWORD1:'test-only-p1',ROBOKASSA_PASSWORD2:'test-only-p2',
  ROBOKASSA_HASH_ALGORITHM:'md5',ROBOKASSA_TEST:'false',PAYMENT_TAX:'none',YANDEX_METRIKA_COUNTER_ID:'114158743'
});
const {familySiteRoute}=await import('../src/family-site.js');
const {db}=await import('../src/db.js');
const {moscowDate}=await import('../src/family-price-parser.js');
test.after(()=>{db.close();rmSync(directory,{recursive:true,force:true});});
const feed=structuredClone(snapshot);
feed.asOf=new Date().toISOString();
for(const store of feed.stores)for(const item of Object.values(store.items))item.age=moscowDate();
writeFileSync(path.join(directory,'family-menu-prices.json'),JSON.stringify(feed));
writeFileSync(path.join(directory,'family-sales.ready'),'isolated');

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
  const [markup,script]=page.text.split('<script>');
  assert.ok(markup.includes('349 ₽ за 30 дней'));
  assert.ok(!/тестов|без списания|\{\{/i.test(markup));
  const inline=script.split('</script>')[0];
  assert.doesNotThrow(()=>new Script(inline));
  assert.ok(inline.includes('familyPageMode="live"'));
  const hash=createHash('sha256').update(inline.replaceAll('\r\n','\n')).digest('base64');
  assert.ok(page.headers['content-security-policy'].includes("script-src 'sha256-"+hash+"'"));
  assert.equal(page.headers['referrer-policy'],'no-referrer');
  assert.match(terms.text,/href="\/offer.html"/);
  assert.match(terms.text,/href="\/privacy.html"/);
  assert.match(terms.text,/mailto:damasker83@gmail.com/);
  assert.doesNotMatch(terms.text,/тестов|без списания/i);
});
test('live site requires a same-origin checkout, explicit live mode and consent before issuing the local form',async()=>{
  const endpoint='/api/family-menu/checkout',catalog=(await route('/api/family-menu/catalog')).data;
  const engine=FamilyMenuEngine.withPrices(catalog),state=engine.generate(engine.fresh());
  const order={state,adults:2,kids:1,consent:true,checkoutKey:randomBytes(32).toString('hex'),basketCost:engine.basket(state).cost};
  assert.equal((await route(endpoint,order)).status,400);
  order.checkoutMode='live';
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
  assert.equal(response.data.priceRub,349);
  assert.equal(response.data.status,'pending');
  assert.equal(response.data.paymentUrl,origin+'/payment/start/'+response.data.id);
  assert.equal((await route(endpoint,order)).data.id,response.data.id);
});

test('only the isolated counter can load Yandex and neither document forwards the request URL',async()=>{
  const page=await route('/family-menu/?return=hidden-order-id');
  const frame=await route('/family-menu/metrics-frame');
  assert.equal(frame.status,200);
  assert.match(page.headers['content-security-policy'],/frame-src 'self'/);
  assert.doesNotMatch(page.headers['content-security-policy'],/yandex/);
  assert.doesNotMatch(page.text,/mc\.yandex|hidden-order-id/);
  assert.match(frame.headers['content-security-policy'],/frame-ancestors 'self'; sandbox allow-scripts;/);
  assert.doesNotMatch(frame.headers['content-security-policy'],/allow-same-origin|unsafe-inline|unsafe-eval/);
  assert.equal(frame.headers['referrer-policy'],'no-referrer');
  const script=frame.text.split('<script>')[1].split('</script>')[0];
  assert.ok(frame.headers['content-security-policy'].includes(createHash('sha256').update(script.replaceAll('\r\n','\n')).digest('base64')));
  assert.doesNotThrow(()=>new Script(script));
  assert.equal((await route('/family-menu/metrics-frame?return=x')).status,404);
  assert.equal((await route('/family-menu/metrics-frame',null,{host:'localhost'})).status,404);
});

test('a consented click is linked exactly once, stays separate from the menu, and is erased on withdrawal',async()=>{
  const visit=randomUUID(),url='/api/family-menu/attribution',pay='/api/family-menu/checkout';
  const click={campaign:'ya-family-menu-202612',utm_source:'ya',utm_medium:'cpc',utm_campaign:'family_menu_search_202612',
    yclid:'111000111000111000111',campaign_id:'123456789',ad_id:'1844674407370955161'};
  const accept={visit,version:'family-ads-20261218-v1',allow:true,click};
  const catalog=(await route('/api/family-menu/catalog')).data,E=FamilyMenuEngine.withPrices(catalog);
  const state=E.generate(E.fresh()),order={state,adults:2,kids:1,consent:true,checkoutMode:'live',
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
  assert.equal(row.terms,'family-live-20261218-v2');
  assert.doesNotMatch(row.payload_json+JSON.stringify(response),/yclid|adVisit|campaign_id|1844674407370955161/);
  const revoke={visit,version:accept.version,allow:false};
  assert.equal((await route(url,revoke)).status,200);
  assert.equal((await route(url,revoke)).status,200);
  assert.equal((await route(url,accept)).status,400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_order_attribution').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_web_attribution').get().n,0);
  assert.equal((await route('/api/family-menu/status',{id:response.data.id,checkoutKey:attributed.checkoutKey})).status,200);
});

const source=readFileSync(new URL('../src/family-web/checkout.js',import.meta.url),'utf8');
const runBrowser=async({platform='telegram',status='paid',mode='live',base=origin,link,missing=false}={})=>{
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
      return {ok:true,json:async()=>({mode,id,priceRub:349,platform,status,botUrl})};
    },setTimeout:fn=>fn()
  };
  runInNewContext(source,ctx);
  await new Promise(resolve=>setImmediate(resolve));
  return {requests,links,actions,nodes,botUrl};
};
test('only authenticated live order status can open the selected production bot or restore access',async()=>{
  for(const platform of ['telegram','max']){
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
  for(const options of [{mode:'test'},{missing:true},{base:'https://other.invalid'},
    {link:'https://t.me/recipeboi_test_bot?start=fm_'+'x'.repeat(43)},
    {link:'https://t.me/Recipeboibot?start=fm_'+'x'.repeat(43)},
    {link:'https://max.ru/id500912857935_bot?start=fl_'+'x'.repeat(43)}]){
    const browser=await runBrowser(options);
    assert.deepEqual(browser.links,[]);
    if(options.missing||options.base)assert.equal(browser.requests.length,0);
  }
});
