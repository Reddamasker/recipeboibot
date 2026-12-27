// Real checkout database and signed synthetic callbacks. All HTTP is injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
const directory=mkdtempSync(path.join(tmpdir(),'family-mail-'));
const key=()=>randomBytes(32).toString('hex');
Object.assign(process.env,{
  NODE_ENV:'production',TRUST_PROXY:'true',FAMILY_LIVE_ENABLED:'1',FAMILY_CHECKOUT_PREVIEW:'0',
  DATABASE_PATH:path.join(directory,'site.sqlite'),BOT_PLATFORM:'telegram',TEST_CONTOUR:'false',
  TELEGRAM_POLLING:'false',TEST_BOT_USERNAME:'',APP_URL:'https://recipeboibot.89-223-123-75.sslip.io',
  TELEGRAM_BOT_TOKEN:'isolated-fake-id',ROBOKASSA_MERCHANT_LOGIN:'fake-for-test',
  ROBOKASSA_PASSWORD1:'test-only-p1',ROBOKASSA_PASSWORD2:'test-only-p2',
  ROBOKASSA_HASH_ALGORITHM:'md5',ROBOKASSA_TEST:'false',PAYMENT_TAX:'none',
  FAMILY_LIVE_MAX_BRIDGE_KEY:key(),FAMILY_MAX_BRIDGE_KEY:'',
  FAMILY_RESEND_KEY:'re_'+key(),FAMILY_RESEND_WEBHOOK:'whsec_'+randomBytes(32).toString('base64'),FAMILY_MAIL_SECRET:key()
});
const {db,upsertTelegramUser}=await import('../src/db.js');
const {processRobokassaResult}=await import('../src/billing.js');
const {createFamilyCheckout,confirmSignedFamilyPayment,redeemFamilyMail,familyCheckoutStatus,claimFamilyCheckout,claimMaxFamilyOrder}=await import('../src/family-checkout.js');
const {mailTick,mailReady,markMailEvent,mailJobForCode}=await import('../src/family-mail.js');
const {mailSettings,payerAddress,verifiedMailOrigin,deliveryEvent,sendWithResend,currentSettlement}=await import('../src/family-mail-provider.js');
const {mailHealth,setupFulfillment,reconcileFulfillment,fulfillmentKey,addFulfillmentReport}=await import('../src/family-fulfillment.js');
const {serviceIssues}=await import('../src/service-watch.js');
const t=Date.now()-190000,due=t+180000,at=new Date(t),email='recipient+isolated@example.invalid';
setupFulfillment(db,true,t-1000);
const success=async()=>'success';
const owner=upsertTelegramUser({id:801000101,first_name:'А'}).id;
const query=id=>db.prepare('SELECT * FROM family_access_mail WHERE order_id=?').get(id);
const read=id=>db.prepare('SELECT * FROM family_web_orders WHERE id=?').get(id);
const make=(opts={})=>{
  const checkoutKey=key();
  const {id}=createFamilyCheckout({payload:{state:{plan:Array(7).fill([])},adults:2,kids:1},
    consent:true,checkoutKey,mailFallback:true,offerRub:200,...opts},at);
  return {id,checkoutKey,inv:read(id).inv_id};
};
const sign=InvId=>({InvId,EMail:email,OutSum:'200.00',Shp_contour:'production',
  SignatureValue:createHash('md5').update('200.00:'+InvId+':test-only-p2:Shp_contour=production').digest('hex')});
function pay({inv},fields={},trusted=true,ms=t){
  assert.equal(processRobokassaResult({...sign(inv),...fields},new Date(ms),trusted),'OK'+inv);
}
const tick=(now,send,check=success)=>mailTick(db,{clock:()=>now,send,check});
const codeFrom=body=>body.text.split('#')[1].split('\n')[0];
const accepted=async()=>({id:randomUUID()});
test.afterEach(()=>db.exec('DELETE FROM family_web_orders; DELETE FROM family_delivery_orders; DELETE FROM family_mail_health'));
test.after(()=>{db.close();rmSync(directory,{recursive:true,force:true});});

