import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { initSupportDesk, supportSummary, supportTick, supportQueue, supportCard,
  supportOwnerReady, assignSupportCase, botSupportIdentity, personalSupportIdentity, siteSupportIdentity,
  reviewSupportReply, sendApprovedSupportReply, confirmSupportResult, reconcileSupportReply, supportNetwork } from '../src/support-desk.js';

const file = path.resolve('data','desk-' + process.pid + '.sqlite');
Object.assign(process.env,{ DATABASE_PATH:file,TELEGRAM_BOT_TOKEN:'desk-test-only',TELEGRAM_POLLING:'false',
  BOT_PLATFORM:'telegram',TEST_CONTOUR:'false',APP_URL:'https://test.invalid',FEEDBACK_CHAT_ID:'712345' });
const { db, upsertTelegramUser, allowUser } = await import('../src/db.js');
const { submitFeedback, flushFeedback, getChatSupportCase, getSiteSupportCase, supportPurchase } = await import('../src/feedback.js');
const { config } = await import('../src/config.js');
const { backupContact } = await import('../src/support-chat.js');
const { sendSupportReply, identifySupportBot } = await import('../src/telegram.js');
const { setupFulfillment, fulfillmentCustomer } = await import('../src/family-fulfillment.js');
test.after(() => {
  db.close();
  for (const ext of ['','-wal','-shm']) try { fs.unlinkSync(file+ext); } catch {}
});
const minute=60_000, now=Date.now();
let sequence=812000;
function customer() {
  const sender={ id:++sequence, first_name:'Одно имя', username:'common' };
  const user=upsertTelegramUser(sender);
  return { user, sender, submit:(input={},notify=async()=>{})=>submitFeedback(user.id,sender,
    {source:'chat',category:'paid_no_access',requestKey:randomUUID(),...input},notify) };
}
const actual={is_bot:true,id:91238,username:'Recipeboibot'};
const identity=botSupportIdentity(config,actual), format=(number,text)=>'Обращение №'+number+'\n\n'+text+backupContact;
const base={ identity,format };
function prepare(id,options={}) {
  assignSupportCase(db,id);
  return reviewSupportReply(db,{...base,caseId:id,...options});
}
const sendReply = (approved,extra={})=>sendApprovedSupportReply(db,{...base,approved,send:assert.fail,...extra});
const operator = input => {
  const result=spawnSync(process.execPath,['src/support-operator.js'],{ input:JSON.stringify(input),encoding:'utf8' });
  assert.equal(result.status,0,result.stderr);
  return JSON.parse(result.stdout);
};

test('without subscription: one issue for quick taps, original identity only, no automatic customer response',async()=>{
  initSupportDesk(db);
  const a=customer(),b=customer(), notices=[];
  const requestKey=randomUUID(), notify=async row=>notices.push(row);
  const first=await a.submit({requestKey},notify);
  for(const input of [{requestKey},{}]) {
    const duplicate=await a.submit(input,notify);
    assert.equal(duplicate.caseId,first.caseId); assert.equal(duplicate.repeated,true);
  }
  assert.equal(notices.length,1); assert.ok(notices[0].draftText.includes('Повторно платить не нужно'));
  assert.equal(getChatSupportCase(a.user.id,a.sender.id,first.caseId).status,'open');
  assert.equal(getChatSupportCase(a.user.id,b.sender.id,first.caseId),null);
  assert.equal(getChatSupportCase(b.user.id,b.sender.id,first.caseId),null);
  await assert.rejects(b.submit({caseId:first.caseId}),{status:404});
  const extra=await a.submit({category:'other',caseId:first.caseId,message:'Мне нужен ответ. Прислать 7 дней'},notify);
  assert.equal(extra.caseId,first.caseId);
  const view=supportCard(db,first.caseId);
  assert.equal(view.messages.length,2); assert.equal(view.messages[0].ownerNotifiedAt!==null,true);
  assert.equal(view.category,'paid_no_access'); assert.equal(view.firstSentAt,null);
  assert.ok(!view.draft.includes('7 дней')); assert.equal(view.replies.length,0);
  assert.ok(!String(view.draft).includes('Одно имя'));
  assert.equal(view.purchase,null); assert.equal(view.confirmedAt,null);
  const normal=await b.submit({category:'other',message:'Вопрос'});
  const queue=supportQueue(db);
  assert.ok(queue.findIndex(r=>r.id===first.caseId)<queue.findIndex(r=>r.id===normal.caseId));
  assert.equal(queue.find(row=>row.id===first.caseId).assignedTo,null);
  assert.ok(!JSON.stringify(queue).includes('Одно имя'));
});

