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
  ROBOKASSA_HASH_ALGORITHM:'md5',ROBOKASSA_TEST:'false',PAYMENT_TAX:'none'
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