test('trust only the configured final proxy and valid single-address mailboxes',()=>{
  const origin=(direct,chain,trust=true)=>verifiedMailOrigin({method:'POST',headers:{'x-real-ip':direct,'x-forwarded-for':chain}},trust);
  assert.ok(origin('185.59.216.65'));
  assert.ok(origin('195.58.34.184','185.59.217.65, 195.58.34.184'));
  assert.ok(!origin('195.58.34.184','185.59.217.65, 127.0.0.1, 195.58.34.184'));
  assert.ok(!origin('127.0.0.1','185.59.216.65'));
  assert.ok(!origin('185.59.216.65','',false));
  for(const s of ['a,b@example.org','x\r\nTo:other@x.ru','a@b','a@b.ru;x@t.ru',null,[],'.me@ex.org'])assert.equal(payerAddress(s),null);
  assert.equal(payerAddress('Hi+1@Example.ORG'),'Hi+1@example.org');
  assert.equal(mailSettings({}),null);
});

test('closed tab, JWS first, duplicate notifications, concurrent ticks and Telegram recovery',async()=>{
  const order=make(),{id,inv}=order;
  assert.throws(()=>processRobokassaResult({...sign(inv),SignatureValue:'wrong'},at,true));
  assert.equal(query(id).paid_ms,null);
  confirmSignedFamilyPayment({invId:inv,amount:20000,signatureHash:key(),jws:true},at);
  assert.equal(query(id).destination,null);
  pay(order,{},true,t+12000);
  pay(order,{Email:'other@example.invalid',EMail:undefined},true,t+15000);
  pay(order,{EMail:'other@example.invalid'},true,t+17000);
  assert.equal(query(id).next_at,due);
  assert.ok(query(id).destination&&!JSON.stringify(query(id)).includes(email));
  const sent=[];
  const send=async(_,job,body)=>{sent.push(body);return accepted();};
  await tick(due-1,send);
  assert.equal(sent.length,0);
  assert.ok(mailReady(db,due));
  await Promise.all([tick(due,send),tick(due,send)]);
  await tick(due+1000,send);
  assert.equal(sent.length,1);
  assert.equal(sent[0].to[0],email);
  assert.match(sent[0].text,/Telegram/);
  const code=codeFrom(sent[0]);
  assert.ok(!JSON.stringify(query(id)).includes(code));
  assert.equal(query(id).destination,null);
  assert.equal(read(id).issued_at,null);
  const replacement=key();
  await assert.rejects(redeemFamilyMail(code,replacement,async()=>'unknown'),{status:503});
  await assert.rejects(redeemFamilyMail(code,replacement,async()=>'returned'),{status:404});
  assert.equal(query(id).redeemed_at,null);
  assert.deepEqual(await redeemFamilyMail(code,replacement,success),{id});
  assert.deepEqual(await redeemFamilyMail(code,replacement,success),{id});
  await assert.rejects(redeemFamilyMail(code,key(),success),{status:404});
  assert.throws(()=>familyCheckoutStatus(id,order.checkoutKey));
  const token=familyCheckoutStatus(id,replacement).botUrl.split('fl_')[1];
  assert.equal(claimFamilyCheckout(owner,token).id,id);
  await assert.rejects(redeemFamilyMail(code,replacement,success),{status:404});
  assert.equal(read(id).expires_at,new Date(t+30*86400000).toISOString());
});

