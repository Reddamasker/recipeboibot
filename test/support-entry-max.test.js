import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import {tmpdir} from 'node:os';

const dir=mkdtempSync(path.join(tmpdir(),'support-max-'));
const owner='55110002', shopper='55110001';
Object.assign(process.env,{DATABASE_PATH:path.join(dir,'max.sqlite'),BOT_PLATFORM:'max',TEST_CONTOUR:'false',TELEGRAM_BOT_TOKEN:'',
  MAX_API_ORIGIN:'https://platform-api2.max.ru',MAX_BOT_TOKEN:'test-only',MAX_BOT_USERNAME:'id500912857935_bot',
  ROBOKASSA_TEST:'false',MAX_WEBHOOK_SECRET:'x'.repeat(40),FAMILY_LIVE_MAX_BRIDGE_KEY:randomBytes(32).toString('hex'),
  FAMILY_MAX_BRIDGE_KEY:'',APP_URL:'https://max.dishfinder.ru',LEGACY_RECIPE_FLOWS_ENABLED:'false',
  MAX_FEEDBACK_USER_ID:owner,MAX_ANALYTICS_OWNER_ID:owner,MAX_TEST_RESET_USER_ID:owner,WEB_LOGIN_OWNER_MAX_ID:owner});

const {maxClock}=await import('../src/max-clock.js');
maxClock.sleep=async()=>{};
const {receiveFamilyBridge}=await import('../src/family-max-bridge.js');
let network=globalThis.fetch, access=null, authorized, offline=false;
const sent=[], lookups=[];
globalThis.fetch=async (url,options)=>{
  const target=new URL(url);
  if(target.pathname==='/api/internal/family-max'){
    const query=JSON.parse(options.body);
    lookups.push(query);
    if(offline)throw Error('offline');
    const result=await receiveFamilyBridge(query,{live:true,prices:()=>null,checkout:()=>({id:randomUUID(),status:'pending'}),
      access:ownerKey=>ownerKey===authorized?access:null});
    return Response.json(result);
  }
  assert.equal(target.origin,'https://platform-api2.max.ru');
  if(target.pathname==='/answers')return Response.json({success:true});
  assert.equal(target.pathname,'/messages');
  const who=target.searchParams.get('user_id');
  const message=JSON.parse(options.body);
  sent.push({who,...message});
  return Response.json({message:{recipient:{chat_id:Number(who)+10,chat_type:'dialog'},body:{mid:'fake-'+sent.length}}});
};
const {db,resolvePrivateTelegramUser,allowUser}=await import('../src/db.js');
const {handleChatUpdate,sendSupportReply}=await import('../src/telegram.js');
const {maxStore}=await import('../src/max-store.js');
const {normalizeMaxUpdate}=await import('../src/max-events.js');
const {flushFeedback}=await import('../src/feedback.js');
const {supportStats,supportAction}=await import('../src/support-events.js');
test.after(()=>{globalThis.fetch=network;db.close();rmSync(dir,{recursive:true,force:true});});
const from={id:'max:'+shopper,first_name:'Покупатель'}, chat={id:from.id,type:'private'};
const user=resolvePrivateTelegramUser(from);
maxStore.bind(Number(shopper),Number(shopper)+10);
const start=text=>handleChatUpdate({message:{from,chat,text,message_id:randomUUID(),platform:'max'}});
const last=()=>sent.findLast(row=>row.who===shopper);
const buttons=message=>message.attachments.flatMap(a=>a.payload.buttons).flat();
const data=(message,caption)=>buttons(message).find(b=>b.text===caption)?.payload;
function tap(source,caption,actor=source.who){
  const payload=data(source,caption);
  assert.ok(payload);
  const event=normalizeMaxUpdate({update_type:'message_callback',
    message:{sender:{is_bot:true,user_id:873},recipient:{chat_id:Number(source.who)+10,chat_type:'dialog'},
      body:{mid:'fake-'+(sent.indexOf(source)+1),text:source.text}},
    callback:{callback_id:randomUUID(),payload,user:{user_id:Number(actor),first_name:'Покупатель'}}},{botId:873});
  if(!event)return null;
  return handleChatUpdate(event);
}

