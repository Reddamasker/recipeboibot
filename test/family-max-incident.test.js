import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID,createHash} from 'node:crypto';
import {rmSync} from 'node:fs';
import {applyRouteReports,maxRoutes} from '../scripts/operator-route-monitor.mjs';

// Real local chat intake, analytics ingestion, route state machine and signed
// cross-contour receipts. Both the probe outcomes and payment rows are fixtures.
const file='data/max-incident-'+randomUUID()+'.sqlite';
Object.assign(process.env,{DATABASE_PATH:file,BOT_PLATFORM:'max',TEST_CONTOUR:'false',
  MAX_BOT_TOKEN:'test-only',MAX_BOT_USERNAME:'id500912857935_bot',TELEGRAM_POLLING:'false',
  DINNER_LLM_ENABLED:'false',DINNER_IMAGES_ENABLED:'false',OPENAI_API_KEY:'disabled'});
const {db,upsertTelegramUser}=await import('../src/db.js');
const {submitFeedback,supportPurchase}=await import('../src/feedback.js');
const {supportQueue,supportNetwork,supportCard}=await import('../src/support-desk.js');
const {acceptProductEvents}=await import('../src/product-analytics.js');
const {setupFulfillment,issueFulfillment,reconcileFulfillment,fulfillmentKey,
  fulfillmentCases,fulfillmentSummary}=await import('../src/family-fulfillment.js');
const {exchangeFulfillment,receiveFulfillment}=await import('../src/family-fulfillment-max.js');
const site=new DatabaseSync(':memory:');
test.after(()=>{db.close();site.close();for(const ext of ['','-wal','-shm'])rmSync(file+ext,{force:true});});

test('one MAX network incident, two stalled payments, one chat complaint, independent recovery',async()=>{
  const now=Date.now(),stamp=m=>new Date(now+m*60000).toISOString();
  site.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,telegram_id TEXT);
    CREATE TABLE family_web_orders(id TEXT PRIMARY KEY,user_id,mode,browser_hash,claimed_at,paid_at,created_at,expires_at,confirmation_hash);
    CREATE TABLE family_web_max_orders(order_id,owner_hash,internal);`);
  setupFulfillment(site,true,now-30*60000);
  setupFulfillment(db,false,now-30*60000);
  const buyers=['max:821225001','max:821225002'].map(id=>{
    const sender={id,first_name:'Тест'},user=upsertTelegramUser(sender);
    const order={id:randomUUID(),paidAt:stamp(-12),expiresAt:stamp(43200)};
    const owner=createHash('sha256').update('family-live-owner-v1:'+user.id).digest('hex');
    site.prepare("INSERT INTO family_web_orders VALUES(?,NULL,'live','bot:test',?,?,?,?,?)")
      .run(order.id,order.paidAt,order.paidAt,stamp(-14),order.expiresAt,'a'.repeat(64));
    site.prepare('INSERT INTO family_web_max_orders VALUES(?,?,0)').run(order.id,owner);
    return {user,order,sender};
  });
  const secret='3'.repeat(64);
  const exchange=items=>exchangeFulfillment(items,0,{origin:'https://recipeboibot-max.89-223-123-75.sslip.io',
    token:'b'.repeat(48),secret,transport:async(_,init)=>Response.json(receiveFulfillment(db,JSON.parse(init.body),{secret}))});
  const reconcile=()=>reconcileFulfillment(site,{exchange});
  const state={pending:[],targets:{}};
  const tick=outcome=>applyRouteReports(state,maxRoutes.map(({target},index)=>({target,stateKey:target,
    probes:[{key:'synthetic-operator',name:'тестовой сети',outcome:index===1?outcome:'up'}]})));
  tick('down');tick('down');tick('down');
  assert.equal(state.pending.length,1);
  assert.match(state.pending[0],/MAX через Москву/);
  assert.equal((await reconcile()).open,2);
  assert.deepEqual(fulfillmentCases(site).map(c=>c.state),['unconfirmed','unconfirmed']);
  const [complaining,silent]=buyers;
  const request={source:'chat',category:'menu_unavailable',requestKey:randomUUID()};
  const notices=[];
  const submit=()=>submitFeedback(complaining.user.id,complaining.sender,request,async row=>notices.push(row.caseId));
  const {caseId}=await submit();
  assert.equal((await submit()).caseId,caseId);
  assert.deepEqual(notices,[caseId]);
  const ticket=()=>supportCard(db,caseId,{purchaseFor:supportPurchase,network:supportNetwork(state)});
  assert.equal(ticket().platform,'max');
  assert.equal(ticket().surface,'chat');
  assert.equal(ticket().network.targets['MAX через Москву'].down,1);
  assert.equal(ticket().purchase.key,fulfillmentKey(complaining.order.id));
  assert.equal(ticket().visibleAt,null);
  assert.equal(supportQueue(db).length,1);
  const flagged=await reconcile();
  assert.equal(flagged.urgent,1);
  assert.equal(flagged.open,2);
  assert.equal(fulfillmentCases(site).filter(c=>!c.visibleAt).length,2);
  assert.equal(state.pending.length,1);
  tick('up');tick('up');
  assert.equal(state.pending.length,2);
  assert.match(state.pending[1],/восстановлен/);
  assert.equal(ticket().network.targets['MAX через Москву'].down,0);
  assert.equal(fulfillmentSummary(site).open,2);
  const show=async buyer=>{
    const deliveryMarker=issueFulfillment(db,buyer.user.id,buyer.order);
    const event={id:randomUUID(),event:'menu_observation',step:'other',menu:{week:1,view:'week'},deliveryMarker};
    assert.deepEqual(acceptProductEvents(buyer.user.id,{events:[event]}).accepted,[event.id]);
    return reconcile();
  };
  assert.equal((await show(complaining)).open,1);
  assert.deepEqual(fulfillmentCases(site).map(c=>c.key),[fulfillmentKey(silent.order.id)]);
  assert.ok(ticket().visibleAt);
  assert.equal(ticket().state,'open');
  assert.equal((await show(silent)).open,0);
  assert.equal(fulfillmentSummary(site).urgent,0);
  assert.equal(supportQueue(db).length,1);
  assert.equal(ticket().state,'open');
  assert.equal(ticket().confirmedAt,null);
  assert.deepEqual(ticket().replies,[]);
});
