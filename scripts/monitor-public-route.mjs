import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const directory = path.join(process.env.LOCALAPPDATA || homedir(), 'RecipeBot', 'monitor');
const statePath = path.join(directory, 'route-status.json');
const targets = [
  { name: 'Кнопка «Меню» в Telegram', url: 'https://recipeboibot.89-223-123-75.sslip.io/app?view=collection&v=production-1', marker: 'id="telegram-entry"' },
  { name: 'Сайт dishfinder.ru', url: 'https://dishfinder.ru/', marker: '</html>' },
];

async function reachable(target) {
  try {
    const response = await fetch(target.url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
    const body = await response.text();
    return response.ok && body.includes(target.marker) && body.includes('</html>');
  } catch {
    return false;
  }
}

function notifyOwner(message) {
  // Use the existing owner destination and credentials only inside the server.
  const source = `
    const origin = process.env.OPS_TELEGRAM_API_ORIGIN || 'https://api.telegram.org';
    const response = await fetch(origin + '/bot' + process.env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'POST', signal: AbortSignal.timeout(12000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({chat_id: process.env.OPS_ALERT_CHAT_ID, text: ${JSON.stringify(message)}})
    });
    if (!(await response.json()).ok) process.exit(1);
  `;
  const result = spawnSync(path.join(process.env.SystemRoot, 'System32/OpenSSH/ssh.exe'),
    ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=6',
      '-i', path.join(homedir(), '.ssh/recipeboibot_ed25519'), 'root@89.223.123.75',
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
const results = await Promise.all(targets.map(async target => {
  if (await reachable(target)) return true;
  await sleep(3000);
  return reachable(target);
}));
for (const [index, target] of targets.entries()) {
  const down = !results[index];
  if (down !== Boolean(state.down[target.name])) {
    state.pending.push(new Date().toISOString() + ' — ' + target.name + (down
      ? ' не загружается из сети рабочего компьютера после двух попыток.'
      : ' снова загружается из сети рабочего компьютера.'));
  }
  state.down[target.name] = down;
}
state.checkedAt = new Date().toISOString();
save();
while (state.pending.length) {
  if (!notifyOwner(state.pending[0])) throw new Error('Telegram delivery pending');
  state.pending.shift();
  save();
}
console.log(JSON.stringify({ checkedAt: state.checkedAt, reachable: results }));

