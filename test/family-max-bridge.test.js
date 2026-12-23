import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import vm from 'node:vm';
import prices from '../src/family-web/moscow-20261218.json' with {type:'json'};

const dir=mkdtempSync(path.join(tmpdir(),'family-max-bridge-'));
const rand=()=>randomBytes(32).toString('hex');
const sha=str=>createHash('sha256').update(str).digest('hex');
Object.assign(process.env,{
  DATABASE_PATH:path.join(dir,'website.sqlite'), BOT_PLATFORM:'telegram', TEST_CONTOUR:'true',
  TELEGRAM_POLLING:'false',TEST_BOT_USERNAME:'recipeboi_test_bot',TELEGRAM_BOT_TOKEN:'test-only',
  APP_URL:'https://recipeboibot-test.89-223-123-75.sslip.io',FAMILY_CHECKOUT_PREVIEW:'0',
  ROBOKASSA_MERCHANT_LOGIN:'unit',ROBOKASSA_PASSWORD1:'fixture-one',ROBOKASSA_PASSWORD2:'fixture-two',
  ROBOKASSA_TEST:'true',ROBOKASSA_HASH_ALGORITHM:'md5',PAYMENT_TAX:'none',FAMILY_MAX_BRIDGE_KEY:rand()
});
const {db}=await import('../src/db.js');
const {createFamilyCheckout,confirmSignedFamilyPayment,claimFamilyCheckout,familyCheckoutStatus,
  claimMaxFamilyOrder,getMaxFamilyOrder}=await import('../src/family-checkout.js');
const {createServer}=await import('../src/server.js');
const {familyWebReport}=await import('../src/family-web-analytics.js');
const {sanitizeFamilyMaxEvent,probeFamilyMaxBridge}=await import('../src/family-max-bridge.js');
const payload={state:globalThis.FamilyMenuEngine.fresh(),adults:2,kids:1};
const get=id=>db.prepare('SELECT * FROM family_web_orders WHERE id=?').get(id);
const input=platform=>({platform,payload,consent:true,checkoutKey:rand()});
function purchase(platform='max') {
  const values=input(platform);
  const {id}=createFamilyCheckout(values);
  const before=familyCheckoutStatus(id,values.checkoutKey);
  assert.equal(before.status,'pending');
  assert.equal(before.botUrl,undefined);
  confirmSignedFamilyPayment({invId:get(id).inv_id,amount:20000,signatureHash:rand(),contour:'test'},new Date());
  const status=familyCheckoutStatus(id,values.checkoutKey);
  const token=new URL(status.botUrl).searchParams.get('start').slice(3);
  assert.equal(token.length,43);
  return {id,values,status,token};
}
test.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});

test('one payment cannot switch platform, enter another database namespace or be reassigned',async()=>{
  const {id,values,status,token}=purchase();
  assert.equal(status.platform,'max');
  assert.match(status.botUrl,/^https:\/\/max\.ru\/id500912857935_bot\?start=fm_[\w-]{43}$/);
  assert.throws(()=>createFamilyCheckout({...values,platform:'telegram'}),{status:409});
  assert.throws(()=>createFamilyCheckout(input('unknown')),{status:400});
  assert.throws(()=>claimFamilyCheckout('telegram',token),{status:410});
  const tg=purchase('telegram');
  assert.throws(()=>claimMaxFamilyOrder(rand(),sha(tg.token),false,new Date()),{status:410});
  const owner=rand(),later=new Date(Date.now()+16*60*1000);
  assert.throws(()=>claimMaxFamilyOrder(owner,sha(token),false,later),{status:410});
  assert.equal(getMaxFamilyOrder(owner,new Date()),null);
  const grant=claimMaxFamilyOrder(owner,sha(token),true,new Date());
  assert.equal(grant.id,id);
  assert.equal(get(id).user_id,null);
  assert.equal(db.prepare('SELECT internal FROM family_web_max_orders WHERE order_id=?').get(id).internal,1);
  assert.deepEqual(claimMaxFamilyOrder(owner,sha(token),false,new Date()),grant);
  assert.throws(()=>claimMaxFamilyOrder(rand(),sha(token),false,new Date()),{status:409});
  assert.equal(familyCheckoutStatus(id,values.checkoutKey).botUrl,'https://max.ru/id500912857935_bot?start=family_menu');
  assert.deepEqual(getMaxFamilyOrder(owner,later),grant);
  assert.equal(getMaxFamilyOrder(owner,new Date(grant.expiresAt)),null);
  assert.equal(get(id).claimed_at!==null,true);
  assert.equal(familyWebReport().claimed,0,'internal MAX profile is excluded');
  await assert.rejects(probeFamilyMaxBridge(),{status:404});
  const sanitized=sanitizeFamilyMaxEvent({update_type:'bot_started',payload:'fm_'+token});
  assert.equal(sanitized._familyMaxClaim,sha(token));
  assert.equal(JSON.stringify(sanitized).includes(token),false);
  assert.equal(sanitizeFamilyMaxEvent({...sanitized,payload:'family_menu'})._familyMaxClaim,undefined);
});

