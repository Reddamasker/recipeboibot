import { productReport } from './product-analytics.js';
import { recordTaggedStart } from './tagged-bot-starts.js';
import { recoverDirectTelegramClick } from './landing-direct-links.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { randomBytes } from 'node:crypto';
import { parseMaxLandingPayload } from './max-landing-acquisition.js';
import { recordChatAdvertising } from './user-ad-attribution.js';
import { db } from './db.js';
import { config } from './config.js';
import { MAX_AD_PLACEMENT, MAX_AD_PAYLOAD, MAX_AD_NAME, maxAdvertisingLink } from './max-acquisition.js';
import { campaignPriceAssignment, DINNER_PRICE_EXPERIMENT } from './campaign-prices.js';
import { recipeActivityReport } from './recipe-activity.js';
import { trialJourneyReport } from './recipe-engagement.js';
import { RECIPE_FIRST_PLACEMENT, recipeFirstAdvertisingLink } from './recipe-first-acquisition.js';

db.exec(`CREATE TABLE IF NOT EXISTS acquisition_campaigns (
  slug TEXT PRIMARY KEY, name TEXT NOT NULL, impressions INTEGER, reach INTEGER,
  stats_updated_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS acquisition_clicks (
  token TEXT PRIMARY KEY, campaign TEXT NOT NULL REFERENCES acquisition_campaigns(slug),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS acquisition_clicks_campaign ON acquisition_clicks(campaign,created_at);
CREATE TABLE IF NOT EXISTS acquisition_starts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  campaign TEXT REFERENCES acquisition_campaigns(slug),
  click_token TEXT REFERENCES acquisition_clicks(token), started_at TEXT NOT NULL,
  is_returning INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS acquisition_starts_click_token ON acquisition_starts(click_token);`);