test('owner approval is bound to the exact sender, recipient, text, channel and turn, then one real adapter call',async()=>{
  const customerA=customer(), original=globalThis.fetch, calls=[];
  const {caseId}=await customerA.submit();
  const secondTap={requestKey:randomUUID()};
  assert.ok((await customerA.submit(secondTap)).repeated);
  assert.throws(()=>reviewSupportReply(db,{...base,caseId}),{status:404});
  const preview=prepare(caseId);
  assert.equal(preview.recipient,String(customerA.sender.id));
  assert.throws(()=>botSupportIdentity(config,{...actual,username:'someone_else'}));
  for (const changed of [{text:'Не согласовано'},{recipient:'42'},{sender:'Неверный профиль'},{channel:'max'},{rendered:'изменение'}])
    await assert.rejects(sendReply({...preview,...changed}),{status:409});
  await assert.rejects(sendReply(preview,{identity:botSupportIdentity(config,{...actual,id:456})}),{status:409});
  await assert.rejects(sendReply(preview,{format:()=>''}),{status:409});
  const newer=prepare(caseId,{text:'Здравствуйте! Проверьте меню.'});
  await assert.rejects(sendReply(preview),{status:409});
  globalThis.fetch=async (url,options)=>{
    if (String(url).endsWith('/getMe')) return Response.json({ok:true,result:actual});
    assert.ok(String(url).endsWith('/sendMessage'));
    calls.push(JSON.parse(options.body));
    return Response.json({ok:true,result:{message_id:732}});
  };
  try {
    const verified=botSupportIdentity(config,await identifySupportBot());
    const [one,two]=await Promise.allSettled([sendReply(newer,{identity:verified,send:sendSupportReply}),sendReply(newer,{identity:verified,send:sendSupportReply})]);
    assert.equal(one.value?.status,'sent'); assert.equal(two.status,'rejected');
    assert.equal(calls.length,1); assert.equal(calls[0].text,newer.rendered);
    assert.equal(String(calls[0].chat_id),String(customerA.sender.id));
    assert.ok(JSON.stringify(calls[0].reply_markup).includes('support:again:'+caseId));
    assert.equal(getChatSupportCase(customerA.user.id,customerA.sender.id,caseId).reply,newer.text);
  } finally { globalThis.fetch=original; }
  assert.ok((await customerA.submit(secondTap)).repeated);
  assert.equal(supportCard(db,caseId).state,'answered');
  const followUp=supportSummary(db,Date.now()+24*60*minute+500);
  assert.ok(followUp.followUp>=1); assert.equal(supportCard(db,caseId).confirmedAt,null);
  assert.throws(()=>confirmSupportResult(db,caseId,false));
  confirmSupportResult(db,caseId,true);
  assert.equal(supportCard(db,caseId).state,'confirmed');
  const again=await customerA.submit({caseId,category:'menu_unavailable'});
  assert.equal(again.caseId,caseId); assert.equal(supportCard(db,caseId).state,'open');
  assert.equal(supportCard(db,caseId).confirmedAt,null);
  const review=prepare(caseId);
  await customerA.submit({caseId,category:'other',message:'Новые данные'});
  await assert.rejects(sendReply(review),{status:409});
});

