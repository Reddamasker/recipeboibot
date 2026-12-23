import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { collectRouteEvidence, recordRouteEvent } from './public-route-evidence.mjs';
import { maxRoutes, familyRoute, fetchRoute, matchesPage } from './operator-route-monitor.mjs';

const directory = path.join(process.env.LOCALAPPDATA || homedir(), 'RecipeBot', 'monitor');
const statePath = path.join(directory, 'route-status.json');
const alternate = 'https://dishfinder.ru:8443/';
const standard = 'https://dishfinder.ru/';
const legacySite = 'https://recipeboibot.89-223-123-75.sslip.io/';
const siteMarker = 'id="lp-messenger-picker"';
export const targets = [
  { name: 'Кнопка «Меню» в Telegram', url: alternate + 'app?view=meal-plan&v=week-1', marker: 'id="telegram-entry"' },
  { name: 'Сайт dishfinder.ru на 8443', url: alternate, marker: siteMarker },
  { name: 'Сайт dishfinder.ru', url: standard, marker: siteMarker },
  ...[...maxRoutes, familyRoute].map(({target:name, ...rest}) => ({ name, ...rest })),
];
const moscow = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function record(event) {
  recordRouteEvent(directory, event);
}

export async function reachable(target, attempt, request = fetchRoute, log = record) {
  const start = new Date();
  let phase = 'awaiting-response';
  let status;
  let detail;
  try {
    const response = await request(target.url, { redirect: 'manual', signal: AbortSignal.timeout(12000),
      headers: { 'User-Agent': 'Dishfinder preview verification' } }, target.address);
    status = response.status;
    if (status === 200) {
      phase = 'reading-response';
      const body = await response.text();
      if (matchesPage(body, target.marker)) return true;
      detail = 'incomplete-or-unexpected-html';
    } else {
      await response.body?.cancel();
      detail = 'http-status';
    }
  } catch (error) {
    detail = error.cause?.code || error.name;
  }
  log({ kind: 'failed-request', target: target.name, start: start.toISOString(),
    attempt, durationMs: Date.now() - start.getTime(), phase, status, detail });
  return false;
}

// Executed by Node on the delivery host. Its stdout contains no chat ID, token or Telegram error body.
export async function sendTelegram(message, env = process.env, request = fetch) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.OPS_ALERT_CHAT_ID) return { error: 'configuration' };
  try {
    const response = await request('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.OPS_ALERT_CHAT_ID, text: message }),
    });
    let body;
    try { body = await response.json(); } catch { return { error: 'invalid-receipt' }; }
    if (!response.ok || !body?.ok) return { error: 'telegram-rejected' };
    const result = body.result;
    if (result?.chat?.type !== 'private' || String(result.chat.id) !== String(env.OPS_ALERT_CHAT_ID)
        || !Number.isSafeInteger(result.message_id) || result.message_id <= 0
        || !Number.isSafeInteger(result.date) || result.date <= 0) return { error: 'invalid-receipt' };
    return { message_id: result.message_id, telegram_date: result.date };
  } catch {
    return { error: 'transport' };
  }
}

function remoteSend(transport, message) {
  const ssh = path.join(process.env.SystemRoot, 'System32/OpenSSH/ssh.exe');
  const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=5'];
  if (transport === 'Timeweb') {
    args.push('-i', path.join(homedir(), '.ssh/recipeboibot_ed25519'), 'root@89.223.123.75',
      'docker exec -i recipeboibot node --input-type=module -');
  } else {
    args.push('72.56.97.79', 'sudo -n systemd-run --quiet --pipe --wait --collect -p DynamicUser=yes '
      + '-p User=recipeboibot-public-routes -p EnvironmentFile=/etc/recipeboibot-public-routes/notify.env /usr/bin/node --input-type=module -');
  }
  const input = 'console.log(JSON.stringify(await (' + sendTelegram.toString() + ')(' + JSON.stringify(message) + ')));';
  const result = spawnSync(ssh, args, { input, encoding: 'utf8', windowsHide: true, timeout: 18000,
    stdio: ['pipe', 'pipe', 'ignore'] });
  if (result.status !== 0 || result.error) return { error: 'transport' };
  try {
    const receipt = JSON.parse(result.stdout);
    if (['transport', 'invalid-receipt', 'telegram-rejected', 'configuration'].includes(receipt.error)) return { error: receipt.error };
    if (Number.isSafeInteger(receipt.message_id) && receipt.message_id > 0
        && Number.isSafeInteger(receipt.telegram_date) && receipt.telegram_date > 0) {
      return { message_id: receipt.message_id, telegram_date: receipt.telegram_date };
    }
  } catch { /* The output failed the receipt contract. */ }
  return { error: 'invalid-receipt' };
}