test('MAX retains platform, suppresses after activation and rechecks during network waits',async()=>{
  const first=make({platform:'max'}),second=make();
  pay(first);pay(second);
  const old=familyCheckoutStatus(second.id,second.checkoutKey,at);
  let body;
  await tick(due,async(_,job,b)=>{body=b;return accepted();},async inv=>{
    if(inv===second.inv)claimFamilyCheckout(owner,old.botUrl.split('fl_')[1],new Date(due));
    return 'success';
  });
  assert.equal(query(second.id).state,'cancelled');
  assert.equal(query(second.id).destination,null);
  assert.match(body.text,/MAX/);
  const next=key();
  await redeemFamilyMail(codeFrom(body),next,success);
  const info=familyCheckoutStatus(first.id,next);
  assert.equal(info.platform,'max');
  const digest=createHash('sha256').update(info.botUrl.split('fl_')[1]).digest('hex');
  assert.equal(claimMaxFamilyOrder(key(),digest,false,new Date()).id,first.id);
});

test('no historical, in-bot, unpaid, returned, review, expired or previously activated purchases',async()=>{
  const historical=make({mailFallback:false}),bot=make({botOwner:{id:owner}}),unpaid=make(),returned=make(),review=make(),expired=make(),active=make();
  for(const order of [historical,bot,returned,review,expired,active])pay(order);
  assert.equal(query(historical.id),undefined);assert.equal(query(bot.id),undefined);
  db.prepare('INSERT INTO family_recovery(order_id,requires_review) VALUES(?,1)').run(review.id);
  db.prepare('UPDATE family_web_orders SET expires_at=? WHERE id=?').run(at.toISOString(),expired.id);
  const token=familyCheckoutStatus(active.id,active.checkoutKey,at).botUrl.split('fl_')[1];
  claimFamilyCheckout(owner,token,at);
  let sent=0;
  await tick(due,async()=>{sent++;return accepted();},async inv=>inv===returned.inv?'returned':'success');
  assert.equal(sent,0);
  for(const o of [returned,review,expired,active])assert.equal(query(o.id).state,'cancelled');
  assert.equal(query(unpaid.id).next_at,null);
});

test('missing or untrusted address never triggers send, old worker and exhausted retry are visible',async()=>{
  const order=make();pay(order,{},false);
  assert.equal(query(order.id).destination,null);
  let sent=0;
  for(const ms of [0,30000,150000,450000])await tick(due+ms,async()=>{sent++;return accepted();});
  assert.equal(sent,0);assert.equal(query(order.id).state,'failed');
  const now=due+450000;
  const mail=mailHealth(db,now,true);
  assert.deepEqual(mail.keys,[fulfillmentKey(order.id)]);
  assert.equal(mailHealth(db,now+91000).stale,true);
  assert.equal(mailReady(db,now+91000),false);
  assert.equal(mailHealth(db,now).keys,undefined);
  const issues=serviceIssues({orders:{enabled:true,stale:false,lastSuccessAt:new Date(now).toISOString(),unavailable:false,
    urgent:0,open:1,due:0,mail}},now,true);
  assert.ok(issues.some(s=>s.includes('письма')&&s.endsWith(fulfillmentKey(order.id))));
  await mailTick(db,{settings:null,clock:()=>now+1000,check:success,send:accepted});
  assert.ok(mailHealth(db,now+1000).stale);
  await tick(now+2000,accepted);
  assert.equal(mailHealth(db,now+2000).stale,false);
});

