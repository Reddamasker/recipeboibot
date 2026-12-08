import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { collectRouteEvidence, recordRouteEvent } from './public-route-evidence.mjs';

const directory = path.join(process.env.LOCALAPPDATA || homedir(), 'RecipeBot', 'monitor');
const statePath = path.join(directory, 'route-status.json');
const publicSite = 'https://dishfinder.ru:8443/';
const targets = [
  { name: 'Кнопка «Меню» в Telegram', url: publicSite + 'app?view=collection&v=production-1', marker: 'id="telegram-entry"' },
  { name: 'Сайт dishfinder.ru на 8443', url: publicSite, marker: 'id="lp-messenger-picker"' },
  { name: 'Переход с dishfinder.ru на 8443', stateKey: 'Сайт dishfinder.ru', url: 'https://dishfinder.ru/', destination: publicSite },
];

async function reachable(target, attempt) {
  const start = new Date();
  let phase = 'awaiting-response';
  let status;
  let detail;
  try {
    const response = await fetch(target.url, { redirect: 'manual', signal: AbortSignal.timeout(12000) });
    status = response.status;
    if (target.destination) {
      await response.body?.cancel();
      if ([301, 308].includes(status) && response.headers.get('location') === target.destination) return true;
      detail = 'unexpected-redirect';
    } else {
      phase = 'reading-response';
      const body = await response.text();
      if (response.ok && body.includes(target.marker) && body.includes('</html>')) return true;
      detail = response.ok ? 'incomplete-or-unexpected-html' : 'http-status';
    }
  } catch (error) {
    detail = error.cause?.code || error.name;
  }
  recordRouteEvent(directory, { kind: 'failed-request', target: target.name, start: start.toISOString(),
    attempt, durationMs: Date.now() - start.getTime(), phase, status, detail });
  return false;
}

function notifyOwner(message) {
  // Use the existing owner destination and credentials only inside the server.
  const source = `
    const origin = 'https://api.telegram.org';
    const response = await fetch(origin + '/bot' + process.env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'POST', signal: AbortSignal.timeout(12000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({chat_id: process.env.OPS_ALERT_CHAT_ID, text: ${JSON.stringify(message)}})
    });
    if (!(await response.json()).ok) process.exit(1);
  `;
  const result = spawnSync(path.join(process.env.SystemRoot, 'System32/OpenSSH/ssh.exe'),
    ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=6',
      '-i', path.join(homedir(), '.ssh/recipeboibot_ed25519'), 'root@45.130.43.174',
      'docker exec -i recipeboibot node --input-type=module'],
    { input: source, timeout: 25000, stdio: ['pipe', 'ignore', 'ignore'] });
  return result.status === 0;
}

if (process.argv.includes('--test-alert')) {
  const delivered = notifyOwner('Твои рецепты. Проверка внешнего мониторинга: уведомления из сети рабочего компьютера подключены. Это проверочное сообщение.');
  console.log(delivered ? 'Telegram confirmed alert' : 'Telegram did not confirm alert');
  process.exit(delivered ? 0 : 1);
}

mkdirSync(directory, { recursive: true });
let state = { down: {}, pending: [] };
try { state = JSON.parse(readFileSync(statePath, 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
function save() {
  writeFileSync(statePath + '.tmp', JSON.stringify(state));
  renameSync(statePath + '.tmp', statePath);
}
let diagnostic;
const results = await Promise.all(targets.map(async target => {
  if (await reachable(target, 1)) return true;
  if (target.url === 'https://dishfinder.ru/' && Date.now() - (state.lastDiagnostic || 0) >= 600000) {
    state.lastDiagnostic = Date.now();
    diagnostic = collectRouteEvidence(directory).catch(error => {
      recordRouteEvent(directory, { kind: 'diagnostic-error', detail: error.code || error.name });
    });
  }
  await sleep(3000);
  return reachable(target, 2);
}));
for (const [index, target] of targets.entries()) {
  const stateKey = target.stateKey || target.name;
  const down = !results[index];
  if (down !== Boolean(state.down[stateKey])) {
    recordRouteEvent(directory, { kind: down ? 'incident' : 'recovery', target: target.name });
    state.pending.push(new Date().toISOString() + ' — ' + target.name + (down
      ? ' не загружается из сети рабочего компьютера после двух попыток.'
      : ' снова загружается из сети рабочего компьютера.'));
  }
  state.down[stateKey] = down;
}
state.checkedAt = new Date().toISOString();
save();
while (state.pending.length) {
  if (!notifyOwner(state.pending[0])) throw new Error('Telegram delivery pending');
  state.pending.shift();
  save();
}
await diagnostic;
console.log(JSON.stringify({ checkedAt: state.checkedAt, reachable: results }));