test('ambiguous delivery survives restart, prevents retries until manual history check',async()=>{
  const a=customer(), {caseId}=await a.submit(), approved=prepare(caseId);
  let count=0;
  const result=await sendReply(approved,{send:async()=>{ count++; throw Error('timeout'); }});
  assert.equal(result.status,'uncertain');
  initSupportDesk(db);
  assert.equal(supportSummary(db).uncertain,1);
  assert.throws(()=>prepare(caseId),{status:409});
  await assert.rejects(sendReply(approved)); assert.equal(count,1);
  assert.throws(()=>reconcileSupportReply(db,{replyId:approved.id,delivered:true,receipt:'724'}));
  assert.equal(reconcileSupportReply(db,{replyId:approved.id,historyChecked:true,delivered:true,receipt:'724'}).status,'sent');
  assert.equal(supportCard(db,caseId).state,'answered');
  assert.equal(supportSummary(db).uncertain,0);
  const b=customer(), second=prepare((await b.submit()).caseId);
  assert.equal((await sendReply(second,{send:async()=>null})).status,'uncertain');
  reconcileSupportReply(db,{replyId:second.id,historyChecked:true,delivered:false});
  await assert.rejects(sendReply(second)); assert.notEqual(prepare(second.caseId).id,second.id);
});

test('brand profile is a verified manual handoff only; no personal account or fallback to bot',async()=>{
  const {caseId}=await customer().submit();
  const actualProfile={id:'123456789',name:'Твои Рецепты',profileChecked:true};
  for (const alternate of [{name:'Личный профиль'},{id:'12'},{profileChecked:false}])
    assert.throws(()=>personalSupportIdentity({...actualProfile,...alternate},actualProfile.id));
  assert.throws(()=>personalSupportIdentity(actualProfile,undefined));
  const profile=personalSupportIdentity(actualProfile,actualProfile.id);
  const approved=prepare(caseId,{identity:profile});
  await assert.rejects(sendReply(approved));
  const handoff=await sendReply(approved,{identity:profile});
  assert.equal(handoff.status,'manual_handoff'); assert.equal(supportCard(db,caseId).firstSentAt,null);
  assert.throws(()=>prepare(caseId));
  assert.ok(supportSummary(db,Date.now()+6*minute).uncertain>0);
  reconcileSupportReply(db,{replyId:approved.id,historyChecked:true,delivered:true,receipt:'901'});
  assert.equal(supportCard(db,caseId).state,'answered');
});

test('server-side safety net works without the draft worker or a configured MAX destination', async()=>{
  const a=customer(), sender=++sequence, local=upsertTelegramUser({id:'max:'+sender});
  const settings={botPlatform:'max',maxToken:'test-only',maxFeedbackUserId:String(sender)};
  const env={ MAX_ANALYTICS_OWNER_ID:String(sender),MAX_TEST_RESET_USER_ID:String(sender),WEB_LOGIN_OWNER_MAX_ID:String(sender) };
  assert.equal(supportOwnerReady(db,settings,env),false); allowUser(local.id);
  assert.equal(supportOwnerReady(db,settings,env),true);
  assert.equal(supportOwnerReady(db,{...settings,maxFeedbackUserId:''},env),false);
  for(const key of Object.keys(env)) assert.equal(supportOwnerReady(db,settings,{...env,[key]:'9281'}),false);
  const old=process.env.SUPPORT_DRAFTS_DISABLED;
  process.env.SUPPORT_DRAFTS_DISABLED='true';
  try {
    const {caseId,id}=await a.submit({},async()=>{throw Error('offline');});
    assert.equal(supportCard(db,caseId).draft,null);
    assert.equal(supportCard(db,caseId).messages[0].ownerNotifiedAt,null);
    const begin=Date.now();
    supportTick(db,{ready:false,drafts:false,now:begin});
    assert.equal(supportSummary(db,begin).routeReady,false);
    assert.equal(supportSummary(db,begin).undelivered,0);
    const late=supportSummary(db,begin+31*minute);
    assert.equal(late.undelivered,1); assert.ok(late.unassigned>=1); assert.equal(late.overdueDrafts,1); assert.ok(late.stale);
    assert.ok(!JSON.stringify(late).includes(String(a.sender.id)));
    assert.ok(!JSON.stringify(late).includes('Оплатил'));
    assignSupportCase(db,caseId);
    assert.equal(supportSummary(db,begin+31*minute).unassigned,late.unassigned-1);
    db.prepare('UPDATE feedback_messages SET next_attempt_at=0 WHERE id=?').run(id);
    const retried=[];
    await flushFeedback(async row=>retried.push(row.id)); assert.deepEqual(retried,[id]);
    assert.ok(supportCard(db,caseId).messages[0].ownerNotifiedAt);
    assert.equal(supportSummary(db).undelivered,0);
    supportTick(db,{ready:true});
    assert.ok(supportCard(db,caseId).draft);
    assert.equal(supportSummary(db).stale,false);
    const summary=spawnSync(process.execPath,['src/support-summary.js'],{encoding:'utf8'});
    assert.equal(summary.status,0,summary.stderr); assert.deepEqual(JSON.parse(summary.stdout),supportSummary(db));
  } finally { if(old===undefined)delete process.env.SUPPORT_DRAFTS_DISABLED; else process.env.SUPPORT_DRAFTS_DISABLED=old; }
});

