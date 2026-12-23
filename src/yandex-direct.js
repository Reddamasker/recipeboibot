import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { createHash } from 'node:crypto';
import { db } from './db.js';
import { config } from './config.js';
import { createCampaign, funnelReport } from './funnel.js';
import { log } from './log.js';
import { MAX_AD_PLACEMENT, MAX_AD_NAME, maxAdvertisingLink } from './max-acquisition.js';
import { RECIPE_FIRST_PLACEMENT, RECIPE_FIRST_NAME, recipeFirstAdvertisingLink } from './recipe-first-acquisition.js';

export const DIRECT_REPORT_URL = 'https://api.direct.yandex.com/json/v501/reports';
export const DIRECT_SYNC_INTERVAL_MS = 5 * 60 * 1000;
const fields = ['CampaignId', 'Impressions', 'Clicks', 'Cost'];
db.exec(`CREATE TABLE IF NOT EXISTS acquisition_direct_stats (
  slug TEXT PRIMARY KEY REFERENCES acquisition_campaigns(slug), campaign_id TEXT NOT NULL,
  impressions INTEGER, clicks INTEGER, cost_kopeks INTEGER, synced_at TEXT,
  attempted_at TEXT, status TEXT NOT NULL DEFAULT 'waiting', error TEXT
);`);