test('MAX help uses actual private callbacks without a WebView, queues on route failure and returns a single reply',async()=>{
  await start('/start');
  const old=last();
  assert.match(old.text,/support@dishfinder\.ru/);
  assert.ok(old.text.includes('https://dishfinder.ru/help'));
  assert.equal(tap(old,'Нужна помощь',owner),null);
  await tap(old,'Нужна помощь');
  const options=last();
  assert.deepEqual(buttons(options).map(b=>b.type),['callback','callback','callback']);
  await tap(options,'Не открывается меню');
  const first=last();
  assert.match(first.text,/Обращение №[0-9A-F]{10} сохранено/);
  assert.doesNotMatch(first.text,/Ответим/);
  assert.equal(sent.filter(row=>row.who===owner).length,0);
  await tap(options,'Не открывается меню');
  assert.equal(last().text,first.text);
  const ref=db.prepare('SELECT * FROM support_cases WHERE user_id=?').get(user.id);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM support_incoming WHERE case_id=?').get(ref.id).n,1);
  const admin=resolvePrivateTelegramUser({id:'max:'+owner,first_name:'Оператор'});
  allowUser(admin.id);
  maxStore.bind(Number(owner),Number(owner)+10);
  db.prepare('UPDATE feedback_messages SET next_attempt_at=0 WHERE user_id=?').run(user.id);
  const {sendFeedbackNotification}=await import('../src/telegram.js');
  await flushFeedback(sendFeedbackNotification);
  assert.equal(sent.filter(row=>row.who===owner).length,1);
  assert.match(sent.findLast(row=>row.who===owner).text,new RegExp(ref.number));
  const reply={caseId:ref.id,recipient:from.id,number:ref.number,text:'Проверьте <меню> ещё раз.'};
  const before=sent.length;
  await assert.rejects(sendSupportReply({...reply,recipient:shopper}));
  await assert.rejects(sendSupportReply({...reply,text:'<'.repeat(1100)}));
  const receipt=await sendSupportReply(reply);
  assert.equal(sent.length,before+1);
  assert.equal(receipt,'fake-'+sent.length);
  assert.match(last().text,/&lt;меню&gt;/);
  assert.deepEqual(buttons(last()).map(b=>b.type),['open_app','callback']);
  await tap(last(),'По-прежнему не открывается');
  assert.match(last().text,new RegExp(ref.number));
  assert.match(last().text,/Ответим в этом чате/);
  await tap(last(),'Статус обращения');
  assert.match(last().text,/ждёт ответа/);
});

test('MAX rechecks the signed live entitlement even with a marker and saves the complaint if the order service fails',async()=>{
  authorized=createHash('sha256').update('family-live-owner-v1:'+user.id).digest('hex');
  access={id:randomUUID(),expiresAt:new Date(Date.now()+30*86400000).toISOString(),
    payload:{state:{plan:Array.from({length:7},()=>[0,1,2]),counts:Array.from({length:7},()=>[1,2,0])}}};
  await start('/start family_menu');
  assert.equal(buttons(last())[0].type,'open_app');
  assert.ok(last().text.includes('https://dishfinder.ru/help'));
  assert.equal(data(last(),'Нужна помощь'),'support:open');
  await tap(last(),'Нужна помощь');
  await tap(last(),'Не открывается меню');
  const receipt=last();
  const before=lookups.length;
  await tap(receipt,'Получить неделю в чате');
  assert.equal(lookups.length,before+1);
  assert.equal(lookups.at(-1).op,'access');
  assert.equal(lookups.at(-1).owner,authorized);
  assert.equal((last().text.match(/Завтрак — /g)||[]).length,7);
  offline=true;
  await tap(receipt,'Получить неделю в чате');
  assert.match(last().text,/Сервис меню пока недоступен/);
  assert.match(last().text,/Обращение №/);
  assert.doesNotMatch(last().text,/Завтрак —/);
  await start('/start family_menu');
  assert.equal(data(last(),'Нужна помощь'),'support:open');
  offline=false;
  access=null;
  await tap(receipt,'Получить неделю в чате');
  assert.match(last().text,/нет действующего/);
  const metrics=supportStats(db);
  assert.deepEqual(Object.keys(metrics.channels),['max']);
  assert.equal(metrics.channels.max.week_sent,1);
  assert.equal(metrics.channels.max.week_denied,1);
  assert.equal(metrics.channels.max.week_error,1);
  assert.equal(metrics.channels.max.week_request,3);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM support_cases WHERE user_id=?').get(user.id).n,1);
  const requestKey=randomUUID(), senderId='max:'+owner;
  supportAction(db,{senderId,requestKey},'open');
  assert.equal(supportStats(db).channels.max.open,metrics.channels.max.open);
  supportAction(db,{senderId:from.id,requestKey},'open');
  supportAction(db,{senderId:from.id,requestKey},'open');
  assert.equal(supportStats(db).channels.max.open,metrics.channels.max.open+1);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM support_events').all()).includes(from.id));
});