test('retry uses identical provider request, signed delivery updates report without leaking data',async()=>{
  const order=make();pay(order);
  const calls=[],id=randomUUID(),settings=mailSettings();
  const send=(s,job,b)=>sendWithResend(s,job,b,async(url,opts)=>{
    calls.push({dedup:opts.headers['Idempotency-Key'],body:opts.body});
    return calls.length===1?new Response(null,{status:429}):Response.json({id});
  });
  await tick(due,send);await tick(due+29999,send);assert.equal(calls.length,1);
  await tick(due+30000,send);
  assert.equal(calls.length,2);assert.ok(JSON.stringify(calls[0])===JSON.stringify(calls[1]));
  const now=due+640000;
  assert.equal(mailHealth(db,now).blocked,1);
  const raw=JSON.stringify({type:'email.delivered',data:{email_id:id,tags:JSON.parse(calls[0].body).tags}});
  const headers={'svix-id':'msg_abcdefg','svix-timestamp':String(Math.floor(now/1000))};
  const sig=createHmac('sha256',Buffer.from(settings.hook.slice(6),'base64'))
    .update(headers['svix-id']+'.'+headers['svix-timestamp']+'.'+raw).digest('base64');
  headers['svix-signature']='v1,'+sig;
  assert.equal(deliveryEvent(raw+' ',headers,settings.hook,now),null);
  assert.equal(deliveryEvent(raw,headers,settings.hook,now+310000),null);
  const event=deliveryEvent(raw,headers,settings.hook,now);
  markMailEvent(db,event,now);markMailEvent(db,event,now+1000);
  assert.equal(query(order.id).delivered_at,now);
  assert.equal(mailHealth(db,now).blocked,0);
  await tick(now,send);
  await reconcileFulfillment(db,{now});
  const report=addFulfillmentReport(db,{items:[{key:fulfillmentKey(order.id)}]},new URLSearchParams(),{
    start:new Date(t-5000).toISOString(),end:new Date(now).toISOString(),now});
  assert.equal(report.items[0].delivery.mail.state,'delivered');
  for(const value of [email,id,query(order.id).job,codeFrom(JSON.parse(calls[0].body))])assert.ok(!JSON.stringify(report).includes(value));
});

test('lost send response, delivery before retry, bounce and late delivery do not resend or restore',async()=>{
  const order=make();pay(order);
  const id=randomUUID();let code,attempts=0;
  const send=async(_,job,b)=>{attempts++;code=codeFrom(b);throw Error('timeout');};
  await tick(due,send);
  assert.ok(mailJobForCode(db,code,due));
  assert.equal(mailJobForCode(db,code,due+86400000),null);
  const event={id,job:query(order.id).job,type:'delivered'};
  markMailEvent(db,event,due+1);
  await tick(due+30000,send);assert.equal(attempts,1);
  markMailEvent(db,{...event,type:'bounced'},due+31000);markMailEvent(db,event,due+32000);
  assert.equal(query(order.id).state,'failed');
  assert.equal(mailJobForCode(db,code,due+33000),null);
});

test('no false success for unknown payment, repeated timeouts or terminal send error',async()=>{
  const order=make();pay(order);
  const cfg={robokassaConfigured:true,robokassaTest:false,robokassaMerchantLogin:'fake',robokassaHash:'md5',robokassaPassword2:'test'};
  for(const [state,result] of [[100,'success'],[60,'returned'],[0,'unknown']]){
    const xml='<OperationStateResponse><Result><Code>0</Code></Result><State><Code>'+state+'</Code></State></OperationStateResponse>';
    assert.equal(await currentSettlement(order.inv,async()=>new Response(xml),cfg),result);
  }
  await tick(due,accepted,async()=>{throw Error('network');});
  assert.equal(query(order.id).first_attempt,null);
  await tick(due+30000,async()=>({retry:false}));
  assert.equal(query(order.id).state,'failed');
  assert.equal(query(order.id).destination,null);
});

