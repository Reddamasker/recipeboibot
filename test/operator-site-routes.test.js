import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRouteReports, checkRoute, httpOutcome, measurementOptions, measureFullPage, routeTargets, telegramReceipt } from '../scripts/operator-route-monitor.mjs';
import { checkLanding, landings } from '../scripts/check-landing-routes.mjs';

test('all six landing checks require the right document and every requested operator', async () => {
  assert.deepEqual(landings.map(([path]) => path), ['/', '/my-recipes/', '/my-recipes/video/',
    '/my-recipes/collection/', '/my-recipes/menu/', '/my-recipes/week/']);
  assert.equal(new Set(landings.map(([, marker]) => marker)).size, landings.length);
  const full = async () => ({ outcome: 'up' });
  const remote = async (_, networks) => ({ probes: networks.map(n => ({ ...n, outcome: 'up' })) });
  const args = ['https://dishfinder.ru/', landings[0][1], true];
  assert.equal((await checkLanding(...args, full, remote)).ok, true);
  assert.equal((await checkLanding(...args, async () => ({ outcome: 'down' }), remote)).ok, false);
  assert.equal((await checkLanding(...args, full, (u, nets) => remote(u, nets.slice(1)))).ok, false);
  assert.equal((await checkLanding(...args, full, async () => { throw Error('Globalping HTTP 429'); })).ok, false);
});

test('both site ports are probed directly and the Telegram query is distinct from its path', () => {
  const [site, menu, standard] = routeTargets(0);
  assert.equal(site.url, 'https://dishfinder.ru:8443/');
  assert.equal(standard.url, 'https://dishfinder.ru/');
  assert.equal(standard.stateKey, 'Сайт dishfinder.ru');
  assert.notDeepEqual(standard.networks, site.networks);
  assert.equal(measurementOptions(new URL(standard.url)).port, 443);
  assert.deepEqual(measurementOptions(new URL(menu.url)), { protocol: 'HTTPS', port: 8443,
    request: { method: 'GET', path: '/app', query: 'view=meal-plan&v=week-1' } });
  const rotation = Array.from({length:5}, (_, cycle) => routeTargets(cycle));
  const budget = new Set(rotation[0].flatMap(t => t.networks.map(n => n.asn)));
  assert.ok(budget.size === 2 || budget.size === 3);
  for (const targets of rotation) assert.equal(targets.flatMap(t => t.networks).length, budget.size);
  for (const [i,t] of rotation[0].entries()) {
    const seen = new Set(rotation.flatMap(targets => targets[i].networks.map(n => n.asn)));
    assert.deepEqual(seen, t.address ? new Set() : budget);
  }
});

test('operator probes validate HTML and the expected page in the captured prefix', () => {
  const [site, menu] = routeTargets(0);
  const html = { status: 'finished', statusCode: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, rawBody: site.marker, truncated: true };
  assert.equal(httpOutcome(html, site.marker), 'up');
  assert.equal(httpOutcome(html, menu.marker), 'down');
  assert.equal(httpOutcome({ ...html, rawBody: menu.marker }, menu.marker), 'up');
  assert.equal(httpOutcome({ ...html, statusCode: 308 }, site.marker), 'down');
  assert.equal(httpOutcome({ ...html, rawBody: undefined }, site.marker), 'unknown');
  assert.equal(httpOutcome({ ...html, headers: { 'content-type': 'text/plain' } }, site.marker), 'down');
  assert.equal(httpOutcome({ status: 'failed', rawOutput: 'ETIMEDOUT' }, site.marker), 'down');
});

test('a complete website download requires the landing element and the closing tag', async t => {
  const { url, marker } = routeTargets(0)[0];
  const html = '<html>' + marker + '<main id="landing">ok</main>';
  let payload = html;
  const stub = t.mock.method(globalThis, 'fetch', async () => new Response(payload, { headers: { 'content-type': 'text/html' } }));
  assert.equal((await measureFullPage(url, marker)).outcome, 'down');
  payload += '</html>';
  assert.equal((await measureFullPage(url, marker)).outcome, 'up');
  assert.equal(stub.mock.calls[0].arguments[1].redirect, 'manual');
});

test('a Telegram API receipt confirms the configured destination without publishing its ID', () => {
  const reply = { ok: true, result: { message_id: 25, chat: { id: 4321, type: 'private' } } };
  assert.deepEqual(telegramReceipt(reply, '4321'), {
    kind: 'telegram-alert-accepted', messageId: 25, destinationMatches: true, chatType: 'private',
  });
  assert.throws(() => telegramReceipt(reply, '1234'));
  assert.throws(() => telegramReceipt({ ok: false }, '4321'));
});

test('repeated gaps on all three routes stay in diagnostics, even after successful cycles', () => {
  const state = { targets: {}, pending: ['previous outage', 'Вход на сайт через 443 — три цикла без полного результата внешних проверок.'] };
  for (const outcome of ['up', 'unknown', 'unknown', 'unknown', 'up', 'unknown', 'unknown', 'unknown']) {
    applyRouteReports(state, routeTargets(0).map(({ target, stateKey = target }) => ({
      target, stateKey, probes: [{ asn: 8359, outcome }, { key: 'full-page', outcome: 'up' }],
    })));
  }
  assert.deepEqual(Object.values(state.targets).map(e => e.missing), routeTargets(0).map(() => 3));
  assert.deepEqual(state.pending, ['previous outage']);
});

test('a provider rate limit pauses only operator requests, real page failures and recovery still alert once', async t => {
  const state = { targets: {}, pending: [] };
  const route = routeTargets(0)[0];
  let requests = 0, pageUp = false;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === route.url) return new Response(pageUp ? route.marker + '<main id="landing"></main></html>' : 'error',
      { status: pageUp ? 200 : 503, headers: { 'content-type': 'text/html' } });
    requests++;
    return new Response('', { status: 429, headers: { 'retry-after': '600' } });
  });
  const run = async () => applyRouteReports(state, [await checkRoute(route, state.retryAt)]);
  await run();
  assert.ok(state.retryAt > Date.now() + 590_000);
  assert.deepEqual(state.pending, []);
  await run();
  await run();
  assert.equal(state.targets[route.target].missing, 3);
  assert.equal(requests, 1);
  assert.equal(state.pending.length, 1);
  assert.match(state.pending[0], /две неуспешные проверки при загрузке полной страницы/);
  pageUp = true;
  await run();
  state.retryAt = Date.now() - 1;
  await run();
  assert.equal(requests, 2);
  assert.equal(state.pending.length, 2);
  assert.match(state.pending[1], /доступ восстановлен/);
});

test('unknown probes cannot fabricate an operator outage or clear a confirmed one', () => {
  const state = { targets: {}, pending: [] };
  const run = outcome => applyRouteReports(state, [{ target: 'site', stateKey: 'site', id: 'm1',
    probes: [{ asn: 8359, name: 'МТС', outcome }, { key: 'full-page', outcome: 'up' }] }]);
  for (const outcome of ['unknown', 'unknown', 'unknown', 'down']) run(outcome);
  assert.deepEqual(state.pending, []);
  for (const outcome of ['down', 'down', 'unknown', 'unknown', 'unknown']) run(outcome);
  assert.equal(state.pending.length, 1);
  assert.match(state.pending[0], /две неуспешные проверки из сети МТС/);
  run('up');
  run('up');
  assert.equal(state.pending.length, 2);
  assert.match(state.pending[1], /доступ восстановлен из сети МТС/);
});