test('MAX in-app checkout closed at the bank offers a private week from the receipt and status before any return',async()=>{
  const {startMaxPurchase}=await import('../src/max-family-access.js');
  const {setupFulfillment,upsertFulfillment}=await import('../src/family-fulfillment.js');
  const id='55110003', actor={id:'max:'+id,first_name:'Покупатель'}, customer=resolvePrivateTelegramUser(actor);
  maxStore.bind(Number(id),Number(id)+10);
  const latest=()=>sent.findLast(row=>row.who===id);
  const marker=()=>db.prepare('SELECT 1 FROM family_live_max_access WHERE user_id=?').get(customer.id);
  const pending=()=>db.prepare('SELECT 1 FROM family_max_pending WHERE user_id=?').get(customer.id);
  offline=false;
  access=null;
  authorized=createHash('sha256').update('family-live-owner-v1:'+customer.id).digest('hex');
  // Only the original welcome predates checkout. No follow-up /start, claim,
  // Mini App read or family-menu reopen is allowed to create a live marker.
  await handleChatUpdate({message:{from:actor,chat:{id:actor.id,type:'private'},text:'/start',message_id:randomUUID(),platform:'max'}});
  const welcome=latest();
  await startMaxPurchase(customer,{offerRub:200});
  assert.ok(pending());
  assert.equal(marker(),undefined);
  const before=lookups.length;
  await tap(welcome,'Нужна помощь');
  await tap(latest(),'Оплатил, доступа нет');
  const saved=latest();
  assert.equal(data(saved,'Получить неделю в чате'),'support:week');
  await tap(saved,'Статус обращения');
  const status=latest();
  assert.equal(data(status,'Получить неделю в чате'),'support:week');
  assert.equal(lookups.length,before,'showing the action alone never requests or sends a menu');
  await tap(saved,'Получить неделю в чате');
  assert.match(latest().text,/нет действующего/);
  assert.doesNotMatch(latest().text,/Завтрак —/);
  const paidAt=new Date().toISOString(),expiresAt=new Date(Date.now()+30*86400000).toISOString();
  access={id:randomUUID(),paidAt,expiresAt,
    payload:{state:{plan:Array.from({length:7},()=>[0,1,2]),counts:Array.from({length:7},()=>[1,2,0])}}};
  await tap(status,'Получить неделю в чате');
  assert.equal((latest().text.match(/Завтрак — /g)||[]).length,7);
  assert.equal(marker(),undefined);
  assert.equal(lookups.length,before+2);
  assert.ok(lookups.slice(before).every(row=>row.op==='access'&&row.owner===authorized));
  // A verified, reconciled order also survives cleanup of the return marker.
  db.prepare('DELETE FROM family_max_pending WHERE user_id=?').run(customer.id);
  setupFulfillment(db,false);
  upsertFulfillment(db,{key:'ac0b1c2d3e4f5678',platform:'max',source:'bot',paidAt,claimedAt:paidAt,expiresAt},customer.id);
  await tap(saved,'Статус обращения');
  assert.equal(data(latest(),'Получить неделю в чате'),'support:week');
  authorized='0'.repeat(64);
  await tap(latest(),'Получить неделю в чате');
  assert.match(latest().text,/нет действующего/);
  assert.doesNotMatch(latest().text,/Завтрак —/);
});