test('verified website order has an isolated status, owner notification retries, approval is atomic and never sends to a chat',async()=>{
  const orderRef=randomUUID(), requestKey=randomUUID(), other=randomUUID();
  const data={source:'site',orderRef,requestKey,category:'menu_unavailable'};
  const {caseId,id}=await submitFeedback(null,{},data,async()=>{throw Error('offline')});
  assert.equal(getSiteSupportCase(other),null);
  assert.equal(getSiteSupportCase(orderRef).reply,undefined);
  await assert.rejects(submitFeedback(null,{},{...data,orderRef:other,caseId},assert.fail),{status:404});
  const twice=await submitFeedback(null,{},{...data,requestKey:randomUUID()},assert.fail);
  assert.equal(twice.caseId,caseId); assert.ok(twice.repeated);
  const notices=[];
  db.prepare('UPDATE support_incoming SET next_attempt_at=0 WHERE id=?').run(id);
  await flushFeedback(async row=>notices.push(row));
  assert.equal(notices.length,1); assert.equal(notices[0].source,'site');
  assert.ok(!JSON.stringify(notices[0]).includes(orderRef));
  assert.throws(()=>prepare(caseId),{status:409});
  const owner=operator({action:'take',caseId});
  assert.equal(owner.platform,'site'); assert.equal(owner.assignedTo,'owner');
  const approved=operator({action:'review',caseId,text:'Ответ на странице заказа'});
  assert.equal(approved.sender,siteSupportIdentity.sender);
  assert.equal(approved.recipient,owner.number);
  assert.equal(getSiteSupportCase(orderRef).reply,undefined);
  const noApproval=spawnSync(process.execPath,['src/support-operator.js'],{
    input:JSON.stringify({action:'approve',caseId,approved}),encoding:'utf8'});
  assert.notEqual(noApproval.status,0); assert.equal(getSiteSupportCase(orderRef).reply,undefined);
  const approvedResult=operator({action:'approve',caseId,ownerApproved:true,approved});
  assert.equal(approvedResult.status,'sent');
  assert.deepEqual(getSiteSupportCase(orderRef),{number:owner.number,caseId,status:'answered',reply:'Ответ на странице заказа'});
  assert.equal(getSiteSupportCase(other),null);
  assert.equal((await submitFeedback(null,{},data,assert.fail)).repeated,true);
  assert.equal(getSiteSupportCase(orderRef).status,'answered');
  const retry=await submitFeedback(null,{},{...data,requestKey:randomUUID()},async()=>{});
  assert.equal(retry.caseId,caseId); assert.equal(getSiteSupportCase(orderRef).status,'open');
});

