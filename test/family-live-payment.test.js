// Offline production-shaped fixture. No network, real credentials or payments.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomBytes,createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

const dir=mkdtempSync(path.join(tmpdir(),'family-live-'));
const app='https://recipeboibot.89-223-123-75.sslip.io';
const site='https://dishfinder.ru';
const key=()=>randomBytes(32).toString('hex');
const settings={
  NODE_ENV:'production', BOT_PLATFORM:'telegram', APP_URL:app, TELEGRAM_POLLING:'false',
  TEST_CONTOUR:'false', TEST_BOT_USERNAME:'', TELEGRAM_BOT_TOKEN:'offline-test-only',
  FAMILY_LIVE_ENABLED:'1', FAMILY_CHECKOUT_PREVIEW:'0', ROBOKASSA_TEST:'false',
  ROBOKASSA_MERCHANT_LOGIN:'unit-merchant', ROBOKASSA_PASSWORD1:'fixture-one',
  ROBOKASSA_PASSWORD2:'fixture-two', ROBOKASSA_HASH_ALGORITHM:'sha256', PAYMENT_TAX:'none',
  ROBOKASSA_RECURRING_ENABLED:'true', FAMILY_MAX_BRIDGE_KEY:key(), FAMILY_LIVE_MAX_BRIDGE_KEY:key()
};
Object.assign(process.env,settings,{DATABASE_PATH:path.join(dir,'live.sqlite')});
const {db,upsertTelegramUser}=await import('../src/db.js');
const {startTrial,getSubscriptionAccess,getPersonalAccess,requireUnexpiredTrial}=await import('../src/subscriptions.js');
const {getBillingOffer,canUseAutomaticImport,recordBillingExposure}=await import('../src/billing.js');
const {createPaymentOrder,paymentRedirectDocument,processRobokassaResult,processRobokassaResultJws}=await import('../src/billing.js');
const {familyCheckoutMode,familyWebOrigin,createFamilyCheckout,familyPaymentOrder,familyCheckoutStatus,
  confirmFamilyPreview,claimFamilyCheckout,getFamilyAccess,claimMaxFamilyOrder,getMaxFamilyOrder,
  LIVE_FAMILY_INVOICE_FLOOR,FAMILY_INVOICE_FLOOR}=await import('../src/family-checkout.js');
const {MAX_INVOICE_FLOOR}=await import('../src/payment-routing.js');
await import('../public/family-menu-data.js');
await import('../public/family-menu-engine.js');
test.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});

const now=new Date('2026-12-18T15:00:00Z');
const day=86400000;
const later=days=>new Date(+now+days*day);
const sha=value=>createHash('sha256').update(value).digest('hex');
const read=id=>db.prepare('SELECT * FROM family_web_orders WHERE id=?').get(id);
const input=(platform='telegram')=>({
  payload:{state:FamilyMenuEngine.fresh(),adults:2,kids:1},consent:true,checkoutKey:key(),platform
});
const fieldsFor=id=>Object.fromEntries([...paymentRedirectDocument(id,now).matchAll(/name="([^"]+)" value="([^"]*)"/g)]
  .map(([,name,value])=>[name,value.replaceAll('&amp;','&')]));
function notification(InvId,OutSum='200.000000',contour='production') {
  return {InvId,OutSum,...(contour?{Shp_contour:contour}:{}),
    SignatureValue:sha([OutSum,InvId,settings.ROBOKASSA_PASSWORD2,...(contour?['Shp_contour='+contour]:[])].join(':'))};
}

test('live family checkout needs explicit activation in the configured main Telegram app',()=>{
  assert.equal(familyCheckoutMode(),'live');
  assert.equal(familyWebOrigin(),site);
  const moduleUrl=new URL('../src/family-checkout.js',import.meta.url).href;
  const script="import {familyCheckoutMode} from '"+moduleUrl+"'; if(familyCheckoutMode()!==null)process.exit(1);";
  for(const [i,change] of [{FAMILY_LIVE_ENABLED:'0'},{NODE_ENV:'development'},{TEST_CONTOUR:'true'},
    {TEST_BOT_USERNAME:'recipeboi_test_bot'},{APP_URL:site},{TELEGRAM_BOT_TOKEN:''},{ROBOKASSA_TEST:'true'},
    {ROBOKASSA_PASSWORD2:''},{FAMILY_CHECKOUT_PREVIEW:'1'},{BOT_PLATFORM:'max'}].entries()) {
    const run=spawnSync(process.execPath,['--input-type=module','-e',script],{
      cwd:dir,windowsHide:true,encoding:'utf8',timeout:12000,
      env:{...settings,...change,DATABASE_PATH:path.join(dir,'disabled-'+i+'.sqlite')}
    });
    assert.equal(run.status,0,Object.keys(change)[0]+' '+run.stderr);
  }
});