export function directImportSettings(slug = config.yandexDirectPlacement) {
  if (slug === 'ya-product-rsya-202611') return { token: config.yandexDirectToken, login: config.yandexDirectLogin,
    campaignId: config.yandexDirectRsyaCampaignId, slug, name: 'РСЯ — рецепты, меню и покупки, ноябрь 2026' };
  if (slug === 'ya-product-landing-202611') return { token: config.yandexDirectToken, login: config.yandexDirectLogin,
    campaignId: config.yandexDirectProductCampaignId, slug, name: 'Яндекс — рецепты, меню и покупки, ноябрь 2026' };
  if (slug === RECIPE_FIRST_PLACEMENT) return { token: config.yandexDirectToken, login: config.yandexDirectLogin,
    campaignId: config.yandexDirectRecipeFirstCampaignId, slug, name: RECIPE_FIRST_NAME };
  if (slug === MAX_AD_PLACEMENT) return { token: config.yandexDirectToken, login: config.yandexDirectLogin,
    campaignId: config.yandexDirectMaxCampaignId, slug, name: MAX_AD_NAME };
  if (slug === 'ya-dinner-outside-202610') return { token: config.yandexDirectToken, login: config.yandexDirectLogin,
    campaignId: config.yandexDirectOutsideCampaignId, slug, name: 'Яндекс — ужин вне РФ, октябрь 2026' };
  if (slug === 'ya-dinner-landing-202610') return { token: config.yandexDirectToken, login: config.yandexDirectLogin,
    campaignId: config.yandexDirectLandingCampaignId, slug, name: 'Яндекс — ужин через лендинг, октябрь 2026' };
  if (slug !== config.yandexDirectPlacement) throw new Error('Кампания не подключена к импорту Директа');
  return { token: config.yandexDirectToken, login: config.yandexDirectLogin,
    campaignId: config.yandexDirectCampaignId, slug: config.yandexDirectPlacement };
}
export function directImportStatus(slug) {
  const row = db.prepare('SELECT * FROM acquisition_direct_stats WHERE slug=?').get(slug);
  if (!row) return null;
  return { campaignId: row.campaign_id, impressions: row.impressions, clicks: row.clicks,
    costRub: row.cost_kopeks === null ? null : row.cost_kopeks / 100,
    cpcRub: row.clicks ? Number((row.cost_kopeks / 100 / row.clicks).toFixed(2)) : null,
    syncedAt: row.synced_at, attemptedAt: row.attempted_at, status: row.status, error: row.error,
    includesVat: true, reachAvailable: false };
}
function aggregateDirectStats(rows) {
  // A placement alias must not count the same external campaign twice.
  const byCampaign = new Map();
  for (const row of rows) {
    const previous = byCampaign.get(row.campaignId);
    if (!previous || (row.syncedAt || '') >= (previous.syncedAt || '')) byCampaign.set(row.campaignId, row);
  }
  const available = [...byCampaign.values()].filter(row => [row.impressions, row.clicks, row.costRub].every(value => value !== null));
  const sum = key => available.length ? available.reduce((total, row) => total + row[key], 0) : null;
  const clicks = sum('clicks'), impressions = sum('impressions');
  const costRub = available.length ? available.reduce((total, row) => total + Math.round(row.costRub * 100), 0) / 100 : null;
  const times = available.map(row => row.syncedAt).filter(Boolean).sort();
  const errors = rows.filter(row => row.status === 'error');
  return { aggregate: true, campaignId: null, campaignCount: byCampaign.size, includedCampaignCount: available.length,
    impressions, clicks, costRub, cpcRub: clicks ? Number((costRub / clicks).toFixed(2)) : null,
    syncedAt: times[0] || null, attemptedAt: rows.map(row => row.attemptedAt).filter(Boolean).sort().at(-1) || null,
    status: errors.length ? 'error' : rows.some(row => row.status === 'waiting') ? 'waiting' : 'ready',
    error: errors.length === rows.length && errors.length && errors.every(row => row.error === errors[0].error)
      ? errors[0].error : errors.length ? 'Часть кампаний не обновилась. Последние доступные данные сохранены.' : null,
    includesVat: true, reachAvailable: false };
}
export function dashboardFunnelReport(slug = 'all') {
  const report = funnelReport(slug);
  report.linkRequests = slug === MAX_AD_PLACEMENT ? null : report.clicks;
  const imported = new Map(report.campaigns.map(campaign => [campaign.slug, directImportStatus(campaign.slug)]));
  report.campaigns = report.campaigns.map(campaign => ({ ...campaign, statsSource: imported.get(campaign.slug) ? 'direct' : 'manual',
    ...(campaign.slug === MAX_AD_PLACEMENT ? { link: maxAdvertisingLink(), platform: 'max' } : {}),
    ...(campaign.slug === RECIPE_FIRST_PLACEMENT ? { link: recipeFirstAdvertisingLink() } : {}),
    ...(['ya-product-landing-202611', 'ya-product-rsya-202611'].includes(campaign.slug)
      ? { link: 'https://dishfinder.ru/?campaign=' + campaign.slug } : {}) }));
  const scope = report.campaign ? [report.campaign] : report.campaigns;
  const hasDirect = scope.some(campaign => imported.get(campaign.slug));
  report.clickSource = hasDirect ? 'direct' : 'link';
  if (hasDirect) {
    // Advertising totals cover imported Direct campaigns; organic URL requests
    // remain separate and cannot erase or inflate the advertising statistics.
    const campaigns = scope.filter(campaign => imported.get(campaign.slug));
    const rows = campaigns.map(campaign => imported.get(campaign.slug));
    const stats = report.campaign ? rows[0] : aggregateDirectStats(rows);
    report.directStats = stats;
    report.impressions = stats.impressions;
    report.clicks = stats.clicks;
    report.advertisingCoverage = { campaignCount: stats.aggregate ? stats.campaignCount : rows.length,
      includedCampaignCount: report.campaign ? Number(stats.clicks !== null) : stats.includedCampaignCount };
    if (!report.campaign) {
      const included = campaigns.filter(campaign => {
        const row = imported.get(campaign.slug);
        return [row.impressions, row.clicks, row.costRub].every(value => value !== null);
      }).map(campaign => campaign.slug);
      report.convertedClicks = included.length ? db.prepare(`SELECT COUNT(DISTINCT s.click_token) AS count
        FROM acquisition_starts s JOIN users u ON u.id=s.user_id
        JOIN acquisition_clicks c ON c.token=s.click_token AND c.campaign=s.campaign
        WHERE s.campaign IN (${included.map(() => '?').join(',')}) AND s.is_returning=0
        AND ${analyticsUserCondition}`).get(...included, ...analyticsExcludedIds).count : null;
    }
    report.conversions.clickFromImpression = report.clicks !== null && report.impressions
      ? Number((100 * report.clicks / report.impressions).toFixed(1)) : null;
    report.conversions.startFromClick = report.clicks
      ? Number((100 * report.convertedClicks / report.clicks).toFixed(1)) : null;
  } else {
    // Requests to a redirect are not confirmed advertising clicks or CTR.
    report.conversions.clickFromImpression = null;
  }
  if (!hasDirect) report.directStats = report.campaign ? null : directImportStatus(config.yandexDirectPlacement);
  const defaultPlacement = config.yandexDirectRecipeFirstCampaignId
    && imported.get(RECIPE_FIRST_PLACEMENT)?.campaignId === config.yandexDirectRecipeFirstCampaignId
    ? RECIPE_FIRST_PLACEMENT : config.yandexDirectPlacement;
  report.defaultCampaign = imported.get(defaultPlacement) ? defaultPlacement : null;
  return report;
}
function configuredDirectSettings() {
  return [config.yandexDirectPlacement, ...(config.yandexDirectLandingCampaignId ? ['ya-dinner-landing-202610'] : []),
    ...(config.yandexDirectOutsideCampaignId ? ['ya-dinner-outside-202610'] : []),
    ...(config.yandexDirectMaxCampaignId ? [MAX_AD_PLACEMENT] : []),
    ...(config.yandexDirectRecipeFirstCampaignId ? [RECIPE_FIRST_PLACEMENT] : []),
    ...(config.yandexDirectProductCampaignId ? ['ya-product-landing-202611'] : []),
    ...(config.yandexDirectRsyaCampaignId ? ['ya-product-rsya-202611'] : [])].map(slug => directImportSettings(slug));
}
export async function syncDirectCampaigns(slug = 'all', options = {}) {
  if (slug !== 'all') return syncDirectStats({ ...options, settings: directImportSettings(slug) });
  const results = await Promise.allSettled(syncTargets(configuredDirectSettings(), options));
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return { campaigns: results.map(result => result.value) };
}
export function directReportRequest(campaignId, at = new Date()) {
  const ids = [...new Set([campaignId].flat().map(String))];
  if (!ids.length || ids.some(id => !/^[1-9]\d{0,15}$/.test(id))) throw new Error('Неверный ID кампании Директа');
  const params = { SelectionCriteria: { Filter: [{ Field: 'CampaignId', Operator: ids.length > 1 ? 'IN' : 'EQUALS', Values: ids }] },
    FieldNames: fields, ReportType: 'CAMPAIGN_PERFORMANCE_REPORT', DateRangeType: 'ALL_TIME',
    Format: 'TSV', IncludeVAT: 'YES' };
  // Each import gets a new report; retries within that import keep the same request.
  params.ReportName = `recipes-${createHash('sha256').update(JSON.stringify(params) + at.toISOString()).digest('hex').slice(0, 24)}`;
  return { params };
}

