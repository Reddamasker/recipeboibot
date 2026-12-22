import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import prices from '../src/family-web/moscow-20261218.json' with {type:'json'};
import { tmpdir } from 'node:os';
import path from 'node:path';

const directory = mkdtempSync(path.join(tmpdir(), 'family-checkout-'));
const origin = 'https://recipeboibot-test.89-223-123-75.sslip.io';
Object.assign(process.env, {
  DATABASE_PATH:path.join(directory,'test.sqlite'), BOT_PLATFORM:'telegram', TEST_CONTOUR:'true',
  TELEGRAM_POLLING:'false', TEST_BOT_USERNAME:'recipeboi_test_bot', APP_URL:origin, TELEGRAM_BOT_TOKEN:'local-test-only',
  ROBOKASSA_MERCHANT_LOGIN:'unit-test-store', ROBOKASSA_PASSWORD1:'password-one', ROBOKASSA_PASSWORD2:'password-two',
  ROBOKASSA_HASH_ALGORITHM:'md5', ROBOKASSA_TEST:'true', ROBOKASSA_RECURRING_ENABLED:'true',
  PAYMENT_TAX:'none', FAMILY_CHECKOUT_PREVIEW:'0'
});
const { db, upsertTelegramUser } = await import('../src/db.js');
const { paymentRedirectDocument, processRobokassaResult, processRobokassaResultJws } = await import('../src/billing.js');
const { familyCheckoutMode, createFamilyCheckout, getFamilyAccess, claimFamilyCheckout,
  familyCheckoutStatus, confirmFamilyPreview, FAMILY_INVOICE_FLOOR } = await import('../src/family-checkout.js');
const { MAX_INVOICE_FLOOR } = await import('../src/payment-routing.js');
await import('../public/family-menu-data.js');
await import('../public/family-menu-engine.js');

test.after(() => { db.close(); rmSync(directory,{recursive:true,force:true}); });

const at = new Date('2026-12-18T12:00:00.000Z');
const later = ms => new Date(at.getTime() + ms);
const key = () => randomBytes(32).toString('hex');
const digest = value => createHash('md5').update(value).digest('hex');
const payload = {state:FamilyMenuEngine.fresh(), adults:2, kids:1};
const getOrder = id => db.prepare('SELECT * FROM family_web_orders WHERE id=?').get(id);
const input = () => ({payload,consent:true,checkoutKey:key()});
function callback(InvId, OutSum='200.00', contour='test') {
  return { InvId, OutSum, ...(contour ? { Shp_contour:contour } : {}),
    SignatureValue: digest([OutSum,InvId,'password-two',...(contour?['Shp_contour='+contour]:[])].join(':')) };
}

test('shopping screen keeps the test invoice and the consent shown, including after a retry',()=>{
  const data={...input(),paywallConsent:true,offerRub:200};
  const order=createFamilyCheckout(data,at);
  assert.equal(order.mode,'test');
  assert.equal(order.priceRub,200);
  assert.equal(getOrder(order.id).consent_version,'family-test-20261222-v4');
  assert.equal(getOrder(order.id).consent_text,'Принимаю условия доступа и оферту');
  assert.equal(createFamilyCheckout(data,at).id,order.id);
  assert.equal(getOrder(order.id).paid_at,null);
});