test('one-off production form signs the real callback and same-origin returns, with no personal order',()=>{
  const data=input();
  assert.throws(()=>createFamilyCheckout({...data,consent:false},now),{status:400});
  const order=createFamilyCheckout({...data,priceRub:1,autoRenew:true},now);
  const row=read(order.id);
  assert.equal(order.mode,'live');
  assert.equal(order.paymentUrl,site+'/payment/start/'+order.id);
  assert.deepEqual(order,createFamilyCheckout(data,now));
  assert.equal(row.amount_kopeks,20000);
  assert.equal(row.consent_text,'Принимаю условия доступа и публичную оферту. 200 ₽ за 30 дней, без автопродления.');
  assert.equal(row.user_id,null);
  assert.ok(row.inv_id>=LIVE_FAMILY_INVOICE_FLOOR && row.inv_id<FAMILY_INVOICE_FLOOR);
  assert.ok(FAMILY_INVOICE_FLOOR<MAX_INVOICE_FLOOR);
  assert.equal(familyPaymentOrder(order.id,now).is_test,0);
  assert.throws(()=>confirmFamilyPreview(order.id,data.checkoutKey,now),{status:404});
  const f=fieldsFor(order.id);
  assert.equal(f.IsTest,undefined);
  assert.equal(f.Recurring,undefined);
  assert.equal(f.Shp_contour,'production');
  assert.equal(f.OutSum,'200.00');
  assert.equal(f.ResultUrl2,app+'/api/payments/robokassa/result');
  assert.equal(f.SuccessUrl2,site+'/family-menu/?return='+order.id);
  assert.equal(f.FailUrl2,f.SuccessUrl2+'&failed=1');
  assert.equal(f.SignatureValue,sha([f.MerchantLogin,f.OutSum,f.InvId,f.Receipt,f.ResultUrl2,
    f.SuccessUrl2,'GET',f.FailUrl2,'GET','fixture-one','Shp_contour=production'].join(':')));
  const item=JSON.parse(decodeURIComponent(f.Receipt)).items[0];
  assert.equal(item.sum,200);
  assert.match(item.name,/Семейное меню.*30 дней/);
  assert.equal(JSON.stringify(f).includes(data.checkoutKey),false);
  assert.equal(db.prepare('SELECT count(*) n FROM payment_orders WHERE inv_id=?').get(row.inv_id).n,0);
});

test('only an exact signed live result unlocks a delayed order and binds one Telegram account for 30 days',()=>{
  const data=input(), {id}=createFamilyCheckout(data,now);
  const inv=read(id).inv_id, status=at=>familyCheckoutStatus(id,data.checkoutKey,at);
  for(const bad of [{...notification(inv),SignatureValue:'forged'},notification(inv,'200.000001'),
    notification(inv,'349.00'),notification(inv,'249.00'),notification(inv,'200.00','test'),notification(inv,'200.00','max'),
    notification(inv,'200.00',''),notification(FAMILY_INVOICE_FLOOR),notification(MAX_INVOICE_FLOOR)]){
    assert.throws(()=>processRobokassaResult(bad,now),{status:400});
  }
  assert.equal(status(now).botUrl,undefined);
  assert.equal(status(later(1)).status,'expired');
  assert.equal(processRobokassaResult(notification(inv),later(2)),'OK'+inv);
  assert.equal(processRobokassaResult(notification(inv),later(3)),'OK'+inv);
  assert.equal(read(id).expires_at,later(32).toISOString());
  assert.throws(()=>paymentRedirectDocument(id,later(2)),{status:410});
  const url=status(later(2)).botUrl;
  assert.match(url,/^https:\/\/t\.me\/Recipeboibot\?start=fl_[\w-]{43}$/);
  const token=url.split('fl_')[1];
  const alice=upsertTelegramUser({id:811000001,first_name:'А'}).id;
  const bob=upsertTelegramUser({id:811000002,first_name:'Б'}).id;
  assert.throws(()=>claimMaxFamilyOrder(key(),sha(token),false,later(2)),{status:410});
  assert.equal(claimFamilyCheckout(alice,token,later(2)).id,id);
  assert.throws(()=>claimFamilyCheckout(bob,token,later(2)),{status:409});
  assert.equal(status(later(3)).botUrl,'https://t.me/Recipeboibot?start=family_menu');
  assert.equal(getFamilyAccess(alice,later(31)).id,id);
  assert.equal(getFamilyAccess(alice,later(32)),null);
  assert.equal(getSubscriptionAccess(alice,later(1)).active,false);
  assert.equal(getSubscriptionAccess(bob,later(3)).active,false);
  assert.equal(getBillingOffer(alice,later(2)).trial.eligible,false);
  assert.throws(()=>createPaymentOrder(alice,{},later(2)),/Дополнительная оплата не нужна/);
  assert.equal(recordBillingExposure(alice,later(2)),false);
  assert.equal(getBillingOffer(alice,later(2)).familyExpiresAt,later(32).toISOString());
  assert.equal(getSubscriptionAccess(alice,later(31)).source,'family');
  assert.equal(canUseAutomaticImport(alice,later(31)),true);
  assert.doesNotThrow(()=>requireUnexpiredTrial(alice,later(31)));
  assert.throws(()=>startTrial(alice,later(31)),{status:409});
  assert.equal(getSubscriptionAccess(alice,later(32)).active,false);
  assert.throws(()=>requireUnexpiredTrial(alice,later(32)),{status:402});
  for(const table of ['user_subscriptions','payment_recurring','payment_orders']){
    assert.equal(db.prepare('SELECT count(*) n FROM '+table+' WHERE user_id=?').get(alice).n,0);
  }
});

