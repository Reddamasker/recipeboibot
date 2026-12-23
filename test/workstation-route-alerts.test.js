import assert from 'node:assert/strict';
import test from 'node:test';
import { notifyOwner, reachable, runMonitor, sendTelegram, targets } from '../scripts/monitor-public-route.mjs';

const now = () => Date.parse('2026-12-08T10:00:00Z');
const fakeReceipt = { message_id: 731, telegram_date: now() / 1000 };
const wait = async () => {};
const fresh = targets[2].url + '?v=' + now().toString(36);
const legacy = 'https://recipeboibot.89-223-123-75.sslip.io/';
const healthyHtml = marker => '<html><body><main ' + marker + '></main><div id="family-order-status"></div>' +
  '<div id="max-entry-retry"></div><script>window.__recipePlatform={"name":"max"}</script>' +
  '<script src="https://st.max.ru/js/max-web-app.js"></script></body></html>';

test('workstation monitor requires an HTTP 200 and a complete document of the expected kind', async () => {
  const target = targets[2];
  for (const [status, body, expected] of [
    [200, healthyHtml(target.marker), true], [206, healthyHtml(target.marker), false],
    [308, '', false], [200, '<html><div ' + target.marker + '></div>', false],
    [200, healthyHtml(targets[0].marker), false],
  ]) {
    assert.equal(await reachable(target, 1, async () => new Response(body, { status }), () => {}), expected);
  }
});

test('two timeouts persist a Moscow-time incident, verify a cache-safe link and record the NL receipt before diagnostics', async () => {
  const state = { down: {}, pending: [], retainedKey: 10 };
  const events = [], steps = [], saves = [], attempts = [];
  const probe = (target, attempt) => reachable(target, attempt, async (url) => {
    attempts.push([url, attempt]);
    if (url === targets[1].url) throw new DOMException('timeout', 'TimeoutError');
    return new Response(healthyHtml(target.marker));
  }, event => events.push(event));
  const result = await runMonitor(state, { now, probe, delay: wait,
    save: value => saves.push(structuredClone(value)), log: event => events.push(event),
    notify: message => notifyOwner(message, (transport, text) => {
      steps.push(transport);
      assert.match(text, /13:00:00 МСК/);
      assert.ok(text.includes(fresh));
      assert.ok(saves[0].pending.includes(text));
      return transport === 'Timeweb' ? { error: 'transport' } : fakeReceipt;
    }, event => events.push(event)),
    diagnose: url => { steps.push('diagnose'); assert.equal(url, targets[1].url); assert.equal(state.pending.length, 0); },
  });
  assert.deepEqual(result, targets.map((_, i) => i !== 1));
  assert.deepEqual(steps, ['Timeweb', 'NL', 'diagnose']);
  assert.deepEqual(attempts.filter(([url]) => url === targets[1].url).map(([, attempt]) => attempt), [1, 2]);
  assert.ok(attempts.some(([url]) => url === fresh));
  assert.equal(state.retainedKey, 10);
  const event = events.find(x => x.kind === 'telegram_accepted');
  assert.equal(event.message_id, 731);
  assert.equal(event.telegram_date, now() / 1000);
  assert.equal(event.transport, 'NL');
  assert.equal(event.first_event_id, events.find(x => x.kind === 'incident').event_id);
  assert.deepEqual(saves.at(-1).telegramReceipts, [event]);
});

test('a failed delivery by both transports leaves both new and pre-existing events queued across processes', async () => {
  const state = { down: {}, pending: ['older incident'] };
  const saved = [], calls = [], events = [];
  const options = { now, delay: wait, log: event => events.push(event),
    probe: async t => t.url !== targets[2].url,
    save: x => saved.push(structuredClone(x)),
    diagnose: async () => { calls.push('diagnosis'); },
    notify: message => notifyOwner(message, transport => { calls.push(transport); return { error: 'transport' }; }, () => {}),
  };
  await assert.rejects(runMonitor(state, options), /pending/);
  assert.deepEqual(calls, ['Timeweb', 'NL', 'diagnosis']);
  const restarted = saved.at(-1);
  assert.equal(restarted.pending[0], 'older incident');
  assert.ok(restarted.pending[1].includes(targets[1].url));
  const retried = [];
  await runMonitor(restarted, { ...options, notify: async message => {
    retried.push(message);
    return { ...fakeReceipt, message_id: fakeReceipt.message_id + retried.length, transport: 'Timeweb' };
  } });
  assert.deepEqual(retried, state.pending);
  assert.equal(restarted.pending.length, 0);
  assert.equal(restarted.telegramReceipts.length, 2);
});

test('the legacy link is included only after it returns the correct full landing', async () => {
  for (const works of [true, false]) {
    const seen = [], messages = [];
    await runMonitor({ down: {}, pending: [] }, { now, delay: wait, save() {}, log() {}, diagnose: wait,
      probe: async ({ url }) => { seen.push(url); return url === legacy && works; },
      notify: async text => { messages.push(text); return { ...fakeReceipt, transport: 'Timeweb' }; },
    });
    assert.equal(seen.filter(x => x === legacy).length, 1);
    assert.ok(messages.every(text => text.includes(legacy) === works));
  }
});

test('the remote sender validates the Telegram addressee and timestamp before confirming delivery', async () => {
  const env = { TELEGRAM_BOT_TOKEN: 'dummy', OPS_ALERT_CHAT_ID: '23' };
  const base = { message_id: 9, date: 150, chat: { id: 23, type: 'private' } };
  for (const [payload, expected] of [
    [base, { message_id: 9, telegram_date: 150 }],
    [{ ...base, chat: { id: 42, type: 'private' } }, { error: 'invalid-receipt' }],
    [{ ...base, chat: { id: 23, type: 'group' } }, { error: 'invalid-receipt' }],
    [{ ...base, date: 0 }, { error: 'invalid-receipt' }],
  ]) {
    assert.deepEqual(await sendTelegram('simulated', env, async () => Response.json({ ok: true, result: payload })), expected);
  }
  for (const error of ['invalid-receipt', 'telegram-rejected', 'configuration']) {
    const calls = [];
    const result = await notifyOwner('simulated', transport => { calls.push(transport); return { error }; }, () => {});
    assert.equal(result, null);
    assert.deepEqual(calls, ['Timeweb']);
  }
});
