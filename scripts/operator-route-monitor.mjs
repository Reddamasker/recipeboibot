import { setTimeout as sleep } from 'node:timers/promises';
import { readFile, rename, writeFile } from 'node:fs/promises';

const api = 'https://api.globalping.io/v1/measurements';
const operatorNetworks = [
  { asn: 8359, name: 'МТС' },
  { asn: 3216, name: 'ВымпелКом' },
  { asn: 25513, name: 'МГТС' },
];
const publicSite = 'https://dishfinder.ru:8443/';
const menuUrl = new URL('/app?view=collection&v=production-1', publicSite).href;
// The standalone systemd service provides StateDirectory. Beget runs this
// module inside the bot container and keeps its two-network probe budget.
const standalone = Boolean(process.env.STATE_DIRECTORY);
const networks = standalone ? operatorNetworks : operatorNetworks.slice(0, 2);

export function routeTargets(cycle) {
  const menuName = standalone ? 'Кнопка «Меню» в Telegram' : 'Меню Telegram на 8443';
  return [
    { target: 'Сайт dishfinder.ru на 8443', url: publicSite, networks },
    { target: menuName, url: menuUrl, networks },
    { target: 'Вход на сайт через 443', stateKey: 'Сайт dishfinder.ru', url: 'https://dishfinder.ru/',
      networks: [networks[cycle % networks.length]], redirect: publicSite },
  ];
}

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error('Globalping HTTP ' + response.status);
  return response.json();
}

export function httpOutcome(result, redirect) {
  if (result?.status === 'finished' && result.statusCode) {
    if (redirect) {
      if (process.env.ROUTE_MONITOR_ALLOW_LEGACY_PAGE === '1' && result.statusCode === 200) return 'up';
      return [301, 308].includes(result.statusCode) && result.headers?.location === redirect ? 'up' : 'down';
    }
    return result.statusCode === 200 ? 'up' : 'down';
  }
  if (['finished', 'failed'].includes(result?.status) &&
      /timed?\s*out|ENOTFOUND|ECONN|EHOST|certificate|TLS|name resolution|resolve host|connection refused|connection reset/i.test(result.rawOutput || '')) return 'down';
  return 'unknown';
}

export async function measureOperators(targetUrl, selectedNetworks = networks, redirect) {
  const url = new URL(targetUrl);
  const { id } = await request(api, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'http', target: url.hostname, locations: selectedNetworks.map(({ asn }) => ({ country: 'RU', asn, limit: 1 })),
      measurementOptions: { protocol: 'HTTPS', port: Number(url.port || 443),
        request: { method: redirect ? 'HEAD' : 'GET', path: url.pathname + url.search } },
    }),
  });
  if (!id) throw new Error('Globalping returned no measurement ID');
  for (let attempt = 0; attempt < 8; attempt++) {
    await sleep(2000);
    const report = await request(api + '/' + encodeURIComponent(id));
    if (report.status !== 'finished') continue;
    return { id, probes: selectedNetworks.map(({ asn, name }) => {
      const sample = report.results?.find(row => Number(row.probe?.asn) === asn);
      const result = sample?.result;
      const status = result?.statusCode;
      return { asn, name, city: sample?.probe?.city, outcome: httpOutcome(result, redirect), status,
        ...(redirect && { location: result?.headers?.location }), timings: result?.timings };
    }) };
  }
  throw new Error('Globalping measurement still pending: ' + id);
}

export function updateOperatorAlerts(routes, pending, { target, probes, id }) {
  for (const { asn, name, outcome } of probes) {
    if (outcome === 'unknown') continue;
    const route = routes[asn] ??= { failures: 0, down: false };
    route.failures = outcome === 'down' ? route.failures + 1 : 0;
    if (outcome === 'down' && route.failures < 2) continue;
    const down = outcome === 'down';
    if (route.down !== down) {
      pending.push(target + (down ? ' — две неуспешные проверки' : ' — доступ восстановлен') +
        ' из сети ' + name + '. https://globalping.io/?measurement=' + id);
    }
    route.down = down;
  }
}

if (process.argv.includes('--server-monitor')) {
  const file = (process.env.STATE_DIRECTORY || '/app/data') + '/operator-route-state.json';
  let state = { targets: {}, pending: [] };
  try { state = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  async function save() {
    await writeFile(file + '.tmp', JSON.stringify(state), { mode: 0o600 });
    await rename(file + '.tmp', file);
  }
  const cycle = state.legacyProbeCycle || 0;
  const reports = await Promise.all(routeTargets(cycle).map(async ({ target, stateKey = target, url, networks, redirect }) => {
    try { return { target, stateKey, url, ...await measureOperators(url, networks, redirect) }; }
    catch (error) { return { target, stateKey, url, error: error.message }; }
  }));
  state.legacyProbeCycle = (cycle + 1) % networks.length;
  for (const report of reports) {
    console.log(JSON.stringify(report));
    const entry = state.targets[report.stateKey] ??= { routes: {}, missing: 0 };
    if (report.probes) updateOperatorAlerts(entry.routes, state.pending, report);
    entry.missing = !report.probes || report.probes.some(p => p.outcome === 'unknown') ? entry.missing + 1 : 0;
    if (entry.missing === 3) state.pending.push(report.target + ' — три цикла без полного результата внешних проверок.');
  }
  await save();
  while (state.pending.length) {
    const response = await fetch('https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'POST', signal: AbortSignal.timeout(12000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: process.env.OPS_ALERT_CHAT_ID, text: state.pending[0] }),
    });
    if (!(await response.json()).ok) throw new Error('Telegram delivery pending');
    state.pending.shift();
    await save();
  }
}
