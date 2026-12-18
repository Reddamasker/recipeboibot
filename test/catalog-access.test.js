import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const file = `data/catalog-access-${randomUUID()}.sqlite`;
const platform = process.env.WORKSPACE_TEST_PLATFORM === 'max' ? 'max' : 'telegram';
Object.assign(process.env, { DATABASE_PATH: file, BOT_PLATFORM: platform, TEST_CONTOUR: 'true',
  TELEGRAM_BOT_TOKEN: 'workspace-api-local-only', TELEGRAM_POLLING: 'false', BILLING_REQUIRED: 'false',
  MAX_BOT_TOKEN: 'workspace-max-api-local-only',
  APP_URL: 'https://test-recipes.example.test',
  DINNER_LLM_ENABLED: 'false', DINNER_IMAGES_ENABLED: 'false', OPENAI_API_KEY: 'disabled', OPENAI_HTTPS_PROXY: '',
  OPENAI_TEXT_MODEL: 'fixture-only', DINNER_TEXT_MODEL: 'fixture-only' });
const { db, upsertTelegramUser, allowUser } = await import('../src/db.js');
const { createServer } = await import('../src/server.js');
const { makeTelegramInitData } = await import('../src/security.js');
const { getTrialStatus, grantSubscription } = await import('../src/subscriptions.js');
let server, base, serial = 719300000;
function account() {
  const telegram = { id: serial++, first_name: 'Workspace API fixture' };
  const user = upsertTelegramUser(platform === 'max' ? { ...telegram, id: `max:${telegram.id}` } : telegram); allowUser(user.id);
  const token = platform === 'max' ? process.env.MAX_BOT_TOKEN : process.env.TELEGRAM_BOT_TOKEN;
  return { user, authorization: `${platform === 'max' ? 'mxa' : 'tma'} ${makeTelegramInitData(telegram, token)}` };
}
async function request(who, body, expected = 200) {
  const response = await fetch(base + '/api/workspace', { method: body ? 'POST' : 'GET',
    headers: { ...(who ? { authorization: who.authorization } : {}), 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const value = await response.json();
  assert.equal(response.status, expected, JSON.stringify(value)); return value;
}
const command = (expectedVersion, action, fields = {}) => ({ operationId: randomUUID(), expectedVersion, action, ...fields });
test.before(async () => {
  server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await new Promise(resolve => server.close(resolve)); db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
});

test('catalog browsing, paid access, explicit activation, expiry and signed offer → recipe receipts', async () => {
  const { trialJourneyReport } = await import('../src/recipe-engagement.js');
  const a = account(), other = account();
  const url = '/api/catalog/pork-cabbage';
  async function call(path, body, who = a, status = 200) {
    const response = await fetch(base + path, { method: body ? 'POST' : 'GET',
      headers: { authorization: who.authorization, 'content-type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }) });
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + (data.error || ''));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return data;
  }
  for (const dish of [...(await call('/api/catalog?page=2')).recipes, (await call('/api/catalog/daily')).recipe]) {
    assert.ok(dish.title && !dish.ingredients && !dish.steps);
  }
  const preview = await call(url);
  assert.equal(preview.title,'Свинина с тушёной капустой');
  assert.ok(preview.locked && preview.trial.eligible && preview.trialViewToken);
  assert.ok(!preview.recipeViewToken && !preview.ingredients && !preview.steps && !preview.sourceUrl);
  await call('/api/catalog/pasta-tomato');
  assert.equal(getTrialStatus(a.user.id).used, false);
  assert.equal(trialJourneyReport([a.user]).offered, 0, 'a response or hidden tab is not a view');
  const offerView = { token:preview.trialViewToken, eventId:randomUUID(), observedAt:new Date().toISOString() };
  await call('/api/engagement',offerView,other,400);
  const started = await call('/api/billing/trial',{offerView});
  assert.equal(started.trial.active, true);
  assert.equal(Date.parse(started.trial.expiresAt)-Date.parse(started.trial.startsAt), 7*86400000);
  assert.equal((await call('/api/billing/trial',{offerView})).trial.expiresAt,started.trial.expiresAt);
  assert.equal(db.prepare("SELECT count(*) n FROM recipe_engagement WHERE user_id=? AND event='trial_activated'").get(a.user.id).n,1);
  assert.equal(db.prepare("SELECT count(*) n FROM recipe_engagement WHERE user_id=? AND event='trial_offer_viewed'").get(a.user.id).n,1);
  const full = await call(url);
  assert.ok(full.ingredients.length && full.steps.length && full.recipeViewToken && !full.locked);
  assert.equal(full.id,preview.id);
  assert.equal(trialJourneyReport([a.user]).opened,0);
  await call('/api/engagement',{token:full.recipeViewToken,eventId:randomUUID(),observedAt:new Date().toISOString()});
  assert.equal(trialJourneyReport([a.user]).opened,1);
  assert.ok((await call(url,null,other)).locked);
  assert.equal(db.prepare('SELECT count(*) n FROM recipes WHERE user_id=?').get(a.user.id).n,0,'opening never saves');
  const save = command(0,'collections.saveCatalog',{catalogId:preview.id});
  const saved = await request(a,save);
  db.prepare("UPDATE user_trials SET starts_at='2025-01-01T00:00:00Z',expires_at='2025-01-08T00:00:00Z' WHERE user_id=?").run(a.user.id);
  const expired=await call('/api/catalog/pasta-tomato');
  assert.ok(expired.locked && !expired.trial.eligible && !expired.trialViewToken && !expired.steps);
  assert.equal((await call('/api/billing/trial',{})).trial.active,false);
  await request(a,command(saved.version,'collections.saveCatalog',{catalogId:'pasta-tomato'}),402);
  assert.ok((await request(a,save)).operation.replayed);
  const personal=await call('/api/recipes/'+saved.operation.result.recipeId);
  assert.ok(personal.ingredients.length && personal.steps.length);
  grantSubscription(other.user.id,'subscription',new Date(Date.now()+86400000).toISOString());
  const paid=await call(url,null,other);
  assert.ok(paid.steps.length && paid.ingredients.length && !paid.trialViewToken);
  assert.equal(getTrialStatus(other.user.id).used,false);
});
