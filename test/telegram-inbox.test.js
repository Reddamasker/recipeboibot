import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-inbox-'));
process.env.DATABASE_PATH = path.join(dir,'bot.sqlite');
process.env.BOT_PLATFORM = 'telegram';
process.env.TELEGRAM_BOT_TOKEN = '123:fixture';
process.env.TELEGRAM_POLLING = 'false';
process.env.LEGACY_RECIPE_FLOWS_ENABLED = 'false';
process.env.APP_URL = 'https://recipes.example.test';
const { db, upsertTelegramUser, allowUser, setPendingIntent, getPendingIntent } = await import('../src/db.js');
const { handleChatUpdate } = await import('../src/telegram.js');
const { recordTelegramBatch, recoverTelegramInbox, drainTelegramInbox, telegramWorkflowCall } = await import('../src/telegram-inbox.js');
const row = id => db.prepare('SELECT * FROM processed_updates WHERE update_id=?').get(String(id));
const msg = (id, dialog = 81) => ({ update_id:id, message:{ message_id:id, chat:{id:dialog,type:'private'}, from:{id:dialog}, text:'private input', location:{latitude:99} } });
recoverTelegramInbox();
test.after(() => { db.close(); fs.rmSync(dir,{recursive:true,force:true}); });

test('batch commits before acknowledgement; deduplication, per-dialog order and bounded retry survive reopen', async () => {
  assert.throws(() => recordTelegramBatch([msg(1), msg(-1)]));
  assert.equal(row(1), undefined);
  assert.equal(recordTelegramBatch([msg(1),msg(2),msg(3,99)]), 4);
  assert.doesNotMatch(row(1).body,/latitude|location/);
  let at = 0, recovering = false;
  const seen = [];
  const drain = () => drainTelegramInbox(update => {
    seen.push(update.update_id);
    if (update.update_id === 1 && !recovering) throw Object.assign(Error('private'),{code:'ETIMEDOUT'});
  },{now:()=>at});
  await drain();
  assert.deepEqual(seen,[1,3]);
  recordTelegramBatch([msg(1),msg(3,99)]);
  recoverTelegramInbox(); recovering = true; at = 3000;
  await drain();
  assert.deepEqual(seen,[1,3,1,2]);
  assert.equal(row(1).status,'done'); assert.equal(row(1).body,null); assert.equal(row(1).dialog,null);
  recordTelegramBatch([msg(4)]);
  for (let n=0;n<6;n++) {
    await drainTelegramInbox(() => { throw Object.assign(Error('private'),{code:'ETIMEDOUT'}); },{now:()=>at});
    at += 100000;
  }
  assert.equal(row(4).reason,'retry_limit'); assert.equal(row(4).attempts,4); assert.equal(row(4).body,null);
});

test('queued events survive process death; a committed recipe is kept once and an interrupted handler is diagnosed', async () => {
  const script = `
    const {db,createRecipe,upsertTelegramUser} = await import('./src/db.js');
    const {recordTelegramBatch,recoverTelegramInbox,drainTelegramInbox} = await import('./src/telegram-inbox.js');
    const account=upsertTelegramUser({id:82});
    recoverTelegramInbox();
    recordTelegramBatch(${JSON.stringify([msg(10,82),msg(11,82)])});
    await drainTelegramInbox(() => {
      createRecipe(account.id,{title:'Crash fixture',status:'ready',ingredients:[],steps:[]});
      process.exit(19);
    });`;
  const child = spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8'});
  assert.equal(child.status,19,child.stderr);
  assert.equal(row(10).status,'processing');
  recoverTelegramInbox();
  const ids = []; await drainTelegramInbox(update => ids.push(update.update_id));
  assert.deepEqual(ids,[11]);
  recordTelegramBatch([msg(10,82)]); await drainTelegramInbox(update => ids.push(update.update_id));
  assert.deepEqual(ids,[11]);
  assert.equal(row(10).reason,'interrupted_after_effect'); assert.equal(row(10).body,null);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM recipes WHERE title='Crash fixture'").get().n,1);
});

