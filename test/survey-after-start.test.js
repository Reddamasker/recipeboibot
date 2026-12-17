import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function exercise(platform, dbPath) {
  const max = platform === 'max';
  Object.assign(process.env, {
    DATABASE_PATH:dbPath, TEST_CONTOUR:'false', BOT_PLATFORM:platform, TELEGRAM_POLLING:'true',
    TELEGRAM_BOT_TOKEN:'offline', MAX_BOT_TOKEN:'offline', MAX_BOT_USERNAME:'id500912857935_bot',
    APP_URL:'https://example.test', DASHBOARD_PREVIEW:'false', LEGACY_RECIPE_FLOWS_ENABLED:'false'
  });
  const messages = new Map(), attempts = [];
  let mid = 1;
  globalThis.fetch = async (input,opts) => {
    const url = new URL(input);
    const body = JSON.parse(opts.body || '{}');
    if (max) {
      assert.equal(url.pathname,'/messages');
      const user = url.searchParams.get('user_id');
      return Response.json({message:{ recipient:{chat_type:'dialog',chat_id:'chat'+user},body:{text:body.text,mid:'m'+(++mid)} }});
    }
    assert.ok(url.pathname.endsWith('/sendMessage'));
    return Response.json({ok:true,result:{ chat:{id:Number(body.chat_id),type:'private'},message_id:++mid }});
  };
  const { handleChatUpdate: currentChat } = await import('./src/telegram.js');
  const { db, upsertTelegramUser, getUserByTelegramId, allowUser, createRecipe } = await import('./src/db.js');
  const { registerSurveyStart, runSurveyCycle, startSurveyScheduler, stopSurveyScheduler, surveySince } = await import('./src/survey-after-start.js');
  const { handlePilot } = await import('./src/survey-pilot.js');
  const { pilotReport, validMaxPilot } = await import('./src/survey-report.js');
  const { getSubscriptionAccess } = await import('./src/subscriptions.js');
  const { normalizeMaxUpdate } = await import('./src/max-events.js');
  const me = async () => ({is_bot:true,username:max?'id500912857935_bot':'Recipeboibot'});
  const target = n => max?'max:'+n:String(n);
  const user = n => getUserByTelegramId(target(n));
  // Reconstruct a pre-migration start. The live chat no longer enrols anyone in this survey.
  async function handleChatUpdate(update) {
    const msg=update.message;
    if (msg) registerSurveyStart(upsertTelegramUser(msg.from),msg);
    return currentChat(update);
  }
  const pending = n => db.prepare('SELECT * FROM survey_after_start WHERE user_id=?').get(user(n).id);
  const day = 86400000;
  async function send(method,body) {
    if (method === 'answerCallbackQuery') return true;
    const chat = {type:'private',id:body.chat_id};
    if (method === 'sendMessage' && body.text.includes('как минимум')) {
      attempts.push(chat.id);
      if (chat.id===target(404)) throw Object.assign(Error('forbidden'),{status:403});
      if (chat.id===target(405)) throw Error('timeout');
    }
    const result = {...body,chat,message_id:body.message_id||(max ? 'm'+ ++mid : ++mid)};
    if (body.reply_markup?.inline_keyboard) messages.set(chat.id,result);
    return result;
  }
  assert.equal(surveySince(),null);
  startSurveyScheduler(send,me);
  await stopSurveyScheduler();
  const since = surveySince();
  assert.ok(Number.isInteger(since));
  const start = Math.ceil((since+2000)/1000)*1000;
  const event = (n,time=start,payload='') => max
    ? normalizeMaxUpdate({update_type:'bot_started',timestamp:time,chat_id:'chat'+n,user:{user_id:n},payload})
    : {message:{from:{id:n},chat:{id:n,type:'private'},date:time/1000,text:'/start'+(payload?' '+payload:'')}};
  const realNow = Date.now;
  Date.now = () => start;
  upsertTelegramUser({id:target(401)});
  assert.equal(pending(401),undefined);
  await handleChatUpdate(event(401));
  const expected = start+day;
  assert.equal(pending(401).due,expected);
  await handleChatUpdate(event(401,start+3600000));
  assert.equal(pending(401).due,expected);
  await handleChatUpdate(event(402,start,'save'));
  createRecipe(user(402).id,{title:'Already saved',status:'ready'});
  for (const n of [403,404,405,406]) await handleChatUpdate(event(n));
  db.prepare("INSERT INTO trial_reminder_members(user_id,created_at,trial_started_at,next_due_at,stop_reason) VALUES(?,?,?,?,'opt_out')")
    .run(user(403).id,'now','now','now');
  db.prepare("UPDATE users SET is_allowed=0 WHERE id=?").run(user(406).id);
  const old = upsertTelegramUser({id:target(407)});
  allowUser(old.id);
  await handleChatUpdate(event(407));
  assert.equal(pending(407),undefined);
  for (const n of [408,409,410,411,max?464796559:6971956699]) {
    const u = upsertTelegramUser({id:target(n)});
    const m = event(n,n===408?start-day:start).message;
    if (n===409) m.chat.type='group';
    if (n===410) m.text='/menu';
    if (n===411) db.prepare("INSERT INTO survey_pilot(user_id,cohort,state,status) VALUES(?,'empty','{}','failed')").run(u.id);
    registerSurveyStart(u,m,start);
    assert.equal(pending(n),undefined);
  }
  const report = () => pilotReport(expected+1000,'auto');
  assert.equal(report().waiting,6);
  startSurveyScheduler(send,me);
  await stopSurveyScheduler();
  assert.equal(surveySince(),since);
  await runSurveyCycle(send,me,()=>expected-1);
  assert.equal(attempts.length,0);
  await assert.rejects(runSurveyCycle(send,async()=>({is_bot:true,username:'wrong'}),()=>expected));
  assert.equal(attempts.length,0);
  await Promise.all([runSurveyCycle(send,me,()=>expected),runSurveyCycle(send,me,()=>expected)]);
  await runSurveyCycle(send,me,()=>expected+1000);
  await runSurveyCycle(send,me,()=>expected+day);
  assert.deepEqual(attempts.sort(),[401,402,404,405].map(target).sort());
  assert.equal(pending(401).sent,expected);
  assert.equal(pending(402).cohort,'saved');
  assert.equal(pending(403).status,'skipped');
  assert.equal(pending(404).delivery_code,403);
  assert.equal(pending(405).status,'unknown');
  assert.equal(pending(406).status,'skipped');
  assert.equal(report().waiting,0);
  assert.equal(report().empty.sent,1);
  assert.equal(report().saved.sent,1);
  assert.equal(report().empty.skipped,2);
  assert.equal(pilotReport(),null);
  const tap = async (n,action) => {
    const message = messages.get(target(n));
    const data = message.reply_markup.inline_keyboard.flat().find(b=>b.callback_data?.endsWith(':'+action)).callback_data;
    const update={callback_query:{id:'cb',from:{id:target(n)},message,data}};
    assert.equal(await handlePilot(update,send,null,expected+1000),true);
    return update;
  };
  assert.match(messages.get(target(401)).text,/7 дней полного доступа/);
  await tap(401,'no');
  assert.equal(report().empty.declined,1);
  for (const action of ['yes','save','web','error','write']) await tap(402,action);
  const msg={message:{from:{id:target(402)},chat:{id:target(402),type:'private'},text:'private words'}};
  assert.ok(await handlePilot(msg,send,null,expected+1000));
  await tap(402,'submit');
  const activation=await tap(402,'activate');
  const before = getSubscriptionAccess(user(402).id,new Date(expected+1000));
  assert.ok(before.active && Date.parse(before.expiresAt)>=expected+28*day);
  await handlePilot(activation,send,null,expected+1500);
  assert.equal(getSubscriptionAccess(user(402).id,new Date(expected+1500)).expiresAt,before.expiresAt);
  assert.equal(report().saved.activated,1);
  assert.equal(report().saved.comments,1);
  assert.equal(report().saved.sources.web,1);
  assert.doesNotMatch(JSON.stringify(report()),/private words|user_id|nonce/);
  if (max) {
    assert.equal(validMaxPilot(report(),'auto'),true);
    assert.equal(validMaxPilot(report(),2),false);
    assert.equal(validMaxPilot({...report(),waiting:-1},'auto'),false);
    assert.equal(validMaxPilot({...report(),extra:'x'},'auto'),false);
  }
  db.prepare('DELETE FROM users WHERE id=?').run(user(402).id);
  assert.equal(db.prepare('SELECT count(*) n FROM survey_after_start_notes').get().n,0);
  Date.now=realNow;
  db.close();
}

for (const platform of ['telegram','max']) test('automatic first-start survey after exactly one day · '+platform,()=>{
  const dir=mkdtempSync(join(tmpdir(),'survey-start-'+platform+'-'));
  try {
    const script='import assert from "node:assert/strict";\nawait ('+exercise.toString()+')('+JSON.stringify(platform)+','+JSON.stringify(join(dir,'db.sqlite'))+');';
    const result=spawnSync(process.execPath,['--input-type=module'],{input:script,encoding:'utf8',timeout:30000});
    assert.equal(result.status,0,result.stderr||result.stdout);
  } finally { rmSync(dir,{force:true,recursive:true}); }
});