export async function notifyOwner(message, send = remoteSend, log = record) {
  for (const transport of ['Timeweb', 'NL']) {
    const result = await send(transport, message);
    if (!result.error) return { ...result, transport };
    log({ kind: 'telegram_delivery_failed', transport, reason: result.error });
    if (result.error !== 'transport') break;
  }
  return null;
}

function eventId(message) {
  return createHash('sha256').update(message).digest('hex').slice(0, 20);
}

export async function runMonitor(state, { save, probe = reachable, delay = sleep, notify = notifyOwner,
  log = record, diagnose = url => collectRouteEvidence(directory, url), now = Date.now }) {
  let diagnosticTarget;
  const results = await Promise.all(targets.map(async target => {
    if (await probe(target, 1)) return true;
    if (!diagnosticTarget && now() - (state.lastDiagnostic || 0) >= 600000) diagnosticTarget = target.url;
    await delay(3000);
    return probe(target, 2);
  }));
  const time = now();
  state.lastSuccess ??= {};
  state.recovery ??= {};
  for (const [i, t] of targets.entries()) {
    if (results[i]) state.lastSuccess[t.name] = new Date(time).toISOString();
    state.recovery[t.name] = results[i] ? Math.min((state.recovery[t.name] || 0) + 1, 2) : 0;
  }
  const stamp = moscow.format(time) + ' МСК';
  const active = url => results[targets.findIndex(target => target.url === url)];
  const newIncident = targets.some((target, i) => !results[i] && !state.down[target.name]);
  let usable = '';
  if ((newIncident || state.pending.length) && results.some(ok => !ok)) {
    if (active(standard)) {
      // Some browsers cached the old permanent redirect. Test the actual link that will be sent.
      const fresh = standard + '?v=' + time.toString(36);
      if (await probe({ name: 'Прямая ссылка сайта на 443', url: fresh, marker: siteMarker }, 1)) usable = fresh;
      else if (active(alternate)) usable = alternate;
    } else if (active(alternate)) usable = alternate;
    else if (await probe({ name: 'Резервная страница сайта', url: legacySite, marker: siteMarker }, 1)) usable = legacySite;
  }
  for (const [index, target] of targets.entries()) {
    const down = !results[index];
    if (!down && state.down[target.name] && state.recovery[target.name] < 2) continue;
    if (down !== Boolean(state.down[target.name])) {
      let message = stamp + ' — ' + target.name + (down
        ? ' не загружается из сети рабочего компьютера после двух попыток.'
        : ' снова загружается из сети рабочего компьютера.');
      if (down && usable && [standard, alternate].includes(target.url)) message += '\nС рабочего компьютера открылась страница ' + usable;
      state.pending.push(message);
      log({ kind: down ? 'incident' : 'recovery', target: target.name, event_id: eventId(message) });
    }
    state.down[target.name] = down;
  }
  state.checkedAt = new Date(time).toISOString();
  save(state);
  let failed = false;
  while (state.pending.length) {
    const count = state.pending.length > 4 ? state.pending.length : 1;
    let message = state.pending[0];
    if (count > 1) {
      const current = targets.map((target, i) => target.name + (results[i] ? ' — доступно' : ' — недоступно')).join('\n');
      message = stamp + '. Событий в очереди ' + count + '. Проверка с рабочего компьютера:\n' + current;
      if (usable) message += '\nС рабочего компьютера открылась страница ' + usable;
      message += '\nПоследнее событие: ' + state.pending.at(-1);
    }
    const receipt = await notify(message);
    if (!receipt) { failed = true; break; }
    const event = { kind: 'telegram_accepted', at: new Date(now()).toISOString(), ...receipt,
      first_event_id: eventId(state.pending[0]), last_event_id: eventId(state.pending[count - 1]), event_count: count };
    state.telegramReceipts = [...(state.telegramReceipts || []), event].slice(-64);
    state.pending.splice(0, count);
    save(state);
    log(event);
  }
  if (diagnosticTarget) {
    state.lastDiagnostic = now();
    save(state);
    try { await diagnose(diagnosticTarget); }
    catch (error) { log({ kind: 'diagnostic-error', detail: error.code || error.name }); }
  }
  if (failed) throw new Error('Telegram delivery pending');
  return results;
}

function persist(state) {
  writeFileSync(statePath + '.tmp', JSON.stringify(state));
  renameSync(statePath + '.tmp', statePath);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.includes('--test-alert')) {
    const result = await notifyOwner('Твои рецепты. Проверка внешнего мониторинга с рабочего компьютера.');
    if (result) record({ kind: 'telegram_accepted', ...result, source: 'manual-test' });
    process.exit(result ? 0 : 1);
  }
  mkdirSync(directory, { recursive: true });
  let state = { down: {}, pending: [] };
  try { state = JSON.parse(readFileSync(statePath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const results = await runMonitor(state, { save: persist });
  console.log(JSON.stringify({ checkedAt: state.checkedAt, reachable: results }));
}
