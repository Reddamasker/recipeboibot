import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const directory = mkdtempSync(join(tmpdir(), 'survey-preview-'));
Object.assign(process.env, {
  DATABASE_PATH: join(directory,'preview.sqlite'), BOT_PLATFORM: 'telegram', TEST_CONTOUR: 'true',
  TEST_BOT_USERNAME: 'recipeboi_test_bot', ANALYTICS_OWNER_ID: '6971956699',
  TELEGRAM_BOT_TOKEN: 'offline-only', TELEGRAM_POLLING: 'false', APP_URL: 'https://survey.example.test'
});
const { db, upsertTelegramUser, getPendingIntent, setPendingIntent } = await import('../src/db.js');
const { inviteOwnerSurvey, handleOwnerSurvey, ownerSurveyReport } = await import('../src/owner-survey.js');
const { sendOwnerSurveyPreview, handleChatUpdate } = await import('../src/telegram.js');
const { surveyGoals, surveySources, surveyResults } = await import('../src/survey-copy.js');
const { grantSubscription } = await import('../src/subscriptions.js');
test.after(() => { db.close(); rmSync(directory, { recursive:true, force:true }); });

const owner = {id: 6971956699, first_name: 'Тест'}, chat = {type:'private', id:owner.id};
const user = upsertTelegramUser(owner);
const app = 'https://survey.example.test/app?view=collection';
let mid = 1, panel, prompt, failEdit = false, calls = [];
async function telegram(method, body = {}) {
  calls.push({ method, body });
  if (method === 'getMe') return {is_bot:true, username:'recipeboi_test_bot'};
  if (method === 'answerCallbackQuery') return true;
  assert.equal(String(body.chat_id), String(owner.id));
  if (method === 'getChat') return chat;
  assert.ok(['sendMessage','editMessageText'].includes(method));
  if (failEdit && method === 'editMessageText') throw Error('unreachable');
  const message = { ...body, chat, message_id: body.message_id ?? ++mid, from: { username: 'recipeboi_test_bot' } };
  if (body.reply_markup?.force_reply) prompt = message;
  if (body.reply_markup?.inline_keyboard) {
    panel = message;
    for (const b of buttons()) if (b.callback_data) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
  }
  return message;
}
globalThis.fetch = async (url, opts) => Response.json({ok:true, result:await telegram(url.split('/').pop(),JSON.parse(opts.body))});
const buttons = () => panel.reply_markup.inline_keyboard.flat();
function callback(action) {
  const data = buttons().find(b => b.callback_data?.endsWith(':' + action))?.callback_data;
  assert.ok(data, 'Missing button ' + action);
  return { callback_query: { message:panel, from:owner, id:'cb', data } };
}
const click = (id, at) => handleOwnerSurvey(callback(id),telegram,app,at);
const reply = text => ({message:{from:owner,chat,message_id:++mid,text,reply_to_message:prompt}});
const count = table => db.prepare('select count(*) n from ' + table).get().n;
const state = () => JSON.parse(db.prepare('select state from owner_survey_preview order by seq desc limit 1').get().state);

test('one verified test invitation; foreign chats, forwarded buttons and other identities cannot drive it', async () => {
  await assert.rejects(inviteOwnerSurvey(async () => ({is_bot:true,username:'Recipeboibot'}),app),/identity/);
  await assert.rejects(inviteOwnerSurvey(async m => m==='getMe' ? telegram(m) : {type:'private',id:10},app),/mismatch/);
  assert.equal(await sendOwnerSurveyPreview(),panel.message_id);
  assert.match(panel.text,/команда бота «Твои рецепты»/);
  assert.match(panel.text,/Хочешь поучаствовать/);
  assert.match(panel.text,/👋/);
  assert.deepEqual(buttons().map(b=>b.text), ['✅ Да, участвую','Нет, спасибо']);
  assert.doesNotMatch(panel.text,/Никита|промокод|подар|бесплатно/i);
  await assert.rejects(sendOwnerSurveyPreview(),/already/);
  assert.equal(calls.filter(c=>c.method==='sendMessage').length,1);
  const foreign=callback('yes');
  foreign.callback_query.from={id:1};
  assert.equal(await handleOwnerSurvey(foreign,telegram,app),false);
  const group=structuredClone(callback('yes'));
  group.callback_query.message.chat.type='group';
  assert.equal(await handleOwnerSurvey(group,telegram,app),false);
  const fake=structuredClone(callback('yes'));
  fake.callback_query.message.message_id++;
  await handleOwnerSurvey(fake,telegram,app);
  assert.equal(state().step,'consent');
});

