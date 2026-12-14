import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'queue-budget-'));
Object.assign(process.env,{DATABASE_PATH:path.join(dir,'recipes.sqlite'),BOT_PLATFORM:'telegram',TELEGRAM_POLLING:'false',APP_URL:'https://recipes.example.test'});
const {db,allowUser,upsertTelegramUser,createRecipe,listImportJobs,recordAiAttempt,deleteUserData}=await import('../src/db.js');
const {startTrial}=await import('../src/subscriptions.js');
const {handleChatUpdate,deliverQueuedImport}=await import('../src/telegram.js');
const {enqueueImport,runImportAttempt,runImportNotice,recoverImportQueue,changeImport}=await import('../src/import-queue.js');
const {recordTelegramBatch,drainTelegramInbox,recoverTelegramInbox}=await import('../src/telegram-inbox.js');
const {downloaderRetries}=await import('../src/import-attempt-context.js');
const from={id:123491,first_name:'QA'}, chat={id:from.id,type:'private'};
const owner=upsertTelegramUser(from); allowUser(owner.id);startTrial(owner.id);
const update=(id,text,actor=from)=>({update_id:id,message:{message_id:id,chat:{...chat,id:actor.id},from:actor,text}});
const sent=[];
test.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});

test('transport replay, blocked import, bounded retries, restart and delivery-only fallback',async t=>{
  let fallback=false;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const body=JSON.parse(options.body);sent.push(body);
    if(fallback && body.reply_parameters)return Response.json({ok:false,error_code:400,description:'message to be replied not found'});
    return Response.json({ok:true,result:{message_id:sent.length}});
  });
  const slow=update(120,'https://youtu.be/abcd1234XYZ https://example.com/another-recipe');
  recoverTelegramInbox();
  recordTelegramBatch([slow,slow]);await drainTelegramInbox(handleChatUpdate);
  assert.equal(listImportJobs(owner.id).length,2);
  while(await runImportNotice(deliverQueuedImport)) {}
  assert.equal(sent.filter(s=>s.reply_parameters?.message_id===120).length,2);
  let release,entered;
  const gate=new Promise(r=>release=r),start=new Promise(r=>entered=r);
  const started=performance.now();
  const running=runImportAttempt(async()=>{
    assert.equal(downloaderRetries(),'0');recordAiAttempt();entered();await gate;
    throw Object.assign(new Error('offline'),{status:503});
  });
  await start;
  assert.equal(await runImportAttempt(()=>assert.fail()),false);
  const other={id:123492,first_name:'QA'};allowUser(upsertTelegramUser(other).id);
  const quick=performance.now();
  recordTelegramBatch([slow,update(121,'/help'),update(122,'/help',other)]);
  await drainTelegramInbox(handleChatUpdate);
  const quickMs=performance.now()-quick;
  assert.equal(db.prepare("SELECT count(*) n FROM processed_updates WHERE status='done' AND update_id IN (121,122)").get().n,2);
  await new Promise(resolve=>setTimeout(resolve,300));release();await running;
  t.diagnostic('Two /help messages completed in '+quickMs.toFixed(1)+' ms during a '+(performance.now()-started).toFixed(1)+' ms held import.');
  const failed=listImportJobs(owner.id).find(j=>j.status==='retry_wait');
  assert.equal(failed.attempts,1);
  // Finish the other source independently.
  await runImportAttempt(async job=>({recipe:createRecipe(job.user_id,{title:'Второй рецепт',sourceKey:job.source_key,status:'ready'})}));
  let due=failed.nextAttemptAt;
  const outage=async()=>{recordAiAttempt();throw Object.assign(new Error('offline'),{status:503});};
  let attempts=1;
  for(let n=2;n<=5;n++){
    assert.equal(await runImportAttempt(outage,due-1),false);
    assert.equal(await runImportAttempt(outage,due),true);attempts++;
    const job=listImportJobs(owner.id)[0];assert.equal(job.attempts,n);
    if(n<5){assert.equal(job.status,'retry_wait');assert.ok(job.nextAttemptAt>due);due=job.nextAttemptAt;}
  }
  assert.equal(attempts,5);assert.equal(await runImportAttempt(outage,due+86400000),false);
  fallback=true;while(await runImportNotice(deliverQueuedImport)) {}
  assert.ok(sent.find(s=>!s.reply_parameters && s.text?.includes(failed.id.slice(0,8)) && s.reply_markup?.inline_keyboard?.[0][0].text==='Повторить'));
  const callback={id:'manual',from,message:{chat,message_id:390},data:'import:'+failed.id+':0'};
  await handleChatUpdate({callback_query:callback});await handleChatUpdate({callback_query:callback});
  assert.equal(listImportJobs(owner.id)[0].revision,1);
  // Simulate process death after the sixth reservation but before result commit.
  db.prepare('UPDATE import_queue SET running=1,attempts=attempts+1 WHERE job_id=?').run(failed.id);
  recoverImportQueue();recoverImportQueue();
  assert.equal(listImportJobs(owner.id)[0].status,'failed');
  assert.equal(await runImportAttempt(outage,due+86400000),false);
  assert.equal(changeImport(owner.id,failed.id,'retry',0),false);
  assert.equal(changeImport(owner.id,failed.id,'retry',1),true);
  await runImportAttempt(async job=>{recordAiAttempt();return {recipe:createRecipe(job.user_id,{title:'Первый рецепт',sourceKey:job.source_key,status:'ready'})};});
  const final=db.prepare('SELECT attempts,budget,material FROM import_queue WHERE job_id=?').get(failed.id);
  assert.equal(final.attempts,7);assert.equal(final.budget,7);assert.equal(final.material,null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_reservations').get().n,1);
  assert.equal(listImportJobs(owner.id).length,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recipes WHERE user_id=?').get(owner.id).n,2);
  assert.equal(db.prepare('SELECT attempts FROM processed_updates WHERE update_id=120').get().attempts,1);
  assert.equal(sent.filter(s=>s.text?.startsWith('Получено.')).length,2);
});