class ReportError extends Error {}
const emptyTotals = () => ({ impressions: 0, clicks: 0, costKopeks: 0 });
export function parseDirectReport(text, campaignId) {
  return parseCampaignRows(text, [String(campaignId)]).get(String(campaignId)) ?? emptyTotals();
}
function parseCampaignRows(text, ids) {
  const lines = String(text).replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (lines.shift() !== fields.join('\t')) throw new ReportError('Неверный заголовок отчёта Директа');
  const rows = new Map();
  for (const line of lines.filter(Boolean)) {
    const values = line.split('\t');
    const id = values[0];
    if (values.length !== 4 || !ids.includes(id) || rows.has(id)) throw new ReportError('Неверная кампания или структура отчёта Директа');
    const [impressions, clicks] = values.slice(1, 3).map(value => /^\d+$/.test(value) ? Number(value) : NaN);
    if (!/^\d+(?:\.\d{1,2})?$/.test(values[3])) throw new ReportError('Неверная сумма отчёта Директа');
    const costKopeks = Math.round(Number(values[3]) * 100);
    if (![impressions, clicks, costKopeks].every(value => Number.isSafeInteger(value) && value >= 0)) throw new ReportError('Неверные числа отчёта Директа');
    rows.set(id, { impressions, clicks, costKopeks });
  }
  return rows;
}

const running = new Map();
let timer = null;
export function syncDirectStats({ settings = directImportSettings(), ...options } = {}) {
  return syncTargets([settings], options)[0];
}
const targetKey = target => `${target.slug}:${target.campaignId}`;
function syncTargets(targets, options) {
  // A manual refresh can overlap the timer in either order. Join existing
  // imports per placement and request just the remaining IDs in one report.
  const unique = new Map(targets.map(target => [targetKey(target), target]));
  const fresh = [...unique.values()].filter(target => !running.has(targetKey(target)));
  if (fresh.length) {
    const batch = importReport(fresh, options);
    for (const target of fresh) {
      const key = targetKey(target);
      const result = batch.then(pending => {
        const status = directImportStatus(target.slug);
        if (status.status === 'error') throw new ReportError(status.error);
        return pending ? { ...status, pending: true } : status;
      }).finally(() => running.delete(key));
      running.set(key, result);
    }
  }
  return targets.map(target => running.get(targetKey(target)));
}

