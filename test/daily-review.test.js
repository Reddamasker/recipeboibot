import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Server release images contain the application, not the operator's reporting tools.
const file = new URL('../deploy/daily-review.mjs', import.meta.url);
const cli = new URL('../scripts/daily-review.js', import.meta.url);
const toolsAvailable = fs.existsSync(file) && fs.existsSync(cli);
const day = 86400000;
const at = Date.parse('2026-12-12T21:15:00Z');
const start = at - 15 * 60000;
const date = (ago, shift = 0) => new Date(start - ago * day + shift).toISOString();

test('read-only review uses mature MSK return days, filters internal accounts and never exports source data',
  { skip: !toolsAvailable }, async t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'daily-review-'));
  const database = path.join(dir, 'review.sqlite');
  Object.assign(process.env, { DATABASE_PATH: database, TEST_CONTOUR: 'false', BOT_PLATFORM: 'telegram',
    TELEGRAM_POLLING: 'false', ANALYTICS_OWNER_ID: '91155', MAX_ANALYTICS_OWNER_ID: '91156' });
  const { db, upsertTelegramUser, recordProviderRequest } = await import('../src/db.js');
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { recordProduct } = await import('../src/product-analytics.js');
  const { recordEngagement } = await import('../src/recipe-engagement.js');
  await import('../src/survey-pilot.js');
  await import('../src/billing.js');
  await import('../src/landing-funnel.js');
  for (const table of ['recipe_engagement_metadata', 'product_analytics_metadata']) {
    db.prepare(`UPDATE ${table} SET value=? WHERE key='tracking_since'`).run(date(50));
  }
  const [a, b, c, d, old, owner, internal, hidden] = ['101', '102', '103', '104', '105', '91155', 'private-test:fake', '193553580']
    .map(id => upsertTelegramUser({ id, first_name: 'PRIVATE' }).id);
  const open = (id, ago, shift) => recordEngagement(id, 'recipe_opened', { at: date(ago, shift) });
  open(a, 2); open(a, 1); open(a, 1, 200);
  open(b, 2); open(b, 0);
  open(c, 8); open(c, 0, -1);
  open(d, 1); open(d, 0);
  open(old, 40); open(old, 2); open(old, 1);
  for (const id of [owner, internal, hidden]) { open(id, 2); open(id, 1); }
  recordEngagement(b, 'recipe_delivered', { at: date(1) });
  for (const user of [a, owner, internal]) {
    const id = randomUUID();
    for (let i = 0; i < 2; i++) recordProduct(user, 'screen_view', { id, at: date(1) });
    for (const status of [200, 422, 503]) recordProduct(user, 'operation_finished', { step: 'import', at: date(1), detail: { status } });
    recordProviderRequest({ userId: user, operation: 'recipe_extraction', model: 'gpt://PRIVATE/aliceai-llm',
      inputUnits: 88, outputUnits: 12, status: 'ok', usageComplete: true });
    for (const status of ['ready', 'interrupted', 'fetching']) {
      db.prepare('INSERT INTO import_jobs(id,user_id,source_type,status,created_at,updated_at) VALUES(?,?,?,?,?,?)')
        .run(randomUUID(), user, 'url', status, date(1), date(1));
    }
  }
  db.prepare("UPDATE provider_requests SET created_at=?").run(date(1));
  recordProduct(null, 'catalog_open', { step: 'catalog', at: date(1), visitor: 'PRIVATE' });
  db.prepare('INSERT INTO survey_pilot_batch VALUES(1,?,?)').run('telegram', start - day);
  for (const [id, state] of [[a, { accepted: 1, finished: 2, answer: 'how', tone: 'negative' }], [b, {}], [owner, { accepted: 1 }]]) {
    db.prepare("INSERT INTO survey_pilot(user_id,cohort,state,status) VALUES(?,'empty',?,'sent')").run(id, JSON.stringify(state));
  }
  db.prepare('INSERT INTO survey_pilot_notes VALUES(?,?,?)').run(a, 'PRIVATE', at);
  const program = 'Date.now = () => ' + at + ';\n' + fs.readFileSync(file, 'utf8');
  function run(platform, env = {}) {
    return spawnSync(process.execPath, ['--input-type=module', '-', platform], {
      env: { ...process.env, BOT_PLATFORM: platform, ...env }, input: program, encoding: 'utf8'
    });
  }
  const before = db.prepare('PRAGMA data_version').get().data_version;
  const result = run('telegram');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /PRIVATE|91155|private-test|https?:|gpt:|user_id/);
  const report = JSON.parse(result.stdout);
  const { yesterday: y, weekAgo, last7, previous7 } = report.windows;
  assert.equal(y.from, '2026-12-12');
  assert.equal(weekAgo.from, '2026-12-05');
  assert.deepEqual([last7.from, last7.through, previous7.from, previous7.through],
    ['2026-12-06', '2026-12-12', '2026-11-29', '2026-12-05']);
  assert.deepEqual(y.d1, { from:'2026-12-11', through:'2026-12-11', eligible:2, returned:1, percent:50 });
  assert.equal(y.d7.percent, 100);
  assert.equal(y.d7.eligible, 1);
  assert.equal(last7.d1.eligible, 3);
  assert.equal(previous7.d7.percent, null);
  assert.deepEqual([y.events.active, y.events.attempts, y.events.errors, y.events.serverErrors], [1,3,2,1]);
  assert.deepEqual([y.imports.ready, y.imports.failed, y.imports.pending], [1,1,1]);
  assert.equal(y.web.catalogSessionsOpened, 1);
  assert.equal(y.web.d1, null);
  assert.equal(y.provider.calls, 1);
  assert.equal(y.provider.byModel[0].input, 88);
  assert.deepEqual([report.survey.sent, report.survey.accepted, report.survey.finished, report.survey.answers.how], [2,1,1,1]);
  assert.equal(db.prepare('PRAGMA data_version').get().data_version, before);
  db.prepare("UPDATE users SET telegram_id='max:91156' WHERE id=?").run(owner);
  db.prepare("UPDATE survey_pilot_batch SET platform='max'").run();
  const max = JSON.parse(run('max').stdout);
  assert.equal(max.windows.yesterday.web, null);
  assert.equal(max.survey.selected, 2);
  assert.deepEqual(max.windows.yesterday.d1, y.d1);
  assert.equal(max.platform, 'max');
  assert.notEqual(run('telegram', { TEST_CONTOUR: 'true' }).status, 0);
  const absent = path.join(dir, 'absent.sqlite');
  assert.notEqual(run('telegram', { DATABASE_PATH: absent }).status, 0);
  assert.equal(fs.existsSync(absent), false);
  db.prepare("UPDATE recipe_engagement_metadata SET value=? WHERE key='tracking_since'").run(date(3));
  assert.equal(JSON.parse(run('telegram').stdout).windows.yesterday.d7, null);

  const { dailyReview } = await import(cli);
  const row = { yandexRub: 4, openaiRub: 0, importRub: 3, retries: 1 };
  const ledger = { telegram: Object.fromEntries(Array.from({ length: 7 }, (_, i) =>
    [new Date(start - i * day - 1).toISOString().slice(0, 10), row])) };
  const combined = dailyReview(() => structuredClone(report), ledger, at);
  assert.equal(combined.max, null);
  assert.equal(combined.telegram.windows.last7.costs.billedRub, 28);
  assert.equal(combined.telegram.windows.last7.costs.rubPerImport, 21);
  assert.equal(combined.telegram.windows.previous7.costs.billedRub, null);
  assert.equal(combined.telegram.changes.weeks.costPercent, null);
  assert.equal(dailyReview(() => report, {}, at + day).telegram, null);
  const both = dailyReview(source => structuredClone(source === 'production' ? report : max), {}, at);
  assert.equal(both.max.windows.yesterday.d7.returned, 1);
  assert.equal(both.telegram.windows.yesterday.costs.billedRub, null);
  for (const corrupt of [
    r => { r.windows.yesterday.d1.returned = 42; },
    r => { r.windows.last7.from = '2026-12-01'; },
    r => { r.windows.previous7.provider.private = 'PRIVATE'; },
    r => { r.survey.answers.comment = 'PRIVATE'; },
    r => { r.windows.yesterday.provider.byModel[0].family = 'PRIVATE'; }
  ]) {
    const bad = structuredClone(max);
    corrupt(bad);
    const partial = dailyReview(source => source === 'production' ? structuredClone(report) : bad, {}, at);
    assert.ok(partial.telegram);
    assert.equal(partial.max, null);
  }
});

test('the reporting client cannot fall back to a release key or use its own key to deploy',
  { skip: !toolsAvailable }, async t => {
  const { deployFromCloud } = await import('../scripts/cloud-deploy.js');
  const previous = process.env;
  t.after(() => { process.env = previous; });
  process.env = { RECIPEBOIBOT_CLOUD_DEPLOY_HOST: 'example.test', RECIPEBOIBOT_CLOUD_DEPLOY_KEY: 'wrong' };
  assert.throws(() => deployFromCloud('production', '--review'), /Set RECIPEBOIBOT_CLOUD_REVIEW_KEY/);
  delete process.env.RECIPEBOIBOT_CLOUD_DEPLOY_KEY;
  process.env.RECIPEBOIBOT_CLOUD_REVIEW_KEY = 'wrong';
  assert.throws(() => deployFromCloud('max', '--apply'), /Set RECIPEBOIBOT_CLOUD_DEPLOY_KEY/);
});