test('permanent errors, expired material and deletion are owner-scoped',async()=>{
  const text='Частный семейный рецепт для проверки очереди.';
  const job=enqueueImport(owner.id,{kind:'text',text});
  const other=upsertTelegramUser({id:123493,first_name:'QA'});
  assert.equal(Buffer.from(db.prepare('SELECT material FROM import_queue WHERE job_id=?').get(job.id).material).includes(Buffer.from(text)),false);
  await runImportAttempt(()=>{throw Object.assign(new Error('gone'),{code:'RECIPE_NOT_FOUND',status:422});});
  const row=listImportJobs(owner.id)[0];assert.equal(row.attempts,1);assert.equal(row.status,'failed');
  assert.equal(changeImport(other.id,job.id,'remove',0),false);
  db.prepare('UPDATE import_queue SET expires=? WHERE job_id=?').run(Date.now()-100,job.id);
  assert.equal(listImportJobs(owner.id)[0].canRetry,0);
  assert.equal(changeImport(owner.id,job.id,'retry',0),false);
  assert.equal(changeImport(owner.id,job.id,'remove',0),true);
  assert.equal(db.prepare('SELECT 1 FROM import_queue WHERE job_id=?').get(job.id),undefined);
  const next=enqueueImport(other.id,{kind:'text',text},{chat:123493,mid:300});
  deleteUserData(other.id);
  assert.equal(db.prepare('SELECT 1 FROM import_origins WHERE job_id=?').get(next.id),undefined);
  assert.equal(db.prepare('SELECT 1 FROM import_queue WHERE job_id=?').get(next.id),undefined);
});

test('MAX preserves dialog order across transport backoff and continues other dialogs',async()=>{
  const {createMaxStore}=await import('../src/max-store.js');
  const store=createMaxStore(db);
  const event=(chat,id)=>({update_type:'message_created',message:{recipient:{chat_id:chat},body:{mid:id,text:'/help'}}});
  const first=store.enqueue(event(100,'one')), next=store.enqueue(event(100,'two')), other=store.enqueue(event(200,'three'));
  assert.equal(store.claim().eventId,first.eventId);
  assert.equal(store.retry(first.eventId,1,{delayMs:60000}),true);
  assert.equal(store.enqueue(event(100,'one')).inserted,false);
  assert.equal(store.claim().eventId,other.eventId);store.complete(other.eventId);
  assert.equal(store.claim(),null);
  db.prepare('UPDATE max_inbox SET available_at=0 WHERE event_id=?').run(first.eventId);
  assert.equal(store.claim().eventId,first.eventId);store.complete(first.eventId);
  assert.equal(store.claim().eventId,next.eventId);store.complete(next.eventId);
  assert.equal(store.claim(),null);
});