test('MAX open_app payload selects the family route only, never a forged account or entitlement',()=>{
  const source=readFileSync('public/review/recime-20261109/core.js','utf8');
  const bridge=source.split('/* Snapshot: platform-bridge.js */')[1].split('/* Snapshot: mini-boot.js */')[0];
  const start=Buffer.from(JSON.stringify({view:'family-menu',entry:'family',familyAccess:true,token:'ignored'})).toString('base64url');
  const window={__recipePlatform:{name:'max'},WebApp:{initData:new URLSearchParams({start_param:start}).toString()}};
  vm.runInNewContext(bridge,{window,URLSearchParams,URL,TextDecoder,atob});
  assert.deepEqual(JSON.parse(JSON.stringify(window.RecipePlatform.initialRoute())),{view:'family-menu',entry:'family'});
  const planner=readFileSync('public/review/recime-20261109/meal-plan-view.js','utf8');
  vm.runInNewContext(planner,{window});
  assert.doesNotMatch(window.MealPlanReference.render({showFamily:false}),/data-review="family-menu"/);
  assert.match(window.MealPlanReference.render({showFamily:true}),/data-review="family-menu"/);
});

// A fresh node process has an actual independent MAX database and its own API.
// Local loopback carries the signed bridge, MAX delivery is intercepted in memory.
async function exerciseMax(live=false) {
  const {default:assert}=await import('node:assert/strict');
  const {createHash}=await import('node:crypto');
  const localFetch=globalThis.fetch;
  const {FAMILY_TEST_ORIGIN:base,FAMILY_TEST_CLAIM:token}=process.env;
  const requests=[],outgoing=[];
  globalThis.fetch=async (url,options)=>{
    const target=new URL(url);
    if(target.origin===(live?'https://recipeboibot.89-223-123-75.sslip.io':'https://recipeboibot-test.89-223-123-75.sslip.io')) {
      assert.equal(target.pathname,'/api/internal/family-max');
      assert.equal(target.search,'');
      assert.equal(options.redirect,'error');
      assert.ok(!options.body.includes(token));
      requests.push(options.body);
      return localFetch(base+target.pathname,options);
    }
    assert.equal(target.origin,'https://platform-api2.max.ru');
    assert.equal(target.pathname,'/messages');
    outgoing.push(JSON.parse(options.body));
    const uid=target.searchParams.get('user_id');
    return Response.json({message:{recipient:{chat_id:Number(uid)+1,chat_type:'dialog'},body:{mid:'fake-'+outgoing.length}}});
  };
  const {probeFamilyMaxBridge,queryFamilyMax}=await import('./src/family-max-bridge.js');
  const {createServer}=await import('./src/server.js');
  const {db,deleteUserData}=await import('./src/db.js');
  const {enqueueMaxUpdate,normalizeMaxUpdate}=await import('./src/max-events.js');
  const {handleMessage}=await import('./src/telegram.js');
  const {makeTelegramInitData}=await import('./src/security.js');
  const {familyCheckoutMode}=await import('./src/family-checkout.js');
  const {maxStore}=await import('./src/max-store.js');
  assert.equal(familyCheckoutMode(),null);
  assert.deepEqual(await probeFamilyMaxBridge(live),{ok:true,prices:true,stores:13});
  const send=body=>localFetch(base+'/api/internal/family-max',{method:'POST',headers:{'content-type':'application/json'},body});
  assert.equal((await send(requests[0])).status,404);
  assert.equal((await send(JSON.stringify({...JSON.parse(requests[0]),op:'access'}))).status,404);
  const app=createServer();
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  try {
    const uid=99004321;
    const api=(endpoint,id=uid)=>localFetch('http://127.0.0.1:'+app.address().port+'/api/'+endpoint,{
      headers:{authorization:'mxa '+makeTelegramInitData({id,first_name:'Fixture'},process.env.MAX_BOT_TOKEN)}
    });
    const me=await (await api('me')).json();
    assert.equal(me.platform,'max');
    assert.equal(me.familyAccess,undefined);
    assert.equal((await api('family-menu/access')).status,404);
    assert.equal((await api('family-menu/prices')).status,404);
    const edit=(body,id=uid,endpoint='workspace/menu-weeks')=>localFetch('http://127.0.0.1:'+app.address().port+'/api/'+endpoint,{
      method:'POST',headers:{authorization:'mxa '+makeTelegramInitData({id,first_name:'Fixture'},process.env.MAX_BOT_TOKEN),
        'content-type':'application/json'},body:JSON.stringify(body)
    });
    const before=await (await api('workspace/menu-weeks')).json();
    assert.equal(before.scope,'personal');
    assert.equal(before.access,null);
    assert.equal(before.catalog,undefined);
    if(live){
      assert.equal(before.prices.stores.length,13);
      assert.equal(before.prices.access,undefined);
      assert.equal(JSON.parse(requests.at(-1)).op,'prices');
      assert.equal(JSON.parse(requests.at(-1)).owner,'');
      // The app submits a server-verified quote, with no browser credential or
      // messenger identity in the signed request. Opening the app recovers it.
      const shopper=uid+20;
      const planner=FamilySavings(before.prices);
      const state=planner.engine.fresh(), report=planner.calculate(state),quote=planner.quote(report);
      const draft={state:{...report.weeks[0].plan,shops:state.shops},quote,comparison:1,adults:2,kids:1,
        basketCost:quote[0][1],checkoutMode:'live',offerRub:200,consent:true,checkoutKey:'c'.repeat(64)};
      const checkout='workspace/family-checkout';
      assert.equal((await edit({...draft,basketCost:1},shopper,checkout)).status,400);
      assert.equal((await edit({...draft,consent:false},shopper,checkout)).status,400);
      const {fields}=await (await edit({...draft,extra:'private-fixture',state:{...draft.state,note:'private-fixture'}},shopper,checkout)).json();
      assert.equal(fields.OutSum,'200.00');assert.equal(fields.Recurring,undefined);
      assert.ok(fields.SuccessUrl2.endsWith('/payment/family-return'));
      const signed=JSON.parse(requests.at(-1));
      assert.ok(!JSON.stringify(signed).includes('private-fixture'));
      assert.equal(signed.op,'checkout');assert.ok(signed.owner.length===64);
      signed.order.offerRub=349;
      assert.equal((await send(JSON.stringify(signed))).status,404);
      assert.equal((await (await edit(draft,shopper,checkout)).json()).fields.InvId,fields.InvId);
      assert.equal((await (await api(checkout,shopper)).json()).active,false);
      const InvId=fields.InvId,OutSum=fields.OutSum;
      const SignatureValue=createHash('md5').update([OutSum,InvId,'fixture-two','Shp_contour=production'].join(':')).digest('hex');
      const callback=()=>localFetch(base+'/api/payments/robokassa/result',{method:'POST',
        body:new URLSearchParams({InvId,OutSum,Shp_contour:'production',SignatureValue})});
      assert.equal(await (await callback()).text(),'OK'+InvId);
      assert.equal(await (await callback()).text(),'OK'+InvId);
      const purchased=await (await api('workspace/menu-weeks',shopper)).json();
      assert.equal(purchased.access.payload.bundle.weeks.length,4);
      assert.match(purchased.deliveryMarker,/^[a-f0-9]{48}$/);
      assert.equal((await edit({events:[{id:crypto.randomUUID(),event:'menu_observation',step:'other',
        menu:{week:1,view:'week'},deliveryMarker:purchased.deliveryMarker}]},shopper,'analytics')).status,200);
      assert.ok(db.prepare('SELECT visible_at FROM family_delivery_reads WHERE marker=?').get(purchased.deliveryMarker).visible_at);
      assert.equal((await (await api(checkout,shopper)).json()).active,true);
      assert.equal((await (await api(checkout,uid)).json()).active,false);
    }
    const value={state:FamilyMenuEngine.fresh(),week:Date.UTC(2026,11,21),checked:[],adults:2,kids:1};
    assert.equal((await edit({scope:'personal',value,version:0})).status,403);
    assert.equal((await edit({scope:'demo',value,version:0})).status,409);
    const dish={operationId:crypto.randomUUID(),expectedVersion:0,action:'collections.saveCatalog',catalogId:'weekdish-0'};
    assert.equal((await edit(dish,uid,'workspace')).status,404);
    await assert.rejects(queryFamilyMax(me.id,false,'',async()=>Response.json({result:{access:{}},signature:'0'.repeat(64)}),live),{status:503});
    const deliver=async(user_id,payload)=>{
      const event={update_type:'bot_started',timestamp:Date.now(),user:{user_id},chat_id:user_id+1,payload};
      enqueueMaxUpdate(event);
      const item=maxStore.claim();
      assert.equal(JSON.stringify(item.event).includes(token),false);
      const message=normalizeMaxUpdate(item.event).message;
      await handleMessage(message);
      maxStore.complete(item.eventId);
      assert.equal(JSON.stringify(outgoing).includes(token),false);
    };
    await deliver(uid,(live?'fl_':'fm_')+token);
    assert.equal((await (await api('me')).json()).familyAccess,true);
    const offer=await (await api('billing/offer')).json();
    assert.equal(offer.active,live);
    assert.equal(offer.accessSource,live?'family':null);
    assert.equal(offer.trial.eligible,!live);
    assert.equal((await (await api('billing/offer',uid+4)).json()).active,false);
    const button=outgoing[0].attachments[0].payload.buttons[0][0];
    assert.equal(button.type,'open_app');
    assert.equal(button.web_app,'id500912857935_bot');
    assert.deepEqual(JSON.parse(Buffer.from(button.payload,'base64url')),{view:'family-menu',entry:'family'});
    const access=await (await api('family-menu/access')).json();
    assert.equal(access.access.payload.state.plan.length,7);
    assert.equal(access.access.payload.state.store,6);
    assert.equal(access.access.payload.state.home.m,250);
    assert.equal(access.prices.stores.length,13);
    const calendar=await (await api('workspace/menu-weeks')).json();
    assert.equal(Boolean(calendar.catalog),live);
    assert.equal(!!calendar.deliveryMarker,live);
    if(live){
      assert.ok(calendar.access.paidAt);
      assert.equal((await edit({events:[{id:crypto.randomUUID(),event:'menu_observation',step:'other',
        menu:{week:1,view:'week'},deliveryMarker:calendar.deliveryMarker}]},uid,'analytics')).status,200);
      assert.ok(db.prepare('SELECT visible_at FROM family_delivery_reads WHERE marker=?').get(calendar.deliveryMarker).visible_at);
    }
    assert.equal(calendar.scope,access.access.id);
    assert.deepEqual(calendar.access,access.access);
    assert.deepEqual(calendar.prices,access.prices);
    const change={scope:calendar.scope,value,version:0};
    assert.equal((await edit(change,uid+4)).status,409);
    assert.equal((await edit(change)).status,200);
    assert.equal((await edit(change)).status,200);
    const reopen=await (await api('workspace/menu-weeks')).json();
    assert.equal(reopen.weeks[0].version,1);
    assert.deepEqual(reopen.access,calendar.access);
    assert.deepEqual((await (await api('workspace/menu-weeks',uid+4)).json()).weeks,[]);
    assert.equal((await edit(dish,uid,'workspace')).status,200);
    assert.equal((await api('family-menu/access',uid+4)).status,404);
    await deliver(uid+4,(live?'fl_':'fm_')+token);
    assert.match(outgoing.at(-1).text,/другому аккаунту/);
    const duplicate=JSON.parse(requests.find(row=>JSON.parse(row).op==='claim'));
    assert.equal(duplicate.digest,createHash('sha256').update(token).digest('hex'));
    assert.equal(duplicate.internal,false);
    assert.ok(!requests.some(r=>r.includes(me.id)||r.includes('max:')||r.includes('Fixture')));
    const table=live?'family_live_max_access':'family_max_access';
    db.prepare('DELETE FROM '+table+' WHERE user_id=?').run(me.id);
    assert.equal((await (await api('billing/offer')).json()).active,false);
    await deliver(uid,'family_menu');
    assert.equal((await (await api('billing/offer')).json()).active,live);
    assert.equal((await (await api('me')).json()).familyAccess,true);
    assert.equal(deleteUserData(me.id),true);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM '+table+' WHERE user_id=?').get(me.id).n,0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM '+table).get().n,live?1:0,'independent in-app buyer keeps access');
    assert.equal((await api('family-menu/access')).status,404);
    await deliver(uid,'family_menu');
    assert.match(outgoing.at(-1).text,/нет активного/);
  } finally {app.close();db.close();}
}