test('family access covers an expired trial without extending or replacing a personal subscription',()=>{
  const user=upsertTelegramUser({id:811000084,first_name:'А'}).id;
  startTrial(user,later(-8));
  assert.equal(canUseAutomaticImport(user,now),false);
  const data=input(), {id}=createFamilyCheckout(data,now);
  processRobokassaResult(notification(read(id).inv_id),now);
  assert.equal(getSubscriptionAccess(user,now).active,false);
  const token=familyCheckoutStatus(id,data.checkoutKey,now).botUrl.split('fl_')[1];
  claimFamilyCheckout(user,token,now);
  assert.equal(canUseAutomaticImport(user,now),true);
  assert.equal(getSubscriptionAccess(user,now).source,'family');
  assert.equal(getPersonalAccess(user,now).active,false);
  assert.equal(canUseAutomaticImport(user,later(30)),false);
  const until=later(41).toISOString();
  db.prepare('INSERT INTO user_subscriptions(user_id,plan,starts_at,expires_at,updated_at) VALUES(?,?,?,?,?)')
    .run(user,'premium',now.toISOString(),until,now.toISOString());
  assert.equal(getSubscriptionAccess(user,later(20)).plan,'premium');
  assert.equal(getSubscriptionAccess(user,later(20)).expiresAt,until);
  assert.equal(getSubscriptionAccess(user,later(30)).source,'subscription');
  assert.equal(getFamilyAccess(user,later(30)),null);
  assert.equal(getSubscriptionAccess(user,later(41)).active,false);
});

test('live MAX claims need the distinct key and a verified signed bill, including ResultUrl2',()=>{
  const data=input('max'),saved=process.env.FAMILY_LIVE_MAX_BRIDGE_KEY;
  try {
    process.env.FAMILY_LIVE_MAX_BRIDGE_KEY=process.env.FAMILY_MAX_BRIDGE_KEY;
    assert.throws(()=>createFamilyCheckout(data,now),{status:503});
  } finally {process.env.FAMILY_LIVE_MAX_BRIDGE_KEY=saved;}
  const {id}=createFamilyCheckout(data,now), invId=read(id).inv_id;
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const encode=obj=>Buffer.from(JSON.stringify(obj)).toString('base64url');
  function event(diff={}){
    const body=encode({alg:'RS256'})+'.'+encode({header:{type:'PaymentStateNotification',version:'1.0.0'},
      data:{shop:'unit-merchant',invId,incSum:'200.00',state:'OK',...diff}});
    return body+'.'+sign('RSA-SHA256',Buffer.from(body),privateKey).toString('base64url');
  }
  assert.throws(()=>processRobokassaResultJws(event(),now),{status:400});
  for(const bad of [{shop:'not-the-shop'},{state:'FAIL'},{incSum:'1.00'},{invId:FAMILY_INVOICE_FLOOR}])
    assert.throws(()=>processRobokassaResultJws(event(bad),now,publicKey),{status:400});
  assert.equal(read(id).paid_at,null);
  assert.equal(processRobokassaResultJws(event(),now,publicKey),'OK'+invId);
  assert.equal(processRobokassaResult(notification(invId),later(1)),'OK'+invId);
  assert.equal(read(id).paid_at,now.toISOString());
  const status=()=>familyCheckoutStatus(id,data.checkoutKey,now);
  assert.match(status().botUrl,/^https:\/\/max\.ru\/id500912857935_bot\?start=fl_[\w-]{43}$/);
  const token=status().botUrl.split('fl_')[1];
  assert.throws(()=>claimFamilyCheckout('wrong',token,now),{status:410});
  const owner=key();
  assert.equal(claimMaxFamilyOrder(owner,sha(token),false,now).id,id);
  assert.equal(getMaxFamilyOrder(owner,now).id,id);
  assert.throws(()=>claimMaxFamilyOrder(key(),sha(token),false,now),{status:409});
  assert.equal(status().botUrl,'https://max.ru/id500912857935_bot?start=family_menu');
});