test('refusal ends the survey with no questions, text capture or gift; stale consent is inert',async()=>{
  const yes=callback('yes');
  const forged=structuredClone(yes);
  forged.callback_query.data=forged.callback_query.data.replace(/:yes$/,':save');
  await handleChatUpdate(forged);
  assert.equal(state().step,'consent');
  await handleChatUpdate(callback('no'));
  assert.equal(state().step,'declined');
  assert.match(panel.text,/Опрос закрыт/);
  assert.equal(buttons().length,0);
  assert.equal(state().goal,undefined);
  assert.equal(state().accepted,undefined);
  await handleChatUpdate(yes);
  assert.equal(state().step,'declined');
  assert.equal(await handleOwnerSurvey({message:{chat,from:owner,text:'борщ'}},telegram,app),false);
  assert.equal(ownerSurveyReport().declined,1);
  assert.equal(ownerSurveyReport().answered,0);
  assert.equal(ownerSurveyReport().activated,0);
  assert.equal(count('owner_survey_notes'),0);
  await handleChatUpdate({message:{from:owner,chat,text:'/survey'}});
  assert.equal(state().step,'consent');
});

test('real update handler takes a comment, rejects stale input and simulates a month without touching recipes, quota or billing', async () => {
  setPendingIntent(user.id,{kind:'recipe-save'});
  const before = ['product_events','recipes','import_jobs','ai_reservations','user_subscriptions','promo_redemptions','payment_orders'].map(count);
  const first = callback('yes');
  await handleChatUpdate(first);
  await handleChatUpdate(first);
  assert.match(panel.text,/1 из 2/);
  await handleChatUpdate(callback('save'));
  assert.match(panel.text,/сохранить рецепт/);
  await handleChatUpdate(callback('screenshot'));
  assert.equal(state().source,'screenshot');
  assert.match(panel.text,/2 из 2/);
  await handleChatUpdate(callback('wrong'));
  assert.match(panel.text,/возникла сложность/);
  await handleChatUpdate(callback('write'));
  assert.ok(prompt.reply_markup.force_reply);
  await handleChatUpdate(reply('x'.repeat(3001)));
  assert.equal(state().step,'comment');
  const feedback=reply('Не увидел шаги <b>текст</b>');
  await handleChatUpdate(feedback);
  assert.equal(state().step,'review');
  await handleChatUpdate(callback('submit'));
  assert.match(panel.text,/месяц полного доступа/);
  assert.equal(buttons().find(b=>b.web_app).web_app.url,app);
  const activate=callback('activate');
  await handleChatUpdate(activate);
  const expires=state().expires;
  await handleChatUpdate(activate);
  await handleChatUpdate(feedback);
  assert.equal(state().expires,expires);
  assert.match(panel.text,/тестовом режиме/);
  assert.equal(ownerSurveyReport().activated,1);
  assert.equal(getPendingIntent(user.id).kind,'recipe-save');
  assert.deepEqual(['product_events','recipes','import_jobs','ai_reservations','user_subscriptions','promo_redemptions','payment_orders'].map(count),before);
  assert.equal(db.prepare('SELECT body FROM owner_survey_notes').get().body,feedback.message.text);
  assert.doesNotMatch(JSON.stringify([state(),ownerSurveyReport()]),/Не увидел/);
});

test('one short questionnaire, every source and outcome, back, skip, retry and simulated gifts', async () => {
  await click('restart');
  assert.equal(state().step,'consent');
  await click('yes');
  failEdit = true;
  await click('find');
  failEdit = false;
  assert.equal(state().step,'goal');
  assert.equal(ownerSurveyReport().failures,1);
  await click('save');
  assert.equal(state().step,'source');
  assert.deepEqual(surveySources.map(([id])=>id),['social','web','screenshot','paper','other']);
  assert.match(JSON.stringify(buttons()),/С сайта.*Со скриншота.*С бумажной страницы/);
  await click('paper');
  await click('back');
  assert.equal(state().step,'source');
  assert.equal(state().source,undefined);
  await click('back');
  assert.equal(state().step,'goal');
  assert.equal(state().goal,undefined);
  assert.equal(surveyGoals.length,5);
  assert.equal(surveyResults.length,5);
  const routes=surveyGoals.flatMap(([goal])=>goal==='save'?surveySources.map(([source])=>[goal,source]):[[goal]]);
  const started=ownerSurveyReport().finished;
  for (const [goal,source] of routes) {
    for (const [answer,,tone] of surveyResults) {
      if (state().step==='consent') await click('yes');
      assert.ok(state().accepted);
      assert.equal(buttons().length,5);
      assert.doesNotMatch(JSON.stringify(buttons()),/Тест ·|подписк|оформля/i);
      await click(goal);
      if (source) {
        assert.equal(state().step,'source');
        await click(source);
      }
      assert.equal(state().source,source);
      assert.equal(state().step,'result');
      assert.equal(buttons().length,6);
      assert.doesNotMatch(JSON.stringify(buttons()),/подписк|оформля/i);
      await click(answer);
      assert.equal(state().tone,tone);
      await click('skip');
      assert.match(panel.text,tone==='negative' ? /месяц полного доступа/ : /7 дней полного доступа/);
      await click('activate');
      assert.equal(state().step,'activated');
      assert.ok(Date.parse(state().expires)>state().activated);
      await click('restart');
    }
  }
  assert.equal(ownerSurveyReport().finished-started,45);
});

