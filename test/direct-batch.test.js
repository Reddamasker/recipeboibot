import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

const file = resolve('data', 'direct-batch-' + randomUUID() + '.sqlite');
const slugs = ['ya-dinner-202610', 'ya-dinner-landing-202610', 'ya-dinner-outside-202610', 'ya-max-dinner-202610',
  'ya-recipe-first-202610', 'ya-product-landing-202611', 'ya-product-rsya-202611'];
const ids = slugs.map((_, i) => String(710000001 + i));
Object.assign(process.env, {
  DATABASE_PATH: file, APP_URL: 'https://recipes.example.test', TELEGRAM_POLLING: 'false', TEST_CONTOUR: 'false', DASHBOARD_PREVIEW: 'false',
  BOT_PLATFORM: 'telegram', YANDEX_DIRECT_TOKEN: 'private-test-token', YANDEX_DIRECT_PLACEMENT: slugs[0],
  YANDEX_DIRECT_CAMPAIGN_ID: ids[0], YANDEX_DIRECT_LANDING_CAMPAIGN_ID: ids[1], YANDEX_DIRECT_OUTSIDE_CAMPAIGN_ID: ids[2],
  YANDEX_DIRECT_MAX_CAMPAIGN_ID: ids[3], YANDEX_DIRECT_RECIPE_FIRST_CAMPAIGN_ID: ids[4],
  YANDEX_DIRECT_PRODUCT_CAMPAIGN_ID: ids[5], YANDEX_DIRECT_RSYA_CAMPAIGN_ID: ids[6]
});
const { db } = await import('../src/db.js');
const { syncDirectCampaigns, directImportStatus, dashboardFunnelReport, directReportRequest,
  startDirectScheduler, stopDirectScheduler, DIRECT_REPORT_URL } = await import('../src/yandex-direct.js');
test.after(() => {
  stopDirectScheduler();
  db.close();
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
});
const header = 'CampaignId\tImpressions\tClicks\tCost\n';
const response = (keys, offset = 0) => new Response(header + keys.map(id =>
  [id, 100 + offset + ids.indexOf(id), 2, '11.22'].join('\t')).join('\n'));
const filter = request => JSON.parse(request.body).params.SelectionCriteria.Filter[0];
const limited = code => Response.json({ error: { error_code: code, error_detail: 'private-test-token' } }, { status: 400 });

test('timer, all-campaign refresh and individual refresh share one request for seven campaigns', async () => {
  const calls = [], original = globalThis.fetch;
  globalThis.fetch = async (url, request) => {
    calls.push({ url, filter: filter(request) });
    return response(ids.slice(0, 6).reverse());
  };
  try {
    startDirectScheduler();
    const [all, single] = await Promise.all([syncDirectCampaigns(), syncDirectCampaigns(slugs[2])]);
    assert.deepEqual(calls, [{ url: DIRECT_REPORT_URL, filter: { Field: 'CampaignId', Operator: 'IN', Values: ids } }]);
    assert.deepEqual(all.campaigns.map(c => c.impressions), [100, 101, 102, 103, 104, 105, 0]);
    assert.equal(single.impressions, 102);
    assert.ok(all.campaigns.every(c => c.status === 'ready' && c.includesVat));
    assert.equal(dashboardFunnelReport().directStats.costRub, 67.32);
    assert.deepEqual(directReportRequest([ids[0], ids[0]]).params.SelectionCriteria.Filter[0].Values, [ids[0]]);
  } finally { stopDirectScheduler(); globalThis.fetch = original; }
});

test('an individual refresh already in flight is excluded from the next batch', async () => {
  const calls = [];
  const transport = async (_url, request) => {
    const { Values } = filter(request);
    calls.push(Values);
    return response(Values);
  };
  const [single, all] = await Promise.all([syncDirectCampaigns(slugs[0], { transport }), syncDirectCampaigns('all', { transport })]);
  assert.deepEqual(calls, [ids.slice(0, 1), ids.slice(1)]);
  assert.deepEqual(single, all.campaigns[0]);
});

test('offline and quota retries respect delays and reuse exactly the same request', async () => {
  for (const code of ['56', 9000]) {
    const bodies = [], waits = [];
    const replies = [limited(code), new Response('', { status: 201, headers: { retryIn: '2' } }),
      new Response('', { status: 202, headers: { retryIn: '3' } }), response(ids)];
    const all = await syncDirectCampaigns('all', {
      transport: async (_url, request) => { bodies.push(request.body); return replies.shift(); },
      wait: async delay => waits.push(delay)
    });
    assert.equal(new Set(bodies).size, 1);
    assert.deepEqual(waits, [11000, 2000, 3000]);
    assert.ok(all.campaigns.every(c => c.status === 'ready'));
  }
});

test('exhausted quota, pending reports and malformed payloads never replace the last success', async () => {
  const wait = async () => {};
  await syncDirectCampaigns('all', { transport: async () => response(ids) });
  const figures = () => slugs.map(slug => {
    const { impressions, clicks, costRub, syncedAt } = directImportStatus(slug);
    return [impressions, clicks, costRub, syncedAt];
  });
  const before = figures();
  for (const [code, reason] of [[56, /частоту/], ['9000', /Очередь/]]) {
    let calls = 0;
    await assert.rejects(syncDirectCampaigns('all', { wait, transport: async () => { calls++; return limited(code); } }), reason);
    assert.equal(calls, 4);
    assert.match(dashboardFunnelReport().directStats.error, reason);
    assert.doesNotMatch(JSON.stringify(slugs.map(directImportStatus)), /private-test-token/);
    assert.deepEqual(figures(), before);
  }
  const pending = await syncDirectCampaigns('all', { wait, transport: async () => new Response('', { status: 202 }) });
  assert.ok(pending.campaigns.every(c => c.pending && c.status === 'waiting'));
  for (const bad of [[ids[0], ids[0]], [ids[0], '999']]) {
    await assert.rejects(syncDirectCampaigns('all', { transport: async () => response(bad, 99) }), /структура/);
    assert.deepEqual(figures(), before);
  }
});

test('a missing active row keeps its history without blocking valid rows, then recovers', async () => {
  await syncDirectCampaigns('all', { transport: async () => response(ids) });
  const before = directImportStatus(slugs[1]);
  await assert.rejects(syncDirectCampaigns('all', { transport: async () => response(ids.filter(id => id !== ids[1]), 20) }), /нет кампании/);
  const missing = directImportStatus(slugs[1]);
  assert.equal(missing.status, 'error');
  assert.equal(missing.syncedAt, before.syncedAt);
  assert.equal(missing.impressions, before.impressions);
  assert.equal(directImportStatus(slugs[0]).impressions, 120);
  await syncDirectCampaigns('all', { transport: async () => response(ids) });
  assert.equal(dashboardFunnelReport().directStats.status, 'ready');
});