test('personal payments keep their existing callback, return, entitlement and invoice sequence',()=>{
  const account=upsertTelegramUser({id:811000009,first_name:'В'}).id;
  startTrial(account,now);
  const order=createPaymentOrder(account,{autoRenew:false},now), f=fieldsFor(order.id);
  assert.equal(f.SuccessUrl2,app+'/payment/success?order='+order.id);
  assert.equal(f.FailUrl2,app+'/payment/fail?order='+order.id);
  assert.ok(order.invId<LIVE_FAMILY_INVOICE_FLOOR);
  assert.equal(processRobokassaResult(notification(order.invId,f.OutSum),now),'OK'+order.invId);
  assert.equal(getFamilyAccess(account,now),null);
  const user=upsertTelegramUser({id:811000010,first_name:'Г'}).id;
  startTrial(user,now);
  const set=db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='payment_orders'");
  set.run(LIVE_FAMILY_INVOICE_FLOOR-1);
  try {assert.throws(()=>createPaymentOrder(user,{},now),{status:409});}
  finally {set.run(order.invId);}
});

test('legacy orders keep the full receipt, lifetime and payment, including retries after the new offer',()=>{
  const data=input('max'), old=createFamilyCheckout(data,now);
  db.prepare("UPDATE family_web_orders SET amount_kopeks=34900,consent_version='family-live-20261218-v2',consent_text='old consent' WHERE id=?").run(old.id);
  const oldRow=read(old.id), inv=oldRow.inv_id;
  assert.equal(createFamilyCheckout(data,now).priceRub,349);
  assert.throws(()=>createFamilyCheckout({...data,offerRub:200},now),{status:409});
  assert.equal(familyCheckoutStatus(old.id,data.checkoutKey,now).priceRub,349);
  assert.equal(familyPaymentOrder(old.id,now).amount_kopeks,34900);
  assert.equal(fieldsFor(old.id).OutSum,'349.00');
  assert.equal(JSON.parse(decodeURIComponent(fieldsFor(old.id).Receipt)).items[0].sum,349);
  assert.throws(()=>familyPaymentOrder(old.id,later(1)),{status:410});
  assert.throws(()=>processRobokassaResult(notification(inv,'200.00'),now),{status:400});
  assert.deepEqual(read(old.id),oldRow);
  assert.equal(processRobokassaResult(notification(inv,'349.00'),now),'OK'+inv);
  assert.equal(processRobokassaResult(notification(inv,'349.00'),later(1)),'OK'+inv);
  assert.throws(()=>processRobokassaResult(notification(inv,'200.00'),now),{status:400});
  assert.equal(read(old.id).expires_at,later(30).toISOString());
  assert.equal(read(old.id).consent_text,'old consent');
  assert.equal(familyCheckoutStatus(old.id,data.checkoutKey,now).platform,'max');
  assert.equal(createFamilyCheckout(input(),now).priceRub,200);
});

test('bot order binds the authenticated account only on confirmation and cannot be claimed from the site',()=>{
  const alice=upsertTelegramUser({id:963812}).id,other=upsertTelegramUser({id:963813}).id;
  const data={...input(),botOwner:{id:alice}};
  const {id}=createFamilyCheckout(data,now);
  assert.equal(createFamilyCheckout(data,now).id,id);
  assert.notEqual(createFamilyCheckout({...data,botOwner:{id:other}},now).id,id);
  assert.notEqual(createFamilyCheckout({...data,botOwner:undefined},now).id,id);
  assert.equal(getFamilyAccess(alice,now),null);
  assert.equal(getSubscriptionAccess(alice,now).active,false);
  assert.throws(()=>familyCheckoutStatus(id,data.checkoutKey,now),{status:404});
  const fields=fieldsFor(id);
  assert.equal(fields.SuccessUrl2,site+'/payment/family-return');
  assert.equal(fields.Recurring,undefined);
  assert.throws(()=>processRobokassaResult(notification(fields.InvId,'349.00'),now));
  assert.equal(getFamilyAccess(alice,now),null);
  for(const time of [now,later(1)])assert.equal(processRobokassaResult(notification(fields.InvId),time),'OK'+fields.InvId);
  assert.equal(getFamilyAccess(alice,later(1)).id,id);
  assert.equal(getFamilyAccess(other,later(1)),null);
  assert.equal(getFamilyAccess(alice,later(30)),null);
  assert.equal(read(id).claim_hash,null);
  assert.equal(read(id).claimed_at,read(id).paid_at);
});