test('free form issue, cancellation, normal chat handoff, restart, expiry and active access extension', async () => {
  await click('yes'); await click('other'); await click('later'); await click('write');
  await handleOwnerSurvey(reply('Проблема'),telegram,app);
  await click('problem');
  assert.equal(state().tone,'negative');
  await click('activate',state().finished + 14*86400000);
  assert.equal(state().step,'expired');
  await click('restart'); await click('yes'); await click('find'); await click('ok'); await click('write');
  assert.equal(await handleOwnerSurvey(reply('/start'),telegram,app),false);
  assert.equal(state().prompt,null);
  await click('write');
  await handleOwnerSurvey(reply('/cancel'),telegram,app);
  assert.equal(state().skipped,1);
  assert.equal(await handleOwnerSurvey({message:{chat,from:owner,text:'борщ'}},telegram,app),false);
  const now=Date.now();
  grantSubscription(user.id,'subscription',new Date(now+5*86400000).toISOString(),new Date(now));
  await click('activate',now);
  assert.equal(Date.parse(state().expires),now+12*86400000);
  assert.equal(Date.parse(db.prepare('SELECT expires_at FROM user_subscriptions').get().expires_at),now+5*86400000);
  await handleChatUpdate({message:{from:owner,chat,text:'/survey'}});
  assert.equal(state().step,'consent');
});

test('upgrade edits an existing invitation once, protects old results and makes old callbacks inert',async()=>{
  const old=callback('yes');
  const oldMid=panel.message_id;
  const legacy={id:state().id,nonce:state().nonce,step:'result',mid:oldMid,group:'saved',goal:'social'};
  const runs=ownerSurveyReport().runs;
  db.prepare('UPDATE owner_survey_preview SET state=? WHERE session=?').run(JSON.stringify(legacy),legacy.id);
  assert.equal(ownerSurveyReport().runs,runs-1);
  const before=calls.length;
  failEdit=true;
  await assert.rejects(sendOwnerSurveyPreview(),/unreachable/);
  assert.equal(state().id,legacy.id);
  failEdit=false;
  await sendOwnerSurveyPreview();
  assert.equal(panel.message_id,oldMid);
  assert.equal(calls.slice(before).filter(c=>c.method==='sendMessage').length,0);
  assert.equal(ownerSurveyReport().runs,runs);
  await handleChatUpdate(old);
  assert.equal(state().step,'consent');
  assert.equal(state().goal,undefined);
  await assert.rejects(sendOwnerSurveyPreview(),/already/);
});

test('main Telegram, MAX and misconfigured test owner have no survey tables, report, send or callback', () => {
  for (const env of [{TEST_CONTOUR:'false'}, {BOT_PLATFORM:'max'}, {ANALYTICS_OWNER_ID:'123'}, {TEST_BOT_USERNAME:'another_bot'}]) {
    const r=spawnSync(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import { db } from './src/db.js';
      import { inviteOwnerSurvey, ownerSurveyReport, handleOwnerSurvey } from './src/owner-survey.js';
      assert.equal(ownerSurveyReport(),null);
      assert.equal(db.prepare("select count(*) n from sqlite_master where name like 'owner_survey_%'").get().n,0);
      await assert.rejects(inviteOwnerSurvey(assert.fail),/test contour/);
      assert.equal(await handleOwnerSurvey({},assert.fail),false);
    `],{env:{...process.env,...env,DATABASE_PATH:join(directory,'disabled.sqlite')},encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
  }
});