test('payment state uses a unique verified binding, a visible week does not close a complaint, no compensation or contact to a silent buyer',async()=>{
  setupFulfillment(db,false);
  const first=customer(), silent=customer();
  const paid=new Date(now-15*minute).toISOString(), expiry=new Date(now+7200*minute).toISOString();
  const insert=(who,key)=>db.prepare(`INSERT INTO family_delivery_orders(key,user_id,platform,source,paid_at,claimed_at,expires_at)
    VALUES(?,?,'telegram','site',?,?,?)`).run(key,who.user.id,paid,paid,expiry);
  insert(first,'1111111111111111'); insert(silent,'2222222222222222');
  const sent=[];
  const ticket=await first.submit({},async message=>sent.push(message));
  assert.equal(sent.length,1); assert.ok(sent[0].draftText.includes('Оплату нашли'));
  assert.ok(fulfillmentCustomer(db,first.user.id).complaintAt);
  assert.equal(fulfillmentCustomer(db,silent.user.id).complaintAt,null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM support_cases WHERE user_id=?').get(silent.user.id).n,0);
  const {caseId}=ticket, oldReview=prepare(caseId,{purchaseFor:supportPurchase});
  const shown=new Date().toISOString();
  db.prepare('UPDATE family_delivery_orders SET visible_at=?').run(shown);
  const viewed=supportCard(db,caseId,{purchaseFor:supportPurchase});
  assert.equal(viewed.visibleAt,shown); assert.equal(viewed.confirmedAt,null); assert.equal(viewed.state,'open');
  await assert.rejects(sendReply(oldReview,{purchaseFor:supportPurchase}),{status:409});
  insert(first,'3333333333333333');
  const ambiguous=supportCard(db,caseId,{purchaseFor:supportPurchase});
  assert.equal(ambiguous.purchase,null); assert.ok(!ambiguous.draft.includes('Оплату нашли'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_delivery_orders WHERE expires_at<>?').get(expiry).n,0);
});

test('network state has an age limit and exposes counts only',()=>{
  const state={checkedAt:new Date(now).toISOString(),targets:{'Вход в MAX':{routes:{
    a:{down:false,lastCheckedAt:now},b:{down:true,lastCheckedAt:now},c:{down:true,lastCheckedAt:now-6*minute}
  }}}};
  assert.deepEqual(supportNetwork(state,now).targets['Вход в MAX'],{sampled:2,down:1,unknown:1});
  assert.equal(supportNetwork(state,now+6*minute),null);
  assert.equal(supportNetwork(null,now),null);
});

test('unified read-only queue includes chat and site, keeps MAX outage explicit and rejects unexpected data',async()=>{
  const {readSupportInbox}=await import('../src/support-inbox.js');
  const {mergedSupportQueue}=await import('../scripts/support-queue.js');
  const primary=readSupportInbox(file,'telegram');
  const max={max:{total:1,stale:false,routeReady:true,rows:[{number:'A0B1C2D3E4',priority:0,category:'paid_no_access',
    state:'open',assigned:0,drafted:1,checkHistory:0,dueAt:now-600000,unexpected:'private data'}]}};
  const merged=mergedSupportQueue(primary,max);
  assert.ok(merged.rows.some(row=>row.platform==='site')); assert.ok(merged.rows.some(row=>row.platform==='telegram'));
  assert.equal(merged.rows[0].number,'A0B1C2D3E4'); assert.equal(merged.rows[0].overdue,true);
  assert.ok(!JSON.stringify(merged).includes('private data')); assert.ok(!JSON.stringify(merged).includes('Одно имя'));
  const missing=mergedSupportQueue(primary,null);
  assert.equal(missing.channels.max,null); assert.ok(missing.channels.telegram.total>0);
  assert.equal(mergedSupportQueue(null,max).channels.telegram,null);
  const number=primary.site.rows[0].number;
  assert.equal(operator({action:'view',number}).number,number);
  max.max.rows[0].number='private data';
  assert.equal(mergedSupportQueue(primary,max).channels.max,null);
  const absent=file+'.absent';
  const display=spawnSync(process.execPath,['scripts/support-queue.js','--local',file,absent],{ encoding:'utf8' });
  assert.equal(display.status,1); assert.match(display.stdout,/MAX — нет данных/); assert.ok(!fs.existsSync(absent));
});

test('response report counts human answers separately from notifications and explicit confirmation, excludes internal accounts',async()=>{
  const { supportResponseReport } = await import('../src/support-metrics.js');
  const { analyticsExcludedIds } = await import('../src/analytics-exclusions.js');
  const baseline=supportResponseReport(db).telegram, a=customer();
  const ticket=await a.submit();
  const staff={id:analyticsExcludedIds[0],first_name:'Команда'};
  await submitFeedback(upsertTelegramUser(staff).id,staff,{source:'chat',category:'other',message:'Служебное',requestKey:randomUUID()},async()=>{});
  const before=supportResponseReport(db).telegram;
  assert.equal(before.cases,baseline.cases+1);
  assert.equal(before.answered,baseline.answered);
  const approved=prepare(ticket.caseId);
  await sendReply(approved,{send:async()=>123});
  const after=supportResponseReport(db).telegram;
  assert.equal(after.answered,before.answered+1);
  assert.equal(after.customerConfirmed,before.customerConfirmed);
  assert.ok(after.firstReplyAvgMs>=0);
  await a.submit({caseId:ticket.caseId,category:'other',message:'Теперь всё работает.'});
  assert.equal(supportCard(db,ticket.caseId).state,'open');
  confirmSupportResult(db,ticket.caseId,true);
  const report=operator({action:'report'});
  assert.equal(report.telegram.customerConfirmed,before.customerConfirmed+1);
  assert.ok(!JSON.stringify(report).includes(ticket.number));
});

test('chat and site return saved numbers before slow owner delivery, including parallel retries',async()=>{
  for (const source of ['chat','site']) {
    const a=customer(), orderRef=randomUUID(), requestKey=randomUUID(), sent=[];
    const input={source,orderRef,requestKey,category:'menu_unavailable',deferDelivery:true};
    const gate=Promise.withResolvers();
    const notify=async row=>{sent.push(row.id);await gate.promise;};
    const save=()=>source==='site'?submitFeedback(null,{},input,notify):a.submit(input,notify);
    let result,duplicate;
    const pending=save().then(saved=>{result=saved;});
    const again=save().then(saved=>{duplicate=saved;});
    const flush=flushFeedback(notify);
    try {
      await new Promise(resolve=>setImmediate(resolve));
      assert.ok(result?.number); assert.equal(result.delivered,false);
      assert.equal(duplicate.caseId,result.caseId); assert.equal(duplicate.repeated,true);
      const stored=source==='site'?getSiteSupportCase(orderRef):getChatSupportCase(a.user.id,a.sender.id,result.caseId);
      assert.equal(stored.number,result.number);
      assert.equal(supportCard(db,result.caseId).messages[0].ownerNotifiedAt,null);
      assert.deepEqual(sent,[result.id]);
    } finally { gate.resolve(); await Promise.all([pending,again,flush]); }
    assert.ok(supportCard(db,result.caseId).messages[0].ownerNotifiedAt);
    assert.deepEqual(sent,[result.id]);
  }
});

test('owner refusal cannot poison the customer update, backoff remains durable and legacy form still waits',async()=>{
  const { withMaxDelivery, MaxApiError, rememberMaxError }=await import('../src/max-api-error.js');
  const a=customer();
  const result=await withMaxDelivery(()=>a.submit({deferDelivery:true},async()=>{
    throw rememberMaxError(new MaxApiError(403));
  }));
  await new Promise(resolve=>setImmediate(resolve));
  const pending=db.prepare('SELECT * FROM feedback_messages WHERE id=?').get(result.id);
  assert.equal(pending.delivered_at,null); assert.equal(pending.attempts,1); assert.ok(pending.next_attempt_at>Date.now());
  db.prepare('UPDATE feedback_messages SET next_attempt_at=0 WHERE id=?').run(result.id);
  await flushFeedback(async()=>{});
  assert.ok(supportCard(db,result.caseId).messages[0].ownerNotifiedAt);
  const gate=Promise.withResolvers(); let saved;
  const legacy=customer().submit({source:'app',deferDelivery:true},()=>gate.promise).then(reply=>{saved=reply;});
  try { await new Promise(resolve=>setImmediate(resolve)); assert.equal(saved,undefined); }
  finally { gate.resolve(); await legacy; }
  assert.equal(saved.delivered,true);
});

test('an old support reply cannot mark a renewed subscription, including a ticket predating its first scan',async t=>{
  const {syncLocalFulfillment}=await import('../src/family-fulfillment.js');
  const at=n=>now+n*minute, iso=n=>new Date(at(n)).toISOString();
  t.mock.timers.enable({apis:['Date'],now:at(0)});
  setupFulfillment(db,false);
  const known=customer(), deferred=customer(), beforeScan=customer();
  const order=(person,key,from,to)=>db.prepare(`INSERT INTO family_delivery_orders
    (key,user_id,platform,source,paid_at,claimed_at,expires_at) VALUES(?,?,'telegram','site',?,?,?)`)
    .run(key,person.user.id,iso(from),iso(from),iso(to));
  const complaint=key=>db.prepare('SELECT complaint_at AS stamp FROM family_delivery_orders WHERE key=?').get(key).stamp;
  const bound=id=>JSON.parse(db.prepare('SELECT purchase_json FROM support_cases WHERE id=?').get(id).purchase_json || 'null')?.key;
  const answer=async ticket=>{
    const preview=prepare(ticket.caseId,{purchaseFor:supportPurchase});
    assert.equal((await sendReply(preview,{purchaseFor:supportPurchase,send:async()=>123})).status,'sent');
  };
  order(known,'aa00000000000001',-5,10);
  // No complaint on A yet. The initial question pre-dated the failure.
  const ticket=await known.submit({category:'other',message:'Вопрос по меню'});
  assert.equal(bound(ticket.caseId),'aa00000000000001');
  await answer(ticket);
  const waiting=await deferred.submit();
  const delayed=await beforeScan.submit();
  await answer(waiting);
  assert.equal(bound(waiting.caseId),undefined);
  t.mock.timers.tick(minute);
  await beforeScan.submit({caseId:delayed.caseId,category:'other',message:'Дополнение'});
  order(deferred,'aa00000000000002',-5,10);
  order(beforeScan,'aa00000000000003',-5,10);
  syncLocalFulfillment(db,iso(1));
  assert.equal(complaint('aa00000000000002'),iso(0));
  assert.equal(complaint('aa00000000000003'),iso(0));
  assert.equal(supportCard(db,waiting.caseId,{purchaseFor:supportPurchase}).purchase.key,'aa00000000000002');
  t.mock.timers.tick(12*minute);
  order(known,'bb00000000000001',11,80);
  order(deferred,'bb00000000000002',11,80);
  assert.equal(supportCard(db,waiting.caseId,{purchaseFor:supportPurchase}).purchase,null);
  for(const [person,old] of [[known,ticket],[deferred,waiting]]){
    const again=await person.submit({caseId:old.caseId,category:'menu_unavailable'});
    assert.equal(again.caseId,old.caseId);
    assert.equal(supportCard(db,old.caseId,{purchaseFor:supportPurchase}).purchase,null);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM family_delivery_issues WHERE kind='complaint' AND user_id=?").get(person.user.id).n,0);
  }
  syncLocalFulfillment(db,iso(13));
  assert.equal(bound(ticket.caseId),'aa00000000000001');
  assert.equal(complaint('aa00000000000001'),null);
  assert.equal(complaint('aa00000000000002'),iso(0));
  assert.equal(complaint('bb00000000000001'),null);
  assert.equal(complaint('bb00000000000002'),null);
  // A new complaint about the newly paid order still works independently.
  const fresh=await known.submit();
  assert.notEqual(fresh.caseId,ticket.caseId);
  assert.equal(bound(fresh.caseId),'bb00000000000001');
  assert.equal(complaint('bb00000000000001'),iso(13));
});