if (!db.prepare('PRAGMA table_info(acquisition_clicks)').all().some(column => column.name === 'tags_json')) {
  db.exec("ALTER TABLE acquisition_clicks ADD COLUMN tags_json TEXT NOT NULL DEFAULT '{}'");
}
db.exec('CREATE TABLE IF NOT EXISTS acquisition_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
db.prepare("INSERT OR IGNORE INTO acquisition_metadata(key,value) VALUES('tracking_since',?)").run(new Date().toISOString());

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const exists = table => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
const botUsername = () => config.testContour ? config.testBotUsername : 'Recipeboibot';
const slugPattern = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export function campaignLink(slug) {
  if (slug === RECIPE_FIRST_PLACEMENT) return recipeFirstAdvertisingLink();
  return slug === MAX_AD_PLACEMENT ? maxAdvertisingLink() : `${config.appUrl}/go/${slug}`;
}
export function createCampaign(slug, name = slug) {
  if (!slugPattern.test(slug || '') || slug === 'all') throw fail('Название ссылки: до 40 латинских букв, цифр, дефисов или подчёркиваний; all зарезервировано.');
  name = String(name || slug).trim();
  if (!name || name.length > 120) throw fail('Название размещения: от 1 до 120 символов.');
  db.prepare('INSERT OR IGNORE INTO acquisition_campaigns(slug,name,created_at) VALUES(?,?,?)').run(slug, name, new Date().toISOString());
  return db.prepare('SELECT * FROM acquisition_campaigns WHERE slug=?').get(slug);
}
function getCampaign(slug) {
  const campaign = db.prepare('SELECT * FROM acquisition_campaigns WHERE slug=?').get(slug);
  if (!campaign) throw fail('Рекламная ссылка не найдена. Создайте размещение в дашборде.', 404);
  return campaign;
}
export function setCampaignStats(slug, impressions, reach = null) {
  getCampaign(slug);
  if (!Number.isSafeInteger(impressions) || impressions < 0 || (reach !== null && (!Number.isSafeInteger(reach) || reach < 0 || reach > impressions))) throw fail('Укажите общее число показов и, если известно, охват. Охват не больше показов.');
  db.prepare('UPDATE acquisition_campaigns SET impressions=?,reach=?,stats_updated_at=? WHERE slug=?')
    .run(impressions, reach, new Date().toISOString(), slug);
}

// No IP addresses, user agents or cookies are persisted. A click is a request,
// not an identified person or proof that Telegram successfully opened.
export function isAdvertisingProbe({ method = 'GET', userAgent = '', purpose = '' } = {}) {
  return method === 'HEAD' || /bot\b|crawler|spider|preview|facebookexternalhit|slackbot|discordbot/i.test(userAgent) || /prefetch|preview/i.test(purpose);
}
export function advertisingRedirect(slug, { method = 'GET', userAgent = '', purpose = '', searchParams = new URLSearchParams() } = {}) {
  getCampaign(slug);
  if (slug === MAX_AD_PLACEMENT && ['GET', 'HEAD'].includes(method)) return maxAdvertisingLink();
  if (!['GET', 'HEAD'].includes(method)) throw fail('Метод не поддерживается', 405);
  if (isAdvertisingProbe({ method, userAgent, purpose })) return `https://t.me/${botUsername()}?start=dinner`;
  const token = randomBytes(18).toString('base64url');
  const tags = {};
  for (const [name, limit] of Object.entries({ utm_source: 64, utm_medium: 64, utm_campaign: 160, utm_content: 160, utm_term: 256, campaign_id: 64, adgroup_id: 64, phrase_id: 64, device: 32, yclid: 128 })) {
    const value = String(searchParams.get(name) || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, limit);
    if (value) tags[name] = value;
  }
  db.prepare('INSERT INTO acquisition_clicks(token,campaign,created_at,tags_json) VALUES(?,?,?,?)').run(token, slug, new Date().toISOString(), JSON.stringify(tags));
  return `https://t.me/${botUsername()}?start=ad_${token}`;
}

export function recordBotStart(user, text, at = new Date(), deliveryId = null) {
  const match = String(text).match(/^\/start(?:@[A-Za-z0-9_]+)?(?:\s+([A-Za-z0-9_-]{1,64}))?\s*$/i);
  if (!match) return;
  const payload = match[1] || '';
  const maxLanding = config.botPlatform === 'max' ? parseMaxLandingPayload(text) : null;
  if (maxLanding) {
    // First touch and timestamp stay immutable, including organic/returning users.
    db.exec('SAVEPOINT max_landing_start');
    try {
      createCampaign(maxLanding.campaign);
      db.prepare("INSERT OR IGNORE INTO acquisition_clicks(token,campaign,created_at,tags_json) VALUES(?,?,?,'{}')")
        .run(maxLanding.token, maxLanding.campaign, at.toISOString());
      const click = db.prepare('SELECT campaign FROM acquisition_clicks WHERE token=?').get(maxLanding.token);
      if (click.campaign !== maxLanding.campaign) throw new Error('MAX landing token campaign mismatch');
      recordTaggedStart(user, maxLanding.campaign, maxLanding.token, at, deliveryId);
      db.prepare('INSERT OR IGNORE INTO acquisition_starts(user_id,campaign,click_token,started_at,is_returning) VALUES(?,?,?,?,?)')
        .run(user.id, maxLanding.campaign, maxLanding.token, at.toISOString(), user.is_allowed ? 1 : 0);
      db.exec('RELEASE max_landing_start');
    } catch (error) { db.exec('ROLLBACK TO max_landing_start'); db.exec('RELEASE max_landing_start'); throw error; }
    recordChatAdvertising(user);
    campaignPriceAssignment(user.id, at);
    return;
  }
  if(payload.startsWith('lp_'))recoverDirectTelegramClick(payload.slice(3),at);
  const fromLanding = payload.startsWith('lp_') && exists('landing_visits') && db.prepare('SELECT 1 FROM landing_visits WHERE click_token=?').get(payload.slice(3));
  const click = payload.startsWith('ad_') || fromLanding ? db.prepare('SELECT * FROM acquisition_clicks WHERE token=?').get(payload.slice(3)) : null;
  // Static MAX deep links identify the campaign, not an individual advertising click.
  // Only the registered payload in the MAX contour can claim this attribution.
  const maxCampaign = config.botPlatform === 'max' && payload === MAX_AD_PAYLOAD
    ? createCampaign(MAX_AD_PLACEMENT, MAX_AD_NAME).slug : null;
  // First start attribution is immutable; existing accounts are is_returning visits.
  db.exec('SAVEPOINT tagged_start');
  try {
    recordTaggedStart(user, maxCampaign || click?.campaign, click?.token, at, deliveryId);
    db.prepare('INSERT OR IGNORE INTO acquisition_starts(user_id,campaign,click_token,started_at,is_returning) VALUES(?,?,?,?,?)')
      .run(user.id, maxCampaign || click?.campaign || null, click?.token || null, at.toISOString(), user.is_allowed ? 1 : 0);
    db.exec('RELEASE tagged_start');
  } catch (error) { db.exec('ROLLBACK TO tagged_start'); db.exec('RELEASE tagged_start'); throw error; }
  recordChatAdvertising(user);
  campaignPriceAssignment(user.id, at);
}

function recipeSources() {
  const sources = ["SELECT user_id,created_at AS at FROM recipes WHERE status IN ('ready','archived')"];
  if (exists('recipe_suggestions')) sources.push('SELECT user_id,created_at AS at FROM recipe_suggestions');
  if (exists('first_recipe_results')) {
    const completedTime = db.prepare('PRAGMA table_info(first_recipe_results)').all().some(c => c.name === 'completed_at') ? 'COALESCE(completed_at,started_at)' : 'started_at';
    sources.push(`SELECT user_id,${completedTime} AS at FROM first_recipe_results WHERE result_json IS NOT NULL`);
  }
  if (exists('dinner_events')) sources.push("SELECT user_id,created_at AS at FROM dinner_events WHERE event='recommendation_shown'");
  return sources.join(' UNION ALL ');
}
function selectedRecipeTimes() {
  const sources = [];
  if (exists('dinner_events')) sources.push("SELECT user_id,created_at AS at FROM dinner_events WHERE event IN ('recommendation_accepted','dinner_recommendation_accepted')");
  if (exists('first_recipe_selections')) sources.push("SELECT user_id,selected_at AS at FROM first_recipe_selections WHERE source='dinner'");
  // Older clients also persisted their explicit dinner choice here.
  if (exists('first_dinner_previews') && exists('first_recipe_results')) sources.push("SELECT p.user_id,COALESCE(r.completed_at,r.started_at) AS at FROM first_dinner_previews p JOIN first_recipe_results r ON r.user_id=p.user_id WHERE p.selected_id IS NOT NULL");
  return new Map(sources.length ? db.prepare('SELECT user_id,MIN(at) AS at FROM (' + sources.join(' UNION ALL ') + ') GROUP BY user_id').all().map(r => [r.user_id, r.at]) : []);
}
const percentage = (count, base) => base ? Number((100 * count / base).toFixed(1)) : null;

function priceExperimentReport(cohort, recipeTimes, trialTimes, paidTimes, classifiedPayments, at) {
  const experiment = DINNER_PRICE_EXPERIMENT;
  const assignments = new Map(db.prepare('SELECT * FROM campaign_price_assignments WHERE experiment_key=?').all(experiment.key).map(row => [row.user_id, row]));
  const trials = new Map((exists('user_trials') ? db.prepare('SELECT user_id,expires_at FROM user_trials').all() : []).map(row => [row.user_id, row]));
  const payments = new Map();
  for (const order of classifiedPayments ? db.prepare("SELECT user_id,amount_kopeks,period_months,promo_code,paid_at FROM payment_orders WHERE status='paid' AND is_test=0").all() : []) {
    if (!payments.has(order.user_id)) payments.set(order.user_id, []);
    payments.get(order.user_id).push(order);
  }
  const rows = ['A', 'B'].map(variant => ({ variant, starts: 0, firstRecipe: 0, trial: 0, exposed: 0, paid: 0,
    maturedTrials: 0, maturedPaid: 0, monthlyPaid: 0, threeMonthsPaid: 0, promoPaid: 0, revenueRub: 0 }));
  for (const user of cohort) {
    const assignment = assignments.get(user.id);
    if (!assignment || !user.started_at) continue;
    const row = rows.find(row => row.variant === assignment.variant);
    row.starts++;
    if (assignment.exposed_at) row.exposed++;
    if (recipeTimes.get(user.id) >= user.started_at) row.firstRecipe++;
    if (trialTimes.get(user.id) >= user.started_at) row.trial++;
    const paid = (payments.get(user.id) || []).filter(order => order.paid_at >= user.started_at);
    if (paidTimes.get(user.id) >= user.started_at) row.paid++;
    const matured = trialTimes.get(user.id) >= user.started_at && trials.get(user.id)?.expires_at <= at;
    if (matured) { row.maturedTrials++; if (paid.length) row.maturedPaid++; }
    if (paid.some(order => order.period_months === 1)) row.monthlyPaid++;
    if (paid.some(order => order.period_months === 3)) row.threeMonthsPaid++;
    if (paid.some(order => order.promo_code === experiment.promoCode)) row.promoPaid++;
    row.revenueRub += paid.reduce((sum, order) => sum + order.amount_kopeks / 100, 0);
  }
  for (const row of rows) {
    row.revenueRub = Number(row.revenueRub.toFixed(2));
    row.revenuePerUserRub = row.starts ? Number((row.revenueRub / row.starts).toFixed(2)) : null;
    row.paidFromStart = percentage(row.paid, row.starts);
    row.maturedPaidFromTrial = percentage(row.maturedPaid, row.maturedTrials);
  }
  return { ...experiment, allocationPercent: 50, promoOneTime: true, promoPublic: true, rows };
}

export function funnelReport(slug = 'all', snapshot = {}) {
  const campaign = slug === 'all' ? null : getCampaign(slug);
  const cohort = campaign
    ? db.prepare(`SELECT u.id,u.created_at,s.started_at,s.click_token FROM acquisition_starts s JOIN users u ON u.id=s.user_id
        WHERE s.campaign=? AND s.is_returning=0 AND ${analyticsUserCondition}`).all(slug, ...analyticsExcludedIds)
    : db.prepare(`SELECT u.id,u.created_at,CASE WHEN s.is_returning=0 THEN s.started_at END AS started_at,CASE WHEN s.is_returning=0 THEN s.click_token END AS click_token FROM users u LEFT JOIN acquisition_starts s ON s.user_id=u.id
        WHERE (u.is_allowed=1 OR s.user_id IS NOT NULL) AND ${analyticsUserCondition}`).all(...analyticsExcludedIds);
  // App authentication is distinct from starting a chat. Include authenticated
  // app-only accounts in product metrics without manufacturing bot starts.
  const productCohort = campaign ? cohort : [...cohort, ...db.prepare(`SELECT u.id,u.created_at FROM users u
    WHERE u.is_allowed<>1 AND NOT EXISTS(SELECT 1 FROM acquisition_starts s WHERE s.user_id=u.id)
      AND EXISTS(SELECT 1 FROM product_events p WHERE p.user_id=u.id AND p.event='operation_finished' AND p.step='boot')
      AND ${analyticsUserCondition}`).all(...analyticsExcludedIds)];
  const recipeTimes = new Map(db.prepare(`SELECT user_id,MIN(at) AS at FROM (${recipeSources()}) GROUP BY user_id`).all().map(r => [r.user_id, r.at]));
  const trialTimes = new Map((exists('user_trials') ? db.prepare('SELECT user_id,starts_at AS at FROM user_trials').all() : []).map(r => [r.user_id, r.at]));
  const classifiedPayments = exists('payment_orders') && db.prepare('PRAGMA table_info(payment_orders)').all().some(c => c.name === 'is_test');
  const paidTimes = new Map((classifiedPayments ? db.prepare("SELECT user_id,MIN(paid_at) AS at FROM payment_orders WHERE status='paid' AND is_test=0 GROUP BY user_id").all() : []).map(r => [r.user_id, r.at]));
  const excludedPayments = exists('payment_orders') ? db.prepare(classifiedPayments
    ? `SELECT user_id,is_test FROM payment_orders WHERE status='paid' AND (is_test=1 OR is_test IS NULL) GROUP BY user_id,is_test`
    : `SELECT DISTINCT user_id,NULL AS is_test FROM payment_orders WHERE status='paid'`).all() : [];
  const ids = new Set(cohort.map(u => u.id));
  const selectionTimes = selectedRecipeTimes();
  const totals = { starts: cohort.length, firstRecipe: 0, selectedRecipe: 0, trial: 0, paid: 0 };
  const ordered = { starts: cohort.length, firstRecipe: 0, selectedRecipe: 0, trial: 0, paid: 0 };
  let selectedTrials = 0;
  const clickRows = db.prepare(`SELECT token,campaign,tags_json FROM acquisition_clicks ${campaign ? 'WHERE campaign=?' : ''}`).all(...(campaign ? [slug] : []));
  const groups = new Map(), clickGroups = new Map();
  for (const click of clickRows) {
    const tags = JSON.parse(click.tags_json);
    const values = [click.campaign, ...['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'].map(key => tags[key] || '')];
    const key = JSON.stringify(values);
    if (!groups.has(key)) groups.set(key, { placement: values[0], source: values[1], medium: values[2], campaign: values[3], ad: values[4], keyword: values[5], clicks: 0, starts: 0, firstRecipe: 0, selectedRecipe: 0, trial: 0, paid: 0 });
    const group = groups.get(key); group.clicks++; clickGroups.set(click.token, group);
  }
  for (const user of cohort) {
    const recipe = recipeTimes.get(user.id), selected = selectionTimes.get(user.id), trial = trialTimes.get(user.id), paid = paidTimes.get(user.id);
    const afterStart = time => Boolean(time && (!campaign || time >= user.started_at));
    const group = clickGroups.get(user.click_token);
    if (group) group.starts++;
    if (afterStart(recipe)) totals.firstRecipe++;
    if (afterStart(selected)) { totals.selectedRecipe++; if (group) group.selectedRecipe++; }
    if (afterStart(trial)) totals.trial++;
    if (afterStart(paid)) totals.paid++;
    if (afterStart(recipe)) {
      ordered.firstRecipe++;
      if (group && recipe >= user.started_at) group.firstRecipe++;
      if (afterStart(selected) && selected >= recipe) ordered.selectedRecipe++;
      // A successful direct request or a trial from the dinner preview does not
      // require accepting a dinner option. Choice is an optional side metric.
      if (afterStart(trial) && trial >= recipe) {
        ordered.trial++;
        if (afterStart(selected) && selected >= recipe && trial >= selected) selectedTrials++;
        if (group && recipe >= user.started_at) group.trial++;
        if (afterStart(paid) && paid >= trial) { ordered.paid++; if (group && recipe >= user.started_at) group.paid++; }
      }
    }
  }
  const clicks = db.prepare(`SELECT COUNT(*) AS count FROM acquisition_clicks ${campaign ? 'WHERE campaign=?' : ''}`).get(...(campaign ? [slug] : [])).count;
  const convertedClicks = campaign ? db.prepare(`SELECT COUNT(DISTINCT COALESCE(s.click_token,s.user_id)) AS count FROM acquisition_starts s JOIN users u ON u.id=s.user_id WHERE s.campaign=? AND s.is_returning=0 AND ${analyticsUserCondition}`).get(slug, ...analyticsExcludedIds).count : null;
  const campaigns = db.prepare('SELECT slug,name,impressions,reach FROM acquisition_campaigns ORDER BY created_at').all();
  // Summing reach across placements would count overlapping people repeatedly.
  const impressions = campaign ? campaign.impressions : campaigns.length && campaigns.every(c => c.impressions !== null) ? campaigns.reduce((sum, c) => sum + c.impressions, 0) : null;
  return {
    generatedAt: new Date().toISOString(), trackingSince: db.prepare("SELECT value FROM acquisition_metadata WHERE key='tracking_since'").get().value,
    contour: config.testContour ? 'test' : 'main', preview: config.dashboardPreview, campaign: campaign || null, campaigns,
    impressions, reach: campaign?.reach ?? null, clicks, totals, ordered, selectedTrials,
    recipeActivity: recipeActivityReport(cohort, Boolean(campaign)),
    trialJourney: trialJourneyReport(cohort, Boolean(campaign)),
    productAnalytics: { platforms: [productReport(productCohort, Boolean(campaign), new Date().toISOString(), campaign?.slug || null, snapshot)] },
    attribution: [...groups.values()].sort((a, b) => b.clicks - a.clicks),
    priceExperiment: !campaign || DINNER_PRICE_EXPERIMENT.campaigns.includes(campaign.slug)
      ? priceExperimentReport(cohort, recipeTimes, trialTimes, paidTimes, classifiedPayments, new Date().toISOString()) : null,
    convertedClicks,
    conversions: { clickFromImpression: percentage(clicks, impressions), startFromClick: campaign ? percentage(convertedClicks, clicks) : null,
      firstRecipeFromStart: percentage(ordered.firstRecipe, ordered.starts), selectionFromRecipe: percentage(ordered.selectedRecipe, ordered.firstRecipe), trialAfterSelection: percentage(selectedTrials, ordered.selectedRecipe), trialAfterRecipe: percentage(ordered.trial, ordered.firstRecipe), paidAfterTrial: percentage(ordered.paid, ordered.trial) },
    returningStarts: campaign ? db.prepare(`SELECT COUNT(*) AS count FROM acquisition_starts s JOIN users u ON u.id=s.user_id WHERE s.campaign=? AND s.is_returning=1 AND ${analyticsUserCondition}`).get(slug, ...analyticsExcludedIds).count : null,
    historicalStartsWithoutDate: cohort.filter(u => !u.started_at).length,
    testPaidUsers: excludedPayments.filter(p => p.is_test === 1 && ids.has(p.user_id)).length,
    unclassifiedPaidUsers: excludedPayments.filter(p => p.is_test === null && ids.has(p.user_id)).length
  };
}
