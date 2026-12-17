import assert from 'node:assert/strict';
import test from 'node:test';
import { httpOutcome, measurementOptions, measureFullPage, routeTargets, telegramReceipt } from '../scripts/operator-route-monitor.mjs';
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
  assert.deepEqual(standard.networks, site.networks);
  assert.equal(measurementOptions(new URL(standard.url)).port, 443);
  assert.deepEqual(measurementOptions(new URL(menu.url)), { protocol: 'HTTPS', port: 8443,
    request: { method: 'GET', path: '/app', query: 'view=collection&v=production-1' } });
  const menuNetworks = new Set(site.networks.flatMap((_, cycle) => routeTargets(cycle)[1].networks.map(item => item.asn)));
  assert.deepEqual([...menuNetworks], site.networks.map(item => item.asn));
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