test('independent MAX accepts signed paid website access, restores it, excludes strangers, and never opens a checkout',async t=>{
  const {moscowDate}=await import('../src/family-price-parser.js');
  const {processRobokassaResult}=await import('../src/billing.js');
  const snapshot=structuredClone(prices);
  snapshot.asOf=new Date().toISOString();
  for (const shop of snapshot.stores) for (const item of Object.values(shop.items)) item.age=moscowDate();
  writeFileSync(path.join(dir,'family-menu-prices.json'),JSON.stringify(snapshot));
  const app=createServer();
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>app.close(resolve)));
  const web='http://127.0.0.1:'+app.address().port+'/api/family-menu/';
  const catalog=async()=>await (await fetch(web+'catalog')).json();
  const post=(route,body)=>fetch(web+route,{method:'POST',
    headers:{origin:process.env.APP_URL,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await catalog()).maxAvailable,false);
  const engine=globalThis.FamilyMenuEngine.withPrices(await catalog());
  const state=engine.generate({...engine.fresh(),store:6,shops:[6],limit:8000,home:{m:250}});
  const data={state,adults:2,kids:1,platform:'max',offerRub:200,basketCost:engine.basket(state).cost,checkoutKey:rand(),consent:true};
  assert.equal((await post('checkout',data)).status,503);
  writeFileSync(path.join(dir,'family-max.ready'),'');
  assert.equal((await catalog()).maxAvailable,true);
  const order=await (await post('checkout',data)).json();
  assert.equal(order.platform,'max');
  assert.equal(order.status,'pending');
  const id=order.id,InvId=get(id).inv_id,OutSum='200.00',Shp_contour='test';
  const SignatureValue=createHash('md5').update([OutSum,InvId,'fixture-two','Shp_contour=test'].join(':')).digest('hex');
  processRobokassaResult({InvId,OutSum,Shp_contour,SignatureValue});
  const paid=await (await post('status',{id,checkoutKey:data.checkoutKey})).json();
  assert.equal(paid.platform,'max');
  const token=new URL(paid.botUrl).searchParams.get('start').slice(3);
  await promisify(execFile)(process.execPath,['--input-type=module','-e','await ('+exerciseMax.toString()+')()'],{
    timeout:20000,env:{...process.env,BOT_PLATFORM:'max',TEST_CONTOUR:'false',TELEGRAM_BOT_TOKEN:'',
      MAX_BOT_TOKEN:'local-max-test',MAX_BOT_USERNAME:'id500912857935_bot',MAX_WEBHOOK_SECRET:'x'.repeat(40),
      MAX_API_ORIGIN:'https://platform-api2.max.ru',APP_URL:'https://recipeboibot-max.89-223-123-75.sslip.io',
      ROBOKASSA_TEST:'false',ROBOKASSA_MERCHANT_LOGIN:'',ROBOKASSA_PASSWORD1:'',ROBOKASSA_PASSWORD2:'',
      FAMILY_TEST_ORIGIN:'http://127.0.0.1:'+app.address().port,FAMILY_TEST_CLAIM:token,
      DATABASE_PATH:path.join(dir,'max.sqlite')}
  }).catch(error=>{throw Error('Isolated MAX check failed: '+error.stderr?.slice(-1400));});
  assert.ok(get(id).claimed_at);
  assert.equal(get(id).user_id,null);
  assert.equal(db.prepare('SELECT internal FROM family_web_max_orders WHERE order_id=?').get(id).internal,0);
  assert.equal(familyWebReport().claimed,1,'ordinary MAX claim is counted once even after reopening');
  assert.equal(familyWebReport().max.claimed,1);
  assert.equal(familyWebReport().telegram.claimed,0);
});

