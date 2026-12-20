import { setTimeout as sleep } from 'node:timers/promises';
import { readFile, rename, writeFile } from 'node:fs/promises';

const api = 'https://api.globalping.io/v1/measurements';
const operatorNetworks = [
  { asn: 8359, name: 'МТС' },
  { asn: 3216, name: 'ВымпелКом' },
  { asn: 25513, name: 'МГТС' },
];
const publicSite = 'https://dishfinder.ru:8443/';
const landingTitle = '<title>Твои Рецепты —';
const menuEntry = 'id="telegram-entry"';
const menuUrl = new URL('/app?view=collection&v=production-1', publicSite).href;
// The standalone systemd service provides StateDirectory. Timeweb runs this
// module inside the bot container and keeps its two-network probe budget.
const standalone = Boolean(process.env.STATE_DIRECTORY);
const networks = standalone ? operatorNetworks : operatorNetworks.slice(0, 2);

export function routeTargets(cycle) {
  const menuName = standalone ? 'Кнопка «Меню» в Telegram' : 'Меню Telegram на 8443';
  return [
    { target: 'Сайт dishfinder.ru на 8443', url: publicSite, networks, marker: landingTitle },
    { target: menuName, url: menuUrl, networks: standalone ? [networks[cycle % networks.length]] : networks, marker: menuEntry },
    { target: 'Вход на сайт через 443', stateKey: 'Сайт dishfinder.ru', url: 'https://dishfinder.ru/', networks, marker: landingTitle },
  ];
}

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(6000) });
  if (!response.ok) {
    const error = new Error('Globalping HTTP ' + response.status);
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after') || response.headers.get('x-ratelimit-reset'));
      error.retryAt = Date.now() + (seconds > 0 && seconds <= 3600 ? seconds : 300) * 1000;
    }
    throw error;
  }
  return response.json();
}

export function httpOutcome(result, marker) {
  if (result?.status === 'finished' && result.statusCode) {
    if (result.statusCode !== 200 || !/^text\/html\b/i.test(result.headers?.['content-type'] || '')) return 'down';
    if (typeof result.rawBody !== 'string') return 'unknown';
    return result.rawBody.includes(marker) ? 'up' : 'down';
  }
  if (['finished', 'failed'].includes(result?.status) &&
      /timed?\s*out|ENOTFOUND|ECONN|EHOST|certificate|TLS|name resolution|resolve host|connection refused|connection reset/i.test(result.rawOutput || '')) return 'down';
  return 'unknown';
}

export function measurementOptions(url) {
  return { protocol: 'HTTPS', port: Number(url.port || 443),
    request: { method: 'GET', path: url.pathname, ...(url.search && { query: url.search.slice(1) }) } };
}

export async function measureOperators(targetUrl, selectedNetworks, marker) {
  const url = new URL(targetUrl);
  const { id } = await request(api, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'http', target: url.hostname, locations: selectedNetworks.map(({ asn }) => ({ country: 'RU', asn, limit: 1 })),
      measurementOptions: measurementOptions(url),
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
      return { asn, name, city: sample?.probe?.city, outcome: httpOutcome(result, marker), status,
        markerFound: result?.rawBody?.includes(marker), truncated: result?.truncated, timings: result?.timings };
    }) };
  }
  throw new Error('Globalping measurement still pending: ' + id);
}

// Globalping returns at most a prefix of each HTML document. Each monitoring
// server also downloads the entire response and checks the end of the document.
export async function measureFullPage(url, marker) {
  const probe = { key: 'full-page', name: standalone ? 'независимого сервера' : 'сервера Timeweb' };
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(12000), redirect: 'manual',
      headers: { accept: 'text/html', 'user-agent': 'DishfinderMonitorBot/1.0' } });
    const html = await response.text();
    const complete = /<\/html>\s*$/i.test(html);
    const markerFound = html.includes(marker) && (marker !== landingTitle || html.includes('id="landing"'));
    const hasHtml = /^text\/html\b/i.test(response.headers.get('content-type') || '');
    return { ...probe, outcome: response.status === 200 && hasHtml && complete && markerFound ? 'up' : 'down',
      status: response.status, complete, markerFound, bytes: Buffer.byteLength(html) };
  } catch (error) {
    return { ...probe, outcome: 'down', error: error.cause?.code || error.name };
  }
}

export function updateOperatorAlerts(routes, pending, { target, probes, id }) {
  for (const { asn, key = asn, name, outcome } of probes) {
    if (outcome === 'unknown') continue;
    const route = routes[key] ??= { failures: 0, down: false };
    route.failures = outcome === 'down' ? route.failures + 1 : 0;
    if (outcome === 'down' && route.failures < 2) continue;
    const down = outcome === 'down';
    if (route.down !== down) {
      pending.push(target + (down ? ' — две неуспешные проверки' : ' — доступ восстановлен') +
        (asn ? ' из сети ' + name + '. https://globalping.io/?measurement=' + id : ' при загрузке полной страницы с ' + name + '.'));
    }
    route.down = down;
  }
}

export async function checkRoute({ target, stateKey = target, url, networks, marker }, retryAt) {
  const [external, full] = await Promise.all([
    retryAt > Date.now()
      ? { probes: [], error: 'Globalping paused after HTTP 429', retryAt }
      : measureOperators(url, networks, marker).catch(error => ({ probes: [], error: error.message, retryAt: error.retryAt })),
    measureFullPage(url, marker),
  ]);
  return { target, stateKey, url, ...external, probes: [...external.probes, full] };
}

export function applyRouteReports(state, reports) {
  // An old, undelivered coverage warning must not be retried as an outage.
  state.pending = state.pending.filter(message => !message.endsWith(' — три цикла без полного результата внешних проверок.'));
  state.retryAt = 0;
  for (const report of reports) {
    const entry = state.targets[report.stateKey] ??= { routes: {}, missing: 0 };
    updateOperatorAlerts(entry.routes, state.pending, report);
    // Missing measurements remain visible in the journal and state, never in the owner's chat.
    entry.missing = report.error || report.probes.some(p => p.outcome === 'unknown') ? entry.missing + 1 : 0;
    state.retryAt = Math.max(state.retryAt, report.retryAt || 0);
  }
}

export function telegramReceipt(reply, expectedChat) {
  if (!reply?.ok || !Number.isSafeInteger(reply.result?.message_id) || reply.result.message_id <= 0 ||
      !reply.result.chat?.id || String(reply.result.chat.id) !== String(expectedChat)) {
    throw new Error('Telegram receipt missing or destination mismatch');
  }
  return { kind: 'telegram-alert-accepted', messageId: reply.result.message_id,
    destinationMatches: true, chatType: reply.result.chat.type };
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
  const reports = await Promise.all(routeTargets(cycle).map(route => checkRoute(route, state.retryAt)));
  state.legacyProbeCycle = (cycle + 1) % networks.length;
  for (const report of reports) console.log(JSON.stringify(report));
  applyRouteReports(state, reports);
  await save();
  while (state.pending.length) {
    const response = await fetch('https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'POST', signal: AbortSignal.timeout(12000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: process.env.OPS_ALERT_CHAT_ID, text: state.pending[0] }),
    });
    console.log(JSON.stringify(telegramReceipt(await response.json(), process.env.OPS_ALERT_CHAT_ID)));
    state.pending.shift();
    await save();
  }
}
