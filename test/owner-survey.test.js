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
const { surveyGoals, surveyQuestion } = await import('../src/survey-copy.js');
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
  assert.doesNotMatch(panel.text,/Никита|промокод|подар|бесплатно/i);
  await assert.rejects(sendOwnerSurveyPreview(),/already/);
  assert.equal(calls.filter(c=>c.method==='sendMessage').length,1);
  const foreign=callback('social');
  foreign.callback_query.from={id:1};
  assert.equal(await handleOwnerSurvey(foreign,telegram,app),false);
  const group=structuredClone(callback('social'));
  group.callback_query.message.chat.type='group';
  assert.equal(await handleOwnerSurvey(group,telegram,app),false);
  const fake=structuredClone(callback('social'));
  fake.callback_query.message.message_id++;
  await handleOwnerSurvey(fake,telegram,app);
  assert.equal(state().step,'goal');
});

test('real update handler takes a comment, rejects stale input and simulates a month without touching recipes, quota or billing', async () => {
  setPendingIntent(user.id,{kind:'recipe-save'});
  const before = ['product_events','recipes','import_jobs','ai_reservations','user_subscriptions','promo_redemptions','payment_orders'].map(count);
  const first = callback('social');
  await handleChatUpdate(first);
  await handleChatUpdate(first);
  assert.match(panel.text,/сохранить рецепт/);
  await handleChatUpdate(callback('wrong'));
  assert.match(panel.text,/что не получилось/);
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

test('both groups, all 15 goals, every answer, skip, simulated activation, back and retry on edit failure', async () => {
  await click('restart');
  failEdit = true;
  await click('discover');
  failEdit = false;
  assert.equal(state().step,'goal');
  assert.equal(ownerSurveyReport().failures,1);
  await click('discover');
  await click('back');
  for (const group of ['empty','saved']) {
    if (group==='saved') await click('switch');
    for (const [goal] of surveyGoals[group]) {
      const {title,options}=surveyQuestion(group,goal);
      for (const [answer,,tone='negative'] of options) {
        await click(goal);
        assert.ok(panel.text.includes(title));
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
  }
  assert.ok(ownerSurveyReport().finished>100);
});

test('free form issue, cancellation, normal chat handoff, restart, expiry and active access extension', async () => {
  await click('other'); await click('other'); await click('write');
  await handleOwnerSurvey(reply('Проблема'),telegram,app);
  await click('problem');
  assert.equal(state().tone,'negative');
  await click('activate',state().finished + 14*86400000);
  assert.equal(state().step,'expired');
  await click('restart'); await click('today'); await click('cooked'); await click('write');
  await handleOwnerSurvey(reply('/cancel'),telegram,app);
  assert.equal(state().skipped,1);
  assert.equal(await handleOwnerSurvey({message:{chat,from:owner,text:'борщ'}},telegram,app),false);
  const now=Date.now();
  grantSubscription(user.id,'subscription',new Date(now+5*86400000).toISOString(),new Date(now));
  await click('activate',now);
  assert.equal(Date.parse(state().expires),now+12*86400000);
  assert.equal(Date.parse(db.prepare('SELECT expires_at FROM user_subscriptions').get().expires_at),now+5*86400000);
  await handleChatUpdate({message:{from:owner,chat,text:'/survey'}});
  assert.equal(state().group,'empty');
  assert.equal(state().step,'goal');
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