async function fetchRows({ token, login }, request, { transport = fetch, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const body = JSON.stringify(request);
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await transport(DIRECT_REPORT_URL, { method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${token}`, ...(login ? { 'Client-Login': login } : {}), 'Content-Type': 'application/json; charset=utf-8',
        'Accept-Language': 'ru', processingMode: 'auto', returnMoneyInMicros: 'false', skipReportHeader: 'true', skipColumnHeader: 'false', skipReportSummary: 'true' },
      body });
    if (response.status === 200) return parseCampaignRows(await response.text(), request.params.SelectionCriteria.Filter[0].Values);
    const retryMs = Math.min(30000, Math.max(1000, Number(response.headers.get('retryIn')) * 1000 || 5000));
    if ([201, 202].includes(response.status)) {
      if (attempt === 3) return null;
      await wait(retryMs);
      continue;
    }
    // Never log or persist the response body. It may contain credentials.
    let code;
    try { code = String((await response.json()).error?.error_code); } catch {}
    if (code === '58') throw new ReportError('Заявка API ожидает одобрения Яндекса. Импорт продолжит проверку автоматически.');
    if (code === '56' || code === '9000') {
      if (attempt === 3) throw new ReportError(code === '56'
        ? 'Директ ограничил частоту запросов. Последние данные сохранены.'
        : 'Очередь отчётов Директа заполнена. Последние данные сохранены.');
      await wait(Math.max(11000, retryMs));
      continue;
    }
    throw new ReportError(`Директ не отдал статистику (HTTP ${response.status}). Последние данные сохранены.`);
  }
}

function saveReport(targets, rows, timestamp, markError) {
  const saveCampaign = db.prepare('UPDATE acquisition_campaigns SET impressions=?,reach=NULL,stats_updated_at=? WHERE slug=?');
  const saveStats = db.prepare(`UPDATE acquisition_direct_stats SET impressions=?,clicks=?,cost_kopeks=?,synced_at=?,status='ready',error=NULL WHERE slug=?`);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const { slug, campaignId } of targets) {
      let totals = rows.get(String(campaignId));
      if (!totals) {
        // Direct omits campaigns without activity. Never erase a non-empty
        // all-time history when its row goes missing.
        const previous = directImportStatus(slug);
        if (previous.impressions || previous.clicks || previous.costRub) {
          markError.run('В отчёте Директа нет кампании с историей. Последние данные сохранены.', slug);
          continue;
        }
        totals = emptyTotals();
      }
      saveCampaign.run(totals.impressions, timestamp, slug);
      saveStats.run(totals.impressions, totals.clicks, totals.costKopeks, timestamp, slug);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

async function importReport(targets, options) {
  if (!targets[0].token) throw new Error('Доступ к API Директа ещё не подключён');
  const at = options.at ?? new Date();
  const request = directReportRequest(targets.map(target => target.campaignId), at);
  const timestamp = at.toISOString();
  const markWaiting = db.prepare(`INSERT INTO acquisition_direct_stats(slug,campaign_id,attempted_at,status) VALUES(?,?,?,'waiting')
    ON CONFLICT(slug) DO UPDATE SET campaign_id=excluded.campaign_id,attempted_at=excluded.attempted_at,status='waiting',error=NULL`);
  const markError = db.prepare("UPDATE acquisition_direct_stats SET status='error',error=? WHERE slug=?");
  for (const { slug, name, campaignId } of targets) {
    createCampaign(slug, name || slug);
    markWaiting.run(slug, String(campaignId), timestamp);
  }
  try {
    const rows = await fetchRows(targets[0], request, options);
    if (!rows) return true;
    saveReport(targets, rows, timestamp, markError);
    return false;
  } catch (cause) {
    const message = cause instanceof ReportError ? cause.message : 'Не удалось обновить статистику Директа. Последние данные сохранены.';
    for (const { slug } of targets) markError.run(message, slug);
    throw new Error(message);
  }
}
export function startDirectScheduler() {
  if (timer || !config.yandexDirectToken || config.testContour || config.dashboardPreview) return;
  const tick = () => {
    void syncDirectCampaigns('all').catch(error => log('warn', 'direct_import_failed', { error }));
  };
  void tick();
  timer = setInterval(tick, DIRECT_SYNC_INTERVAL_MS); timer.unref?.();
}
export function stopDirectScheduler() { if (timer) clearInterval(timer); timer = null; }