test('button action and outgoing message are not replayed after lost send response; next update still works', async () => {
  const user = upsertTelegramUser({id:83}); allowUser(user.id);
  const choice='12345678-1000-4000-8000-0123456789ab';
  setPendingIntent(user.id,{kind:'recipe-save',dishChoice:{id:choice,query:'суп'}});
  const update = {update_id:20,callback_query:{id:'cb',from:{id:83},data:'dish:add:'+choice,message:{chat:{type:'private',id:83},message_id:123,text:'unneeded'}}};
  const real=global.fetch, methods=[];
  try {
    global.fetch=async url=>{
      const method = new URL(url).pathname.split('/').at(-1); methods.push(method);
      if (method === 'sendMessage') throw Object.assign(Error('lost after acceptance'),{cause:{code:'ECONNRESET'}});
      return Response.json({ok:true,result:true});
    };
    recordTelegramBatch([update,update]);
    await drainTelegramInbox(handleChatUpdate);
    assert.equal(getPendingIntent(user.id).ownRecipe,true);
    assert.equal(row(20).reason,'delivery_unknown'); assert.equal(row(20).body,null);
    recordTelegramBatch([update]); recoverTelegramInbox(); await drainTelegramInbox(handleChatUpdate);
    assert.deepEqual(methods,['answerCallbackQuery','sendMessage']);
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT detail_json FROM product_events').all()),/private input|unneeded/);
  } finally { global.fetch=real; }
});

test('safe Telegram API retry repeats only the rejected call; forbidden and ambiguous fallback are terminal',async()=>{
  recordTelegramBatch([msg(21),msg(22),msg(23)]);
  const calls = new Map(), actions = [];
  await drainTelegramInbox(async update=>{
    const id=update.update_id; actions.push(id);
    const send = () => telegramWorkflowCall('sendMessage', async ()=>{
      calls.set(id,(calls.get(id)||0)+1);
      if (id===21 && calls.get(id)===1) throw Object.assign(Error(),{telegramStatus:429,retryAfter:1});
      if (id===22) throw Object.assign(Error(),{telegramStatus:403});
      if (id===23) throw Error('private upstream text');
      return {message_id:1};
    }, async()=>{});
    if (id===23) { await send().catch(()=>{}); await send().catch(()=>{}); }
    else await send();
  });
  assert.deepEqual(actions,[21,22,23]);
  assert.deepEqual([...calls.values()],[2,1,1]);
  assert.equal(row(21).status,'done'); assert.equal(row(22).reason,'platform_rejected');
  assert.equal(row(23).reason,'delivery_unknown');
});

test('normal poller persists a whole batch before acknowledging its offset while the first handler is awaiting Telegram', async () => {
  const {startTelegramPolling,stopTelegramPolling}=await import('../src/telegram.js');
  const real=global.fetch;
  let finishSend, ack, polls=0, inflight=false;
  const sending=new Promise(resolve=>{finishSend=resolve});
  const firstSend=new Promise(resolve=>{ack=resolve});
  global.fetch=async (url,options)=>{
    const method=new URL(url).pathname.split('/').at(-1);
    if (method==='getUpdates') {
      if (++polls===1) return Response.json({ok:true,result:[31,32].map(id=>({
        ...msg(id,86),message:{...msg(id,86).message,text:'/feedback'}
      }))});
      await firstSend;
      assert.equal(JSON.parse(options.body).offset,33);
      assert.equal(row(31).status,'processing');
      assert.equal(row(32).status,'queued');
      stopTelegramPolling(); finishSend();
      return Response.json({ok:true,result:[]});
    }
    if (method==='sendMessage' && !inflight) { inflight=true; ack(); await sending; }
    return Response.json({ok:true,result:{message_id:123}});
  };
  try { await startTelegramPolling(); }
  finally { global.fetch=real; stopTelegramPolling(); }
  assert.equal(row(31).status,'done');
  const ids=[]; recoverTelegramInbox(); await drainTelegramInbox(update=>ids.push(update.update_id));
  assert.deepEqual(ids,[32]);
});