// Two independent databases and both real server handlers. All identities and
// payment signatures are generated for this fixture. Network is loopback only.
async function exerciseWebsite() {
  const {default:assert}=await import('node:assert/strict');
  const {createHash,randomBytes}=await import('node:crypto');
  const {createServer}=await import('./src/server.js');
  const {db}=await import('./src/db.js');
  const {createFamilyCheckout,confirmSignedFamilyPayment,familyCheckoutStatus}=await import('./src/family-checkout.js');
  const {familyWebReport}=await import('./src/family-web-analytics.js');
  const {handleMessage}=await import('./src/telegram.js');
  const {makeTelegramInitData}=await import('./src/security.js');
  const app=createServer();
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+app.address().port;
  const localFetch=globalThis.fetch, sent=[];
  globalThis.fetch=async (url,options)=>{
    assert.ok(String(url).endsWith('/sendMessage'));
    sent.push(JSON.parse(options.body));
    return Response.json({ok:true,result:{message_id:1}});
  };
  const order=platform=>{
    const state={...FamilyMenuEngine.fresh(),store:6,shops:[6],home:{m:250}};
    const checkoutKey=randomBytes(32).toString('hex');
    const {id}=createFamilyCheckout({payload:{state,adults:2,kids:1},consent:true,checkoutKey,platform});
    const {inv_id:invId}=db.prepare('SELECT inv_id FROM family_web_orders WHERE id=?').get(id);
    confirmSignedFamilyPayment({invId,amount:20000,signatureHash:createHash('sha256').update(id).digest('hex'),contour:'production'});
    const link=new URL(familyCheckoutStatus(id,checkoutKey).botUrl);
    const payload=link.searchParams.get('start');
    assert.match(payload,/^fl_[a-zA-Z0-9_-]{43}$/);
    return payload;
  };
  try {
    const user={id:981922,first_name:'Fixture'},payload=order('telegram');
    const api=endpoint=>localFetch(base+'/api/'+endpoint,{headers:{
      authorization:'tma '+makeTelegramInitData(user,process.env.TELEGRAM_BOT_TOKEN)}});
    assert.equal((await api('family-menu/access')).status,403);
    const message={from:user,chat:{type:'private',id:user.id}};
    await handleMessage({...message,text:'/start '+payload.replace('fl_','fm_')});
    assert.equal((await api('family-menu/access')).status,403);
    await handleMessage({...message,text:'/start '+payload});
    await handleMessage({...message,text:'/start family_menu'});
    assert.ok(!JSON.stringify(sent).includes(payload));
    assert.match(sent.at(-1).reply_markup.inline_keyboard[0][0].web_app.url,/view=family-menu&entry=family/);
    assert.equal((await (await api('me')).json()).familyAccess,true);
    assert.equal((await (await api('family-menu/access')).json()).access.payload.state.home.m,250);
    assert.equal((await (await api('family-menu/prices')).json()).stores.length,13);
    const calendar=await (await api('workspace/menu-weeks')).json();
    assert.equal(calendar.access.id,calendar.scope);
    assert.match(calendar.deliveryMarker,/^[a-f0-9]{48}$/);
    const shown=await localFetch(base+'/api/analytics',{method:'POST',
      headers:{authorization:'tma '+makeTelegramInitData(user,process.env.TELEGRAM_BOT_TOKEN),'content-type':'application/json'},
      body:JSON.stringify({events:[{id:crypto.randomUUID(),event:'menu_observation',step:'other',
        menu:{week:1,view:'week'},deliveryMarker:calendar.deliveryMarker}]})});
    assert.equal(shown.status,200);
    assert.ok(db.prepare('SELECT visible_at FROM family_delivery_reads WHERE marker=?').get(calendar.deliveryMarker).visible_at);
    assert.equal(calendar.access.payload.state.home.m,250);
    assert.equal(calendar.prices.stores.length,13);
    assert.ok(calendar.catalog.length>0);
    const paidOffer=await (await api('billing/offer')).json();
    assert.equal(paidOffer.active,true);
    assert.equal(paidOffer.accessSource,'family');
    assert.equal(paidOffer.trial.eligible,false);
    assert.equal(paidOffer.familyExpiresAt,calendar.access.expiresAt);
    assert.match(sent.at(-1).text,/импорт рецептов из соцсетей/);
    const edit=body=>localFetch(base+'/api/workspace/menu-weeks',{method:'POST',
      headers:{authorization:'tma '+makeTelegramInitData(user,process.env.TELEGRAM_BOT_TOKEN),'content-type':'application/json'},
      body:JSON.stringify(body)});
    const change={scope:calendar.scope,version:0,value:{...calendar.access.payload,week:Date.UTC(2026,11,21),checked:['0-1-m-1']}};
    assert.equal((await edit({...change,scope:'demo'})).status,409);
    assert.equal((await edit(change)).status,200);
    const reopen=await (await api('workspace/menu-weeks')).json();
    assert.deepEqual(reopen.weeks[0].value.checked,['0-1-m-1']);
    assert.deepEqual(reopen.access,calendar.access);
    const {execFile}=await import('node:child_process');
    const {promisify}=await import('node:util');
    const {default:path}=await import('node:path');
    await promisify(execFile)(process.execPath,['--input-type=module','-e','await ('+exerciseMax.toString()+')(true)'],{
      timeout:20000,env:{...process.env,BOT_PLATFORM:'max',TELEGRAM_BOT_TOKEN:'',FAMILY_LIVE_ENABLED:'0',
        MAX_BOT_TOKEN:'local-max-test',MAX_BOT_USERNAME:'id500912857935_bot',MAX_WEBHOOK_SECRET:'x'.repeat(40),
        MAX_API_ORIGIN:'https://platform-api2.max.ru',APP_URL:'https://recipeboibot-max.89-223-123-75.sslip.io',
        ROBOKASSA_MERCHANT_LOGIN:'',ROBOKASSA_PASSWORD1:'',ROBOKASSA_PASSWORD2:'',
        FAMILY_TEST_ORIGIN:base,FAMILY_TEST_CLAIM:order('max').slice(3),
        DATABASE_PATH:path.join(path.dirname(process.env.DATABASE_PATH),'max-live.sqlite')}
    }).catch(error=>{throw Error('Live MAX check failed: '+error.stderr?.slice(-1000));});
    const report=familyWebReport();
    assert.equal(report.live,1);
    assert.equal(report.max.claimed,1);
    assert.deepEqual(report.botOrders.max,{created:1,paid:1,claimed:1});
    assert.equal(report.botOrders.telegram.created,0);
    assert.equal(report.telegram.claimed,1);
  }finally{app.close();db.close();}
}
test('live-only MAX and Telegram can redeem and reopen signed orders without sharing account IDs',async()=>{
  const {moscowDate}=await import('../src/family-price-parser.js');
  const feed=structuredClone(prices);feed.asOf=new Date().toISOString();
  for(const s of feed.stores)for(const item of Object.values(s.items))item.age=moscowDate();
  writeFileSync(path.join(dir,'family-menu-prices.json'),JSON.stringify(feed));
  for(const flag of ['family-sales.ready','family-max.ready'])writeFileSync(path.join(dir,flag),'');
  await promisify(execFile)(process.execPath,['--input-type=module','-e',exerciseMax.toString()+'\nawait ('+exerciseWebsite.toString()+')()'],{
    timeout:30000,env:{...process.env,TEST_CONTOUR:'false',TEST_BOT_USERNAME:'',NODE_ENV:'production',
      APP_URL:'https://recipeboibot.89-223-123-75.sslip.io',FAMILY_LIVE_MAX_BRIDGE_KEY:rand(),FAMILY_MAX_BRIDGE_KEY:'',
      FAMILY_LIVE_ENABLED:'1',ROBOKASSA_TEST:'false',DATABASE_PATH:path.join(dir,'website-live.sqlite')}
  }).catch(error=>{throw Error('Live site check failed: '+error.stderr?.slice(-1500));});
});