test('send-only configuration distinguishes provider acceptance from confirmed delivery',async()=>{
  const settings=mailSettings({...process.env,FAMILY_RESEND_WEBHOOK:''});
  assert.ok(settings&&!settings.hook);
  const order=make();pay(order);
  assert.equal(read(order.id).consent_version,'family-live-mail-20261227-v1');
  const attempt=now=>mailTick(db,{settings,clock:()=>now,check:success,send:accepted});
  await attempt(due);
  assert.equal(query(order.id).state,'accepted');
  assert.equal(query(order.id).delivered_at,null);
  assert.equal(mailHealth(db,due+599999).unclaimed,0);
  await attempt(due+600000);
  const mail=mailHealth(db,due+600000,true);
  assert.equal(mail.blocked,0);assert.equal(mail.unclaimed,1);
  assert.equal(query(order.id).attempts,1);
  const token=familyCheckoutStatus(order.id,order.checkoutKey).botUrl.split('fl_')[1];
  claimFamilyCheckout(owner,token);
  assert.equal(mailHealth(db,due+600001).unclaimed,0);
});
test('HTTP integration: availability, early disclosure, real payment handler and signed transport receipts',async tcase=>{
  const {request}=await import('node:http');
  const {createServer}=await import('../src/server.js');
  const {moscowDate}=await import('../src/family-price-parser.js');
  const feed=JSON.parse(readFileSync(new URL('../src/family-web/moscow-20261218.json',import.meta.url)));
  feed.asOf=new Date().toISOString();
  for(const s of feed.stores)for(const item of Object.values(s.items))item.age=moscowDate();
  writeFileSync(path.join(directory,'family-menu-prices.json'),JSON.stringify(feed));
  writeFileSync(path.join(directory,'family-sales.ready'),'isolated');
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  tcase.after(()=>{server.closeAllConnections();server.close();});
  const get=(url,payload,headers={})=>new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:server.address().port,path:url,method:payload?'POST':'GET',
      headers:{host:'dishfinder.ru',origin:'https://dishfinder.ru','content-type':'application/json',...headers}},res=>{
      let text='';res.setEncoding('utf8');res.on('data',x=>text+=x);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text,json:()=>JSON.parse(text)}));
    });
    req.on('error',reject);req.end(payload);
  });
  const api='/api/family-menu/',url=api+'mail-delivery';
  const page=await get('/family-menu/access');
  assert.equal(page.status,200);
  assert.match(page.headers['content-security-policy'],/connect-src 'self';/);
  assert.equal(page.headers['referrer-policy'],'no-referrer');
  assert.ok(page.text.includes('support@dishfinder.ru')&&!page.text.includes('mc.yandex'));
  assert.equal((await get('/family-menu/access?code=test')).status,404);
  assert.equal((await get(api+'mail-access','{}',{origin:'https://example.invalid'})).status,403);
  assert.equal((await get(api+'catalog')).json().mailFallback,false);
  await tick(Date.now(),accepted);
  const catalog=(await get(api+'catalog')).json();
  assert.ok(catalog.mailFallback);
  const engine=FamilyMenuEngine.withPrices(catalog),state=engine.generate(engine.fresh());
  const data={state,adults:2,kids:1,checkoutMode:'live',offerRub:200,consent:true,checkoutKey:key(),
    mailFallback:true,basketCost:engine.basket(state).cost};
  const response=await get(api+'checkout',JSON.stringify(data));
  assert.equal(response.status,200);
  const {id}=response.json(),inv=read(id).inv_id;
  assert.ok(query(id));
  const result=await get('/api/payments/robokassa/result',new URLSearchParams(sign(inv)).toString(),
    {'content-type':'application/x-www-form-urlencoded','x-real-ip':'185.59.216.65'});
  assert.equal(result.status,200);assert.ok(query(id).destination);
  await tick(query(id).next_at,accepted);
  const raw=JSON.stringify({type:'email.delivered',data:{email_id:query(id).provider_id}});
  assert.equal((await get(url,raw)).status,401);
  const headers={'svix-id':'msg_sample123','svix-timestamp':String(Math.floor(Date.now()/1000))};
  headers['svix-signature']='v1,'+createHmac('sha256',Buffer.from(mailSettings().hook.slice(6),'base64'))
    .update(headers['svix-id']+'.'+headers['svix-timestamp']+'.'+raw).digest('base64');
  assert.equal((await get(url,raw,{...headers,host:'example.invalid'})).status,404);
  assert.equal((await get(url,raw,headers)).status,200);
  assert.equal(query(id).state,'delivered');
});