test('public quiz → signed payment → private bot start → the selected menu without repeating setup',async t=>{
  const {createServer}=await import('../src/server.js');
  const {handleMessage}=await import('../src/telegram.js');
  const {moscowDate}=await import('../src/family-price-parser.js');
  const feed=structuredClone(prices);
  feed.asOf=new Date().toISOString();
  for(const store of feed.stores)for(const item of Object.values(store.items))item.age=moscowDate();
  writeFileSync(path.join(directory,'family-menu-prices.json'),JSON.stringify(feed));
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const post=async(path,data,source=origin)=>fetch(base+'/api/family-menu/'+path,{method:'POST',
    headers:{origin:source,'content-type':'application/json'},body:JSON.stringify(data)});
  const page=await fetch(base+'/family-menu/');
  assert.equal(page.status,200);
  assert.match(page.headers.get('content-security-policy'),/script-src 'sha256-/);
  assert.match(page.headers.get('content-security-policy'),/frame-src https:\/\/auth\.robokassa\.ru/);
  assert.match(page.headers.get('content-security-policy'),/form-action 'self' https:\/\/auth\.robokassa\.ru/);
  const {familyWidgetScript}=await import('../src/family-widget.js');
  await assert.rejects(familyWidgetScript(async()=>new Response('unreviewed sdk')),/Widget changed/);
  assert.match(await page.text(),/data-start-quiz/);
  const engine=FamilyMenuEngine.withPrices(await (await fetch(base+'/api/family-menu/catalog')).json());
  const state=engine.generate({...engine.fresh(),store:12,shops:[12],limit:8500,home:{m:300},counts:Array.from({length:7},()=>[2,1,2])});
  const data={state,adults:2,kids:0,consent:true,offerRub:200,basketCost:engine.basket(state).cost,checkoutKey:key()};
  assert.equal((await post('checkout',data,'https://other.invalid')).status,403);
  for(const diff of [{basketCost:0},{consent:false},{state:{...state,plan:[]}},{state:{...state,counts:[]}},
    {state:{...state,home:{secret:1}}},{state:{...state,store:0,shops:[0]}}]){
    assert.equal((await post('checkout',{...data,...diff})).status,400);
  }
  const order=await (await post('checkout',data)).json();
  assert.equal(order.priceRub,200);
  const params={id:order.id,checkoutKey:data.checkoutKey};
  const fields=await (await post('widget',params)).json();
  assert.equal(fields.IsTest,'1');
  assert.equal(fields.Shp_contour,'test');
  assert.equal(fields.OutSum,'200.00');
  assert.equal(fields.Recurring,undefined);
  assert.equal(fields.ResultUrl2,origin+'/api/payments/robokassa/result');
  assert.equal(fields.SuccessUrl2,origin+'/family-menu/?return='+order.id);
  assert.ok(paymentRedirectDocument(order.id).includes(fields.SignatureValue));
  assert.doesNotMatch(JSON.stringify(fields),/password-one|password-two|checkoutKey|payload|claimToken/);
  assert.equal((await post('widget',{...params,checkoutKey:key()})).status,404);
  assert.equal((await post('widget',{...params,OutSum:'1'})).status,400);
  assert.equal((await post('widget',params,'https://other.invalid')).status,403);
  const {familyWebReport}=await import('../src/family-web-analytics.js');
  const widget=()=>familyWebReport().widget;
  const ev={...params,run:randomUUID(),action:'launch',value:'',elapsed:null,attempt:1,dropped:0};
  const send=async patch=>(await post('widget-event',{...ev,...patch})).status;
  for(const patch of [{action:'paid'},{action:'answer',value:'private text'},{action:'__proto__'},
    {card:'no'},{action:'window',elapsed:-1},{attempt:4},{run:'private'},{action:'answer',value:'price',elapsed:1}])
    assert.equal(await send(patch),400);
  assert.equal(await send({checkoutKey:key()}),404);
  for(const patch of [{},{attempt:2},{action:'window',elapsed:0},{action:'close',value:'not_started',elapsed:4823},
    {action:'survey'},{action:'answer',value:'price'},{action:'answer',value:'price',attempt:2}])assert.equal(await send(patch),200);
  assert.equal(await send({action:'answer',value:'method'}),400);
  assert.equal(widget().total,1);
  assert.equal(widget().answers,1);
  assert.equal(widget().median,4823);
  assert.equal(widget().rows[0].events.answer,'price');
  assert.ok(!JSON.stringify(widget()).includes(order.id)&&!JSON.stringify(widget()).includes(ev.run));
  const second=randomUUID();
  assert.equal(await send({run:second,action:'success',elapsed:340}),200);
  assert.equal(widget().total,2);
  assert.equal(widget().success,1);
  assert.equal(widget().rows[0].paid,false);
  await fetch(base+'/family-menu/?return='+order.id+'&paid=1');
  assert.equal((await (await post('status',params)).json()).status,'pending');
  assert.equal((await post('status',{...params,checkoutKey:key()})).status,404);
  const user={id:981123,first_name:'Fixture'};
  const userId=upsertTelegramUser(user).id;
  assert.equal(getFamilyAccess(userId),null);
  processRobokassaResult(callback(getOrder(order.id).inv_id));
  assert.equal((await post('widget',params)).status,410);
  assert.equal(widget().rows[0].paid,true);
  const {botUrl}=await (await post('status',params)).json();
  const payload=new URL(botUrl).searchParams.get('start');
  assert.match(payload,/^fm_[A-Za-z0-9_-]{43}$/);
  const message={from:user,chat:{type:'private',id:user.id},text:'/start '+payload};
  const original=globalThis.fetch, sent=[];
  globalThis.fetch=async (url,options)=>{
    assert.ok(String(url).endsWith('/sendMessage'));
    sent.push(JSON.parse(options.body));
    return Response.json({ok:true,result:{message_id:1}});
  };
  try{
    await handleMessage({...message,chat:{type:'private',id:981124}});
    assert.equal(getFamilyAccess(userId),null);
    await handleMessage(message);
    assert.equal(sent.length,1);
    assert.equal(JSON.stringify(sent).includes(payload),false);
    assert.match(sent[0].reply_markup.inline_keyboard[0][0].web_app.url,/view=family-menu&entry=family/);
    assert.deepEqual(getFamilyAccess(userId).payload.state,state);
  }finally{globalThis.fetch=original;}
  assert.equal((await (await post('status',params)).json()).status,'claimed');
});

test('anonymous checkout reuses the order key without phantom users or personal subscription writes',()=>{
  assert.equal(familyCheckoutMode(),'test');
  const data = input();
  const before = db.prepare('SELECT count(*) n FROM users').get().n;
  assert.throws(()=>createFamilyCheckout({...data,consent:false},at),{status:400});
  assert.throws(()=>createFamilyCheckout({...data,checkoutKey:'bad key'},at),{status:400});
  assert.throws(()=>createFamilyCheckout({...data,payload:{...payload,kids:6}},at),{status:400});
  const order = createFamilyCheckout({...data,priceRub:1,autoRenew:true},at);
  const row = getOrder(order.id);
  assert.equal(row.amount_kopeks,20000);
  assert.equal(order.priceRub,200);
  assert.equal(order.status,'pending');
  assert.equal(order.paymentUrl,origin+'/payment/start/'+order.id);
  assert.equal(row.user_id,null);
  assert.ok(row.inv_id>=FAMILY_INVOICE_FLOOR && row.inv_id<MAX_INVOICE_FLOOR);
  assert.match(row.consent_text,/без списания и автопродления/);
  assert.equal(JSON.stringify(row).includes(data.checkoutKey),false);
  assert.equal(db.prepare('SELECT count(*) n FROM users').get().n,before);
  assert.deepEqual(createFamilyCheckout(data,later(500)),order);
  assert.throws(()=>createFamilyCheckout({...data,payload:{...payload,kids:2}},at),{status:409});
  assert.throws(()=>familyCheckoutStatus(order.id,key(),at),{status:404});
  assert.throws(()=>confirmFamilyPreview(order.id,data.checkoutKey,at),{status:404});
  assert.equal(familyCheckoutStatus(order.id,data.checkoutKey,later(86400000)).status,'expired');
  assert.throws(()=>paymentRedirectDocument(order.id,later(86400000)),{status:410});
});

test('one-off test form binds the test callback and the two website return URLs to its signature',()=>{
  const data = input(), order = createFamilyCheckout(data,at);
  const page = paymentRedirectDocument(order.id,at);
  assert.match(page,/https:\/\/auth.robokassa.ru\/Merchant\/Index.aspx/);
  assert.doesNotMatch(page,/Recurring|password-one|password-two|t\.me|claimToken/);
  assert.equal(page.includes(data.checkoutKey),false);
  const fields = Object.fromEntries([...page.matchAll(/name="([^"]+)" value="([^"]*)"/g)]
    .map(([,name,value])=>[name,value.replaceAll('&amp;','&')]));
  assert.equal(fields.OutSum,'200.00');
  assert.equal(fields.IsTest,'1');
  assert.equal(fields.Shp_contour,'test');
  assert.equal(fields.ResultUrl2,origin+'/api/payments/robokassa/result');
  assert.equal(fields.SuccessUrl2,origin+'/family-menu/?return='+order.id);
  assert.equal(fields.FailUrl2,fields.SuccessUrl2+'&failed=1');
  const receipt = JSON.parse(decodeURIComponent(fields.Receipt)).items[0];
  assert.equal(receipt.sum,200);
  assert.match(receipt.name,/Семейное меню.*30 дней/);
  assert.equal(fields.SignatureValue,digest([fields.MerchantLogin,fields.OutSum,fields.InvId,fields.Receipt,
    fields.ResultUrl2,fields.SuccessUrl2,'GET',fields.FailUrl2,'GET','password-one','Shp_contour=test'].join(':')));
});

test('only signed exact payment unlocks the private browser link, and one Telegram owner can redeem it',()=>{
  const data = input(), order = createFamilyCheckout(data,at);
  const id = getOrder(order.id).inv_id;
  const status = (time=at)=>familyCheckoutStatus(order.id,data.checkoutKey,time);
  assert.equal(status().botUrl,undefined);
  assert.equal(status().status,'pending');
  for(const params of [callback(id,'1.00'),callback(id,'200.00','max'),callback(id,'200.00',''),
      {...callback(id),SignatureValue:'forged'},callback(id,'200.0001')]) {
    assert.throws(()=>processRobokassaResult(params,at),{status:400});
  }
  assert.equal(status().status,'pending');
  assert.equal(processRobokassaResult(callback(id),at),'OK'+id);
  assert.equal(processRobokassaResult(callback(id),later(1000)),'OK'+id);
  assert.equal(getOrder(order.id).paid_at,at.toISOString());
  assert.equal(createFamilyCheckout(data,at).paymentUrl,null);
  assert.throws(()=>paymentRedirectDocument(order.id,at),{status:410});
  const paid = status();
  assert.equal(paid.status,'paid');
  assert.ok(!('payload' in paid));
  assert.match(paid.botUrl,/^https:\/\/t\.me\/recipeboi_test_bot\?start=fm_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(status(later(1000)),paid);
  assert.throws(()=>familyCheckoutStatus(order.id,key(),at),{status:404});
  const alice = upsertTelegramUser({id:801000101,first_name:'А'}).id;
  const bob = upsertTelegramUser({id:801000102,first_name:'Б'}).id;
  assert.equal(getFamilyAccess(alice,at),null);
  const old = paid.botUrl.split('fm_')[1], refreshedAt = later(15*60*1000);
  assert.throws(()=>claimFamilyCheckout(alice,old,refreshedAt),{status:410});
  const token = status(refreshedAt).botUrl.split('fm_')[1];
  assert.notEqual(token,old);
  assert.throws(()=>claimFamilyCheckout(alice,old,refreshedAt),{status:410});
  const result = claimFamilyCheckout(alice,token,refreshedAt);
  assert.deepEqual(result.payload,payload);
  assert.equal(result.expiresAt,later(30*86400000).toISOString());
  assert.deepEqual(claimFamilyCheckout(alice,token,refreshedAt),result);
  assert.throws(()=>claimFamilyCheckout(bob,token,refreshedAt),{status:409});
  assert.deepEqual(getFamilyAccess(alice,refreshedAt),result);
  assert.equal(getFamilyAccess(bob,refreshedAt),null);
  assert.equal(status(refreshedAt).status,'claimed');
  assert.equal(status(refreshedAt).botUrl,'https://t.me/recipeboi_test_bot');
  assert.equal(getFamilyAccess(alice,later(30*86400000)),null);
  for (const table of ['payment_orders','user_subscriptions','payment_recurring']) {
    assert.equal(db.prepare('SELECT count(*) n FROM '+table+' WHERE user_id=?').get(alice).n,0);
  }
});

test('ResultUrl2 verifies JWS certificate, store, amount and state before family activation',()=>{
  const keys = generateKeyPairSync('rsa',{modulusLength:2048});
  const data = input(), order = createFamilyCheckout(data,at), invId = getOrder(order.id).inv_id;
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
  function event(change={}) {
    const body = encode({alg:'RS256'})+'.'+encode({header:{type:'PaymentStateNotification',version:'1.0.0'},
      data:{shop:'unit-test-store',invId,incSum:'200.00',state:'OK',...change}});
    return body+'.'+sign('RSA-SHA256',Buffer.from(body),keys.privateKey).toString('base64url');
  }
  assert.throws(()=>processRobokassaResultJws(event(),at),{status:400});
  for (const bad of [{state:'FAILED'},{shop:'other'},{incSum:'0'}]) {
    assert.throws(()=>processRobokassaResultJws(event(bad),at,keys.publicKey),{status:400});
  }
  assert.equal(familyCheckoutStatus(order.id,data.checkoutKey,at).status,'pending');
  assert.equal(processRobokassaResultJws(event(),at,keys.publicKey),'OK'+invId);
  assert.equal(familyCheckoutStatus(order.id,data.checkoutKey,at).status,'paid');
  assert.equal(processRobokassaResult(callback(invId),later(1000)),'OK'+invId);
  assert.equal(getOrder(order.id).paid_at,at.toISOString());
});

test('existing HTTP payment routes serve the family form and accept only signed callbacks',async t=>{
  const {createServer}=await import('../src/server.js');
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const data=input(), order=createFamilyCheckout(data);
  const invoice=getOrder(order.id).inv_id;
  const form=await fetch(base+new URL(order.paymentUrl).pathname);
  assert.equal(form.status,200);
  assert.equal(form.headers.get('cache-control'),'no-store');
  assert.equal(form.headers.get('referrer-policy'),'no-referrer');
  assert.match(await form.text(),/name="IsTest" value="1"/);
  const post=body=>fetch(base+'/api/payments/robokassa/result',{method:'POST',body:new URLSearchParams(body)});
  assert.equal((await post({...callback(invoice),SignatureValue:'wrong'})).status,400);
  assert.equal(familyCheckoutStatus(order.id,data.checkoutKey).status,'pending');
  const accepted=await post(callback(invoice));
  assert.equal(accepted.status,200);
  assert.equal(await accepted.text(),'OK'+invoice);
  assert.equal(familyCheckoutStatus(order.id,data.checkoutKey).status,'paid');
});

test('preview simulation is confined to local fixtures, never a provider or live configuration',()=>{
  const moduleUrl = new URL('../src/family-checkout.js',import.meta.url).href;
  const script = `import assert from 'node:assert/strict';
    import {familyCheckoutMode,createFamilyCheckout,confirmFamilyPreview} from '${moduleUrl}';
    const args=${JSON.stringify(input())};
    if(process.env.EXPECT_PREVIEW==='1'){
      assert.equal(familyCheckoutMode(),'preview');
      const order=createFamilyCheckout(args);
      assert.equal(order.paymentUrl,null);
      const status=confirmFamilyPreview(order.id,args.checkoutKey);
      assert.equal(status.mode,'preview');
      assert.equal(status.status,'paid');
      assert.equal(status.botUrl,undefined);
      assert.equal(status.claimToken.length,43);
    }else{
      assert.equal(familyCheckoutMode(),null);
      assert.throws(()=>createFamilyCheckout(args),{status:503});
      assert.throws(()=>confirmFamilyPreview('wrong',args.checkoutKey),{status:404});
    }`;
  const local = {NODE_ENV:'development',TEST_CONTOUR:'true',TELEGRAM_POLLING:'false',TELEGRAM_BOT_TOKEN:'local-preview-only',
    BOT_PLATFORM:'telegram',FAMILY_CHECKOUT_PREVIEW:'1',APP_URL:'http://127.0.0.1:3220'};
  for (const [i,change] of [{EXPECT_PREVIEW:'1'},{TEST_CONTOUR:'false'},{BOT_PLATFORM:'max'},{TELEGRAM_POLLING:'true'},
    {NODE_ENV:'production'},{ROBOKASSA_MERCHANT_LOGIN:'not-local'},{APP_URL:origin},{APP_URL:'http://localhost.example:3220'},
    {FAMILY_CHECKOUT_PREVIEW:'0',APP_URL:origin,ROBOKASSA_TEST:'false',TEST_BOT_USERNAME:'recipeboi_test_bot',
      ROBOKASSA_MERCHANT_LOGIN:'test',ROBOKASSA_PASSWORD1:'test1',ROBOKASSA_PASSWORD2:'test2',PAYMENT_TAX:'none'}].entries()) {
    const check = spawnSync(process.execPath,['--input-type=module','-e',script],{
      cwd:directory,encoding:'utf8',timeout:12000,windowsHide:true,
      env:{...local,...change,DATABASE_PATH:path.join(directory,'preview-'+i+'.sqlite')}});
    assert.equal(check.status,0,check.stderr);
  }
});
