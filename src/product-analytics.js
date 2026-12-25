import { productContext as context, markProductError } from './product-context.js';
import { randomUUID } from 'node:crypto';
import { catalogGenerationReport, validCatalogGenerationReport } from './catalog-generation-report.js';
import { searchReport, validSearchReport } from './catalog-search-report.js';
import { chatCatalogReport, validChatCatalogReport } from './chat-catalog-analytics.js';
import { validPickAction, pickReport, validPickReport } from './recipe-pick-analytics.js';
import { picksEnabled } from './recipe-picks.js';
import { validFilterAction, filterReport, validFilterReport } from './catalog-filter-analytics.js';
import { db } from './db.js';
import { familyWebReport, familyWebReportEnabled } from './family-web-analytics.js';
import { familyAdReport } from './family-ad-report.js';
import { config } from './config.js';
import { trialReminderReport } from './trial-reminders.js';
import { trialDigestReport } from './trial-digest-store.js';
import { catalogJourney, catalogJourneyPublicEvents, recordCatalogJourneyPublic, catalogJourneyReport, validCatalogJourneyReport } from './catalog-journey-analytics.js';
import { catalogDetailPublicEvents, catalogDetailEventFields } from './catalog-detail-analytics.js';
import { menuFields } from './menu-activity.js';
import {recordFulfillmentWeek,markFulfillmentIssue} from './family-fulfillment.js';
import { workspaceClientEvents, workspaceEventFields, workspaceSavedFields, workspaceReport, validWorkspaceReport } from './workspace-analytics.js';

// No message text, queries, URLs, credentials, or provider payloads belong here.
export const clientEvents = ['screen_view', 'step_submit', 'plan_selected', 'checkout_clicked', 'provider_opened', 'client_error', 'request_started', 'request_visible', 'request_preview_visible', 'telemetry_health', 'telemetry_receipt', 'filter_action', 'welcome_path', ...(picksEnabled?['pick_action']:[]), ...workspaceClientEvents, 'menu_observation'];
const benefitsEvents = ['benefits_view', 'benefits_close', 'benefits_cta'];
export const publicEvents = ['catalog_list', 'catalog_search', 'catalog_empty', 'catalog_filter', 'catalog_open', 'catalog_favorite_add', 'catalog_favorite_remove', 'catalog_share', 'catalog_print', ...benefitsEvents, ...catalogJourneyPublicEvents, ...catalogDetailPublicEvents, 'client_error', 'telemetry_health'];
import { validWelcomeEvent, welcomePathReport, validWelcomePaths } from './welcome-path-analytics.js';
const goalSteps = ['goal_today', 'goal_dish', 'goal_week', 'goal_catalog'];
const welcomeSteps = ['welcome_collection', 'welcome_discover', 'import_sources'];
export const steps = ['boot', 'home', 'request', 'onboarding', 'household', 'time', 'exclusions', 'taste', 'intake', 'confirmation', 'notifications', 'collection', 'benefits', 'trial', 'offer', 'checkout', 'payment_result', 'recipe', 'import', 'catalog', 'other'];
const idPattern = /^[a-zA-Z0-9_-]{16,80}$/;
const exists = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
db.exec(`CREATE TABLE IF NOT EXISTS product_events (
 id TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
 event TEXT NOT NULL, step TEXT NOT NULL, flow_id TEXT, duration_ms INTEGER,
 detail_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(subject,id));
 CREATE INDEX IF NOT EXISTS product_events_user_time ON product_events(user_id,created_at);
 CREATE TABLE IF NOT EXISTS product_analytics_metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('tracking_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('catalog_benefits_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('request_latency_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('forward_guide_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('photo_imports_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('workspace_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('workspace_interactions_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('smart_plan_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('family_menu_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('app_entry_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('catalog_filters_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('catalog_generation_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('catalog_cover_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('catalog_search_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('chat_catalog_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('welcome_goals_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('catalog_entry_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('welcome_paths_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('video_nutrition_since',?)").run(new Date().toISOString());
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('menu_intent_since',?)").run(new Date().toISOString());
export const productTrackingSince = () => db.prepare("SELECT value FROM product_analytics_metadata WHERE key='tracking_since'").get().value;
export const workspaceTrackingSince = () => db.prepare("SELECT value FROM product_analytics_metadata WHERE key='workspace_since'").get().value;
export const workspaceInteractionsTrackingSince = () => db.prepare("SELECT value FROM product_analytics_metadata WHERE key='workspace_interactions_since'").get()?.value || null;
const smartPlanTrackingSince = () => db.prepare("SELECT value FROM product_analytics_metadata WHERE key='smart_plan_since'").get().value;
const menuStart = new Date().toISOString();
function menuTrackingSince(key) {
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)').run(key,menuStart);
  return db.prepare('SELECT value FROM product_analytics_metadata WHERE key=?').get(key).value;
}
const unifiedSince=menuTrackingSince('unified_menu_since');
menuTrackingSince('menu_activity_since');
const estimateSince=menuTrackingSince('family_bot_estimate_since');
const recipesSince=menuTrackingSince('personal_menu_since');
const familyMenuTrackingSince = () => db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_menu_since'").get().value;
db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('import_queue_since',?)").run(new Date().toISOString());
if(picksEnabled)db.prepare("INSERT OR IGNORE INTO product_analytics_metadata VALUES('picks_since',?)").run(new Date().toISOString());
let writeFailures = 0;
export function recordProduct(userId, event, { id = randomUUID(), visitor = null, step = 'other', flowId = null, durationMs = null, detail = {}, at = new Date().toISOString() } = {}) {
  try {
    if (event === 'workspace_saved') {
      if (!userId) return false;
      detail = workspaceSavedFields({ step, flowId, durationMs, detail });
    }
    return Boolean(db.prepare('INSERT OR IGNORE INTO product_events VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, userId ? 'u:' + userId : 'v:' + visitor, userId || null, event, step, flowId, durationMs, JSON.stringify(detail), at).changes);
  } catch { writeFailures++; return false; } // Analytics must not break the product.
}
export function acceptProductEvents(userId, input) {
  const invalid = () => { throw Object.assign(new Error('Неверное событие аналитики'), { status: 400 }); };
  if (!input || !Array.isArray(input.events) || input.events.length < 1 || input.events.length > 30) return invalid();
  if (!userId && !idPattern.test(input.visitor || '')) return invalid();
  // Validate the entire batch before writing; retries use the same event IDs.
  const rows = input.events.map(row => {
    if (!idPattern.test(row.id || '') || !(userId ? clientEvents : publicEvents).includes(row.event)
      || (!steps.includes(row.step) && !welcomeSteps.includes(row.step) && row.step!=='forward_guide' && !(userId && row.event==='screen_view' && goalSteps.includes(row.step))) || (row.flowId != null && !idPattern.test(row.flowId))) return invalid();
    if (benefitsEvents.includes(row.event) && (row.step !== 'catalog' || !idPattern.test(row.flowId || '')
      || row.event !== 'benefits_view' && row.durationMs == null)) return invalid();
    const detail = { ...catalogDetailEventFields(row), ...workspaceEventFields(row), ...menuFields(row) };
    if(row.search!==undefined){
      if(!userId||row.step!=='other'||!idPattern.test(row.flowId||'')||
        !(row.event==='step_submit'&&['query','alternative'].includes(row.search)||
          row.event==='screen_view'&&row.results===0&&row.search==='offered'))return invalid();
      detail.search=row.search;
    }
    if(row.searchRef!==undefined){
      if(!userId||row.event!=='screen_view'||row.step!=='recipe'||typeof row.searchRef!=='string'||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.searchRef))return invalid();
      detail.searchRef=row.searchRef;
    }
    if(row.event==='welcome_path'){
      if(!userId || !validWelcomeEvent(row))return invalid();
      detail.goal=row.goal; detail.phase=row.phase;
    }
    if(row.event==='pick_action'){
      if(!userId||!validPickAction(row))return invalid();
      detail.phase=row.phase;
    }
    if(row.event==='filter_action'){
      if(!userId||!validFilterAction(row))return invalid();
      detail.phase=row.phase;
    }
    if (catalogJourneyPublicEvents.includes(row.event) && row.journey !== catalogJourney) return invalid();
    if (row.journey !== undefined) {
      if (userId || row.journey !== catalogJourney || row.step !== 'catalog' || !idPattern.test(row.flowId || '')) return invalid();
      detail.journey = catalogJourney;
    }
    if (row.platform !== undefined) {
      if (row.journey !== catalogJourney || !['telegram','max'].includes(row.platform)) return invalid();
      detail.platform = row.platform;
    }
    if (['catalog_platform_selected','catalog_handoff_ready'].includes(row.event) && !row.platform) return invalid();
    if (row.presentation !== undefined) {
      if (!(row.event === 'request_visible' ? ['selection','full'] : row.event === 'request_preview_visible' ? ['preview'] : []).includes(row.presentation)
        || !Number.isSafeInteger(row.durationMs) || row.durationMs < 0 || row.durationMs > 86400000) return invalid();
      detail.presentation = row.presentation;
    }
    if (row.event === 'request_started' && (!userId || !idPattern.test(row.flowId || ''))) return invalid();
    for (const k of ['attempts', 'recoveredAttempts', 'dropped', 'pending', 'ageMs', 'months', 'results', 'filters']) {
      if (row[k] !== undefined) {
        if (!Number.isSafeInteger(row[k]) || row[k] < 0 || row[k] > 86400000) return invalid();
        detail[k] = row[k];
      }
    }
    if (row.version !== undefined && !/^[a-zA-Z0-9.-]{1,40}$/.test(row.version)) return invalid();
    detail.version = row.version || 'unknown';
    if (row.session !== undefined && !idPattern.test(row.session)) return invalid();
    detail.session = row.session || 'legacy';
    if (row.code !== undefined) {
      if (!['script', 'promise', 'network', 'http', 'timeout', 'storage', 'queue', 'auth', 'expired'].includes(row.code)) return invalid();
      detail.code = row.code;
    }
    if (row.durationMs != null && (!Number.isSafeInteger(row.durationMs) || row.durationMs < 0 || row.durationMs > 86400000)) return invalid();
    return { event: row.event, journey: row, options: { id: row.id, visitor: userId ? null : input.visitor, step: row.step,
      flowId: row.flowId || null, durationMs: row.durationMs ?? null, detail,
      at: new Date(Date.now() - Math.min(86400000, row.ageMs || 0)).toISOString() } };
  });
  const accepted = [];
  for (const row of rows) {
    const inserted = recordProduct(userId, row.event, row.options);
    // Keep the receipt out of product_events. Only the authenticated, newly
    // inserted view can acknowledge an order. Replayed IDs cannot be repurposed.
    if(inserted&&userId&&row.journey.deliveryMarker)
      recordFulfillmentWeek(db,userId,row.journey.deliveryMarker,row.options.at);
    if(inserted&&userId&&row.event==='telemetry_health'&&row.options.detail.dropped>0)
      markFulfillmentIssue(db,userId,'lost',Date.parse(row.options.at));
    const previous = inserted ? null : db.prepare('SELECT event,flow_id,detail_json,created_at FROM product_events WHERE subject=? AND id=?').get(userId ? 'u:' + userId : 'v:' + input.visitor, row.options.id);
    if (inserted || previous) {
      accepted.push(row.options.id);
      // Reusing an acknowledged event ID must not register a different journey.
      if (!userId && (inserted || previous.event === row.event && previous.flow_id === row.options.flowId
        && JSON.parse(previous.detail_json).journey === row.journey.journey)) recordCatalogJourneyPublic(row.journey, input.visitor, previous?.created_at || row.options.at);
    }
  }
  return { accepted };
}
export function identifyProductUser(userId) { const c = context.getStore(); if (c) c.userId = userId; }
export function identifyProductStep(step) { const c = context.getStore(); if (c && steps.includes(step)) c.step = step; }
export function productMilestone(event) {
  const c = context.getStore();
  if (c?.userId) recordProduct(c.userId, event, { step: c.step, flowId: c.id, durationMs: Date.now() - c.started });
}
export const productError = markProductError;
export function productOperation(step, fn, { userId = null, flowId = null } = {}) {
  const c = { step, id: idPattern.test(flowId || '') ? flowId : randomUUID(), started: Date.now(), userId };
  return context.run(c, async () => {
    try { const result = await fn(c); return result; }
    catch (error) { c.error = Number(error.status) || 500; throw error; }
    finally { c.finished = true;
      if (c.userId && !c.queuedImport) {
        recordProduct(c.userId, 'operation_finished', { step:c.step, flowId: c.id, durationMs: Date.now() - c.started, detail: { status: c.status >= 400 ? c.status : c.error || c.status || 200, ...(c.resultMode ? { resultMode: c.resultMode } : {}), ...(c.photoCount ? { photoCount: c.photoCount } : {}) } });
        for (const stage of c.stages || []) recordProduct(c.userId, 'request_stage', {step:c.step,flowId:c.id,durationMs:stage.durationMs,detail:{stage:stage.stage}});
      }
      else if ((c.error || c.status || 200)>=400) recordProduct(null,'auth_error',{visitor:c.id,step,detail:{status:c.error||c.status}}); }
  });
}
export function validProductReport(value, { legacy = false } = {}) {
  if (value?.familyWeb != null || value?.familyAds != null) return false; // No web checkout in the MAX bridge.
  const numeric = x => x === null || Number.isFinite(x) && x >= 0;
  if (!value || value.platform !== 'max' || !Number.isFinite(Date.parse(value.trackingSince))) return false;
  if (legacy && (value.trialReminders != null || value.catalogBenefits != null)) return false;
  if (value.trialDigest != null) {
    const d=value.trialDigest,t=d.deliveryTiming;
    if (!Number.isFinite(Date.parse(d.trackingSince))
      || !['enrolled','autoEnabled','optedOut','welcomeSent','personalizationSent','batches','batchesSent','batchesFailed','cardsSent','failed','unknown','waiting','cancelled'].every(k=>Number.isSafeInteger(d[k])&&d[k]>=0)
      || d.autoEnabled>d.enrolled || d.optedOut>d.enrolled || d.welcomeSent>d.enrolled || d.personalizationSent>d.welcomeSent
      || d.batchesSent+d.batchesFailed>d.batches || d.cardsSent>d.batches*3
      || !t || !Number.isSafeInteger(t.samples)||t.samples<0||!numeric(t.p50)||!numeric(t.p95)
      || (t.samples===0?t.p50!==null||t.p95!==null:t.p50===null||t.p95===null||t.p50>t.p95)) return false;
  }
  if (!legacy && value.trialReminders !== null) {
  const r = value.trialReminders;
  if (!r || !Number.isFinite(Date.parse(r.trackingSince))
    || !['enrolled','deliveries','sent','sentUsers','clicked','optedOut','failed','unknown','waiting','eligible24h','added24h'].every(k=>Number.isSafeInteger(r[k])&&r[k]>=0)
    || r.sent+r.failed+r.unknown+r.waiting!==r.deliveries || r.sentUsers>r.sent || r.clicked>r.deliveries
    || r.optedOut>r.enrolled || r.eligible24h>r.sentUsers || r.added24h>r.eligible24h || r.rate24h!==p(r.added24h,r.eligible24h)) return false;
  for (const key of ['deliveryTiming','clickTiming']) {
    const t=r[key];
    if (!t || !Number.isSafeInteger(t.samples) || t.samples<0 || t.samples>r.sent || !numeric(t.p50) || !numeric(t.p95)
      || (t.samples===0 ? t.p50!==null || t.p95!==null : t.p50===null || t.p95===null || t.p50>t.p95)) return false;
  }
  }
  if (!Array.isArray(value.steps) || value.steps.length !== steps.length-1 || value.steps.some(r => !steps.includes(r.step) || !['viewed','submitted','operations','errors','errorUsers','p50','p95'].every(k => numeric(r[k])) || r.errors>r.operations)) return false;
  if (value.welcomePaths != null && !validWelcomePaths(value.welcomePaths)) return false;
  if (value.welcomeGoals != null) {
    const goals=value.welcomeGoals;
    const hasCatalog=Object.hasOwn(goals,'goal_catalog') || Object.hasOwn(goals,'catalogSince');
    if (!Number.isFinite(Date.parse(goals.trackingSince)) || (hasCatalog && !Number.isFinite(Date.parse(goals.catalogSince)))
      || !goalSteps.every(step => (step==='goal_catalog' && !hasCatalog) || (Number.isSafeInteger(goals[step]) && goals[step] >= 0))) return false;
  }
  if (value.welcomeSteps != null && (!Array.isArray(value.welcomeSteps) || value.welcomeSteps.length !== welcomeSteps.length || !welcomeSteps.every(step=>value.welcomeSteps.some(r=>r?.step===step && ['viewed','submitted','inactive','operations','prompts','errors'].every(k=>Number.isSafeInteger(r[k]) && r[k]>=0))))) return false;
  if (value.forwardGuide != null && (!Number.isFinite(Date.parse(value.forwardGuide.trackingSince)) || !['opened','visible','errors'].every(key=>Number.isSafeInteger(value.forwardGuide[key]) && value.forwardGuide[key]>=0) || !numeric(value.forwardGuide.p95))) return false;
  if (value.latency != null && !validLatencyReport(value.latency)) return false;
  if (value.catalogGeneration != null && !validCatalogGenerationReport(value.catalogGeneration)) return false;
  if (value.catalogSearch != null && !validSearchReport(value.catalogSearch)) return false;
  if (value.chatCatalog != null && !validChatCatalogReport(value.chatCatalog)) return false;
  if (value.recipePicks != null && !validPickReport(value.recipePicks))return false;
  if (value.catalogFilters != null && !validFilterReport(value.catalogFilters)) return false;
  if (value.appEntry != null) {
    const r=value.appEntry,t=r.timing;
    if (!Number.isFinite(Date.parse(r.trackingSince)) || !['attempts','successes','errors','users','visibleUsers','unidentifiedErrors'].every(k=>Number.isSafeInteger(r[k])&&r[k]>=0)
      || r.successes+r.errors!==r.attempts || r.users>r.successes || r.visibleUsers>r.users || r.unidentifiedErrors>r.errors
      || !t || !Number.isSafeInteger(t.samples) || t.samples<0 || t.samples>r.attempts || !numeric(t.p50) || !numeric(t.p95)
      || (t.samples===0?t.p50!==null||t.p95!==null:t.p50===null || t.p95===null || t.p50>t.p95)) return false;
  }
  if (value.workspace != null && !validWorkspaceReport(value.workspace)) return false;
  if (value.catalogJourney != null && !validCatalogJourneyReport(value.catalogJourney)) return false;
  if (value.videoNutrition != null) {
    const report = value.videoNutrition;
    if (!Number.isFinite(Date.parse(report.trackingSince)) || !Number.isSafeInteger(report.failures) || report.failures < 0) return false;
    for (const t of [report.card,report.nutrition]) {
      if (!t || !Number.isSafeInteger(t.samples) || t.samples<0 ||
          !(t.samples ? Number.isFinite(t.p50) && t.p50>=0 && Number.isFinite(t.p95) && t.p95>=t.p50 : t.p50===null && t.p95===null)) return false;
    }
  }
  if (value.photoImports != null) {
    const r = value.photoImports, t = r.assemblyTiming;
    if (!Number.isFinite(Date.parse(r.trackingSince)) || !['single','multiple','images','ready','failed','pending','drafts','cancelled'].every(k => Number.isSafeInteger(r[k]) && r[k] >= 0)
      || r.ready + r.failed + r.pending !== r.single + r.multiple || r.images < r.single + 2 * r.multiple || r.images > r.single + 10 * r.multiple || r.cancelled > r.drafts
      || !t || !Number.isSafeInteger(t.samples) || t.samples < 0 || !numeric(t.p50) || !numeric(t.p95)
      || (t.samples === 0 ? t.p50 !== null || t.p95 !== null : t.p50 === null || t.p95 === null || t.p50 > t.p95)) return false;
  }
  if (!Array.isArray(value.retention) || value.retention.length>60 || value.retention.some(r => !/^\d{4}-\d\d-\d\d$/.test(r.date) || !['users','d1Eligible','d1','d7Eligible','d7','d1Rate','d7Rate'].every(k=>numeric(r[k])) || r.d1>r.d1Eligible || r.d7>r.d7Eligible || r.d1Eligible>r.users || r.d7Eligible>r.users)) return false;
  if (!Array.isArray(value.checkout?.ordered) || value.checkout.ordered.length!==5 || value.checkout.ordered.some((n,i,a)=>!Number.isSafeInteger(n)||n<0||(i&&n>a[i-1]))) return false;
  const b = value.catalogBenefits;
  if (!legacy && b !== null) {
    if (!b || !Number.isFinite(Date.parse(b.trackingSince))
      || !['views','visits','closes','ctas','unmatchedActions'].every(k => Number.isSafeInteger(b[k]) && b[k] >= 0)
      || b.visits > b.views || b.closes > b.views || b.ctas > b.views || b.ctr !== p(b.ctas,b.views)) return false;
    for (const key of ['closeTiming','ctaTiming']) {
      const t = b[key], expected = key === 'closeTiming' ? b.closes : b.ctas;
      if (!t || t.samples !== expected || !numeric(t.p50) || !numeric(t.p95)
        || (expected === 0 ? t.p50 !== null || t.p95 !== null : t.p50 === null || t.p95 === null || t.p50 > t.p95 || t.p95 > 86400000)) return false;
    }
  }
  const safe = (v,k='') => {
    if (v===null) return true;
    if (typeof v==='number') return numeric(v);
    if (typeof v==='string') return ['platform','trackingSince','smartPlanSince','familyMenuSince','unifiedSince','recipesSince','estimateSince','catalogSince','lastEvent','date','step','event','versions','code','version'].includes(k) && v.length<80;
    if (Array.isArray(v)) return v.length<=100 && v.every(x=>safe(x,k));
    if (v&&typeof v==='object') return Object.entries(v).every(([key,x])=> !/user_id|subject|detail_json|flow_id|token|secret/.test(key)&&safe(x,key));
    return false;
  };
  return ['quality','reasons','provider','imports','notifications','checkout','timing','health'].every(k=>value[k]&&typeof value[k]==='object') && safe(value);
}
export function apiStep(path) {
  if (path === '/api/family-menu/events') return null;
  if (/\/prefetch$|\/exposure$/.test(path)) return null;
  if (/^\/api\/(analytics|engagement|dashboard|internal|catalog|test|landing)/.test(path)) return null;
  if (path === '/api/me') return 'boot';
  if (/billing\/orders/.test(path)) return 'checkout';
  if (/billing\/trial/.test(path)) return 'trial';
  if (/billing/.test(path)) return 'offer';
  if (/transcribe|recipe-request|suggest/.test(path)) return 'request';
  if (/dinner\/tastes/.test(path)) return 'taste';
  if (/dinner\/(profile|onboarding)/.test(path)) return 'onboarding';
  if (/dinner/.test(path)) return 'request';
  if (/notifications/.test(path)) return 'notifications';
  if (/import/.test(path)) return 'import';
  return null;
}
const day = at => Math.floor((Date.parse(at) + 10800000) / 86400000);
const p = (n, d) => d ? Math.round(n / d * 1000) / 10 : null;
const percentile = (values, fraction) => values.length ? values.sort((a,b) => a-b)[Math.max(0, Math.ceil(values.length * fraction) - 1)] : null;
const latencyTiming = rows => ({ samples: rows.length, within4s: rows.filter(r => r.duration_ms <= 4000).length,
  p50: percentile(rows.map(r => r.duration_ms), .5), p95: percentile(rows.map(r => r.duration_ms), .95) });
function validLatencyReport(r) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (!Number.isFinite(Date.parse(r.trackingSince)) || !['started','completed','failed','unobserved','shown'].every(k => count(r[k]))
    || r.completed > r.started || r.failed > r.completed || r.shown > r.started || r.unobserved !== r.started - r.shown) return false;
  const keys={server:['catalog','generated','cache','mixed','empty','unknown'],visible:['selection','full','preview'],stages:['interpretation','generation','validation','nutrition','catalog']};
  return Object.entries(keys).every(([group,names]) => r[group] && Object.keys(r[group]).length === names.length && names.every(key => Object.hasOwn(r[group],key))
    && Object.entries(r[group]).every(([key,t]) => names.includes(key) && t && typeof t === 'object'
    && count(t.samples) && count(t.within4s) && t.within4s <= t.samples
    && (t.samples === 0 ? t.p50 === null && t.p95 === null : Number.isFinite(t.p50) && t.p50 >= 0 && Number.isFinite(t.p95) && t.p95 >= t.p50)))
    && Object.values(r.server).reduce((n,t)=>n+t.samples,0) === r.completed-r.failed
    && Object.values(r.visible).reduce((n,t)=>n+t.samples,0) === r.shown;
}
function requestLatencyReport(events) {
  const trackingSince = db.prepare("SELECT value FROM product_analytics_metadata WHERE key='request_latency_since'").get().value;
  const key = r => r.user_id + ':' + r.flow_id;
  const firstByFlow = rows => {const result=new Map();for(const row of rows)if(!result.has(key(row)))result.set(key(row),row);return result;};
  const starts = firstByFlow(events.filter(r => r.event === 'request_started' && r.created_at >= trackingSince));
  // Client timestamps are reconstructed from queue age on receipt. Transport
  // skew can put a fast server completion just before the reconstructed start.
  const matched = events.filter(r => starts.has(key(r)));
  const operationGroups = new Map();
  for (const row of matched.filter(r => r.event === 'operation_finished')) {
    const previous = operationGroups.get(key(row)), detail = JSON.parse(row.detail_json);
    if (previous) {
      const before = JSON.parse(previous.detail_json);
      detail.resultMode ||= before.resultMode;
      if (before.status >= 400) detail.status = before.status;
    }
    operationGroups.set(key(row), {...row,duration_ms:(previous?.duration_ms || 0) + row.duration_ms,detail_json:JSON.stringify(detail)});
  }
  const operations = [...operationGroups.values()];
  const shown = [...firstByFlow(matched.filter(r => ['request_visible','request_preview_visible'].includes(r.event)
    && Number.isSafeInteger(r.duration_ms) && ['selection','full','preview'].includes(JSON.parse(r.detail_json).presentation))).values()];
  const completed = operations.length, failed = operations.filter(r => JSON.parse(r.detail_json).status >= 400).length;
  const group = (keys, rows, field) => Object.fromEntries(keys.map(k => [k,latencyTiming(rows.filter(r => field(r) === k))]));
  return {trackingSince,started:starts.size,completed,failed,shown:shown.length,unobserved:starts.size-shown.length,
    server:group(['catalog','generated','cache','mixed','empty','unknown'],operations.filter(r => JSON.parse(r.detail_json).status < 400),r => JSON.parse(r.detail_json).resultMode || 'unknown'),
    visible:group(['selection','full','preview'],shown,r => JSON.parse(r.detail_json).presentation),
    stages:group(['interpretation','generation','validation','nutrition','catalog'],events.filter(r => r.event === 'request_stage' && r.created_at >= trackingSince),r => JSON.parse(r.detail_json).stage)};
}
export function productReport(cohort, campaign = false, at = new Date().toISOString(), catalogCampaign = null, snapshot = {}) {
  const users = new Map(cohort.map(u => [u.id, u]));
  const eligible = row => users.has(row.user_id) && (!campaign || row.created_at >= users.get(row.user_id).started_at);
  // Share inputs only within one synchronous report request, never across requests.
  // SQLite returns dictionary-shaped rows. Normalize once so repeated metric
  // passes use ordinary objects with a shared property layout.
  const rows = snapshot.rows ??= db.prepare('SELECT * FROM product_events ORDER BY created_at,rowid').all().map(row=>({...row}));
  const details = snapshot.details ??= new WeakMap();
  const detail = row => { if (!details.has(row)) details.set(row, JSON.parse(row.detail_json)); return details.get(row); };
  const events = rows.filter(r => r.user_id && eligible(r));
  const entrySince=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='app_entry_since'").get()?.value;
  const boot=events.filter(r=>r.event==='operation_finished'&&r.step==='boot'&&r.created_at>=entrySince&&r.created_at<=at);
  const successfulBoot=boot.filter(r=>{const status=detail(r).status;return status>=200&&status<400;});
  const failedBoot=boot.filter(r=>detail(r).status>=400);
  const anonymousBoot=campaign?[]:rows.filter(r=>!r.user_id&&r.event==='auth_error'&&r.step==='boot'&&r.created_at>=entrySince&&r.created_at<=at);
  const entered=new Map();for(const r of successfulBoot)if(!entered.has(r.user_id))entered.set(r.user_id,r.created_at);
  const entryDurations=boot.map(r=>r.duration_ms).filter(n=>Number.isFinite(n)&&n>=0);
  const appEntry=entrySince?{trackingSince:entrySince,attempts:successfulBoot.length+failedBoot.length+anonymousBoot.length,successes:successfulBoot.length,errors:failedBoot.length+anonymousBoot.length,
    users:entered.size,visibleUsers:new Set(events.filter(r=>r.event==='screen_view'&&entered.has(r.user_id)&&r.created_at>=entered.get(r.user_id)&&r.created_at<=at).map(r=>r.user_id)).size,
    unidentifiedErrors:anonymousBoot.length,timing:{samples:entryDurations.length,p50:percentile(entryDurations,.5),p95:percentile(entryDurations,.95)}}:null;
  const positions = new Map(), lastNavigation = new Map();
  const atMillis = Date.parse(at), timestamps = new Map();
  const millis = value => { if (!timestamps.has(value)) timestamps.set(value, Date.parse(value)); return timestamps.get(value); };
  // Partition once: scanning every account's events for every other account made
  // the MAX bridge exceed its request deadline as the account cohort grew.
  const eventsByUser = new Map();
  for (const [index,row] of events.entries()) {
    positions.set(row,index);
    if (row.event==='screen_view' || row.event==='step_submit') lastNavigation.set(row.user_id,index);
    if (!eventsByUser.has(row.user_id)) eventsByUser.set(row.user_id, []);
    eventsByUser.get(row.user_id).push(row);
  }
  const engagement = exists('recipe_engagement') ? db.prepare("SELECT user_id,created_at FROM recipe_engagement WHERE event='recipe_opened' ORDER BY created_at").all().filter(eligible) : [];
  const lastRecipeOpen = new Map();
  for (const row of engagement) {
    const time = Date.parse(row.created_at);
    if (time > (lastRecipeOpen.get(row.user_id) ?? -Infinity)) lastRecipeOpen.set(row.user_id, time);
  }
  const countUsers = (list, event) => {
    const ids=new Set();for(const row of list)if(row.event===event)ids.add(row.user_id || row.subject);return ids.size;
  };
  const eventsByStep = new Map();
  for (const row of events) {
    if (!eventsByStep.has(row.step)) eventsByStep.set(row.step, []);
    eventsByStep.get(row.step).push(row);
  }
  const stepRows = [...steps,...welcomeSteps].filter(s => s !== 'catalog').map(step => {
    const list = eventsByStep.get(step) || [], operations = [], lastViews = new Map(), submitted = new Set(), prompted = new Set();
    for (const row of list) {
      if(row.event==='screen_view')lastViews.set(row.user_id,row);
      else if(row.event==='step_submit')submitted.add(row.user_id);
      else if(row.event==='chat_prompt_delivered')prompted.add(row.user_id);
      else if(row.event==='operation_finished')operations.push(row);
    }
    const errors = operations.filter(r => detail(r).status >= 400);
    let inactive=0;
    for (const row of lastViews.values()) {
      // This is already the user's LAST view of this step. Any later view is
      // therefore another step; a later submission also proves progression.
      const viewedAt=millis(row.created_at);
      if(atMillis-viewedAt>=86400000 && !(lastNavigation.get(row.user_id)>positions.get(row))
        && !((lastRecipeOpen.get(row.user_id) ?? -Infinity)>=viewedAt))inactive++;
    }
    return { step, viewed: lastViews.size, submitted: submitted.size, prompts:prompted.size, inactive, operations: operations.length,
      errors: errors.length, errorUsers: new Set(errors.map(r => r.user_id)).size,
      p50: percentile(operations.map(r => r.duration_ms), .5), p95: percentile(operations.map(r => r.duration_ms), .95) };
  });
  const visible = events.filter(r => r.event === 'request_visible'), delivered = events.filter(r => r.event === 'recipe_delivered');
  const timing = list => ({ samples: list.length, p50: percentile(list.map(r => r.duration_ms), .5), p95: percentile(list.map(r => r.duration_ms), .95) });
  const dinner = exists('dinner_events') ? db.prepare('SELECT user_id,event,created_at,detail_json FROM dinner_events').all().filter(eligible) : [];
  const quality = Object.fromEntries(['onboarding_started','onboarding_completed','taste_preferences_completed','taste_preferences_skipped','dinner_intake_confirmed','recommendation_accepted','recommendation_rejected','dinner_retry','recipe_cooked'].map(event => [event, countUsers(dinner, event)]));
  const reasons = {};
  for (const r of dinner.filter(r => r.event === 'dinner_rejection_reason')) {
    const reason = detail(r).reason;
    const safe = ['dislike','recently_ate','ingredients','time','complexity','other'].includes(reason) ? reason : 'other';
    reasons[safe] = (reasons[safe] || 0) + 1;
  }
  const provider = exists('provider_requests') ? db.prepare('SELECT user_id,created_at,status,operation,input_units,output_units,usage_complete,catalog_offer_id FROM provider_requests').all().filter(eligible) : [];
  const imports = exists('import_jobs') ? db.prepare('SELECT user_id,created_at,status,image_count FROM import_jobs').all().filter(eligible) : [];
  const photoJobs = imports.filter(r => Number.isInteger(r.image_count) && r.image_count > 0);
  const photoDraftFlows = new Set(events.filter(r => r.event === 'photo_draft_started').map(r => r.flow_id));
  const videoEvents = events.filter(row=>row.created_at<=at && row.event.startsWith('video_'));
  const videoNutrition = {
    trackingSince: db.prepare("SELECT value FROM product_analytics_metadata WHERE key='video_nutrition_since'").get().value,
    card: timing(videoEvents.filter(row=>row.event==='video_card_ready')),
    nutrition: timing(videoEvents.filter(row=>row.event==='video_nutrition_ready')),
    failures: videoEvents.filter(row=>row.event==='video_nutrition_failed').length
  };
  const photoImports = {
    trackingSince: db.prepare("SELECT value FROM product_analytics_metadata WHERE key='photo_imports_since'").get().value,
    single: photoJobs.filter(r => r.image_count === 1).length, multiple: photoJobs.filter(r => r.image_count > 1).length,
    images: photoJobs.reduce((sum, r) => sum + r.image_count, 0),
    ready: photoJobs.filter(r => r.status === 'ready').length, failed: photoJobs.filter(r => ['failed','interrupted'].includes(r.status)).length,
    pending: photoJobs.filter(r => !['ready','failed','interrupted'].includes(r.status)).length,
    drafts: photoDraftFlows.size,
    cancelled: new Set(events.filter(r => r.event === 'photo_draft_cancelled' && photoDraftFlows.has(r.flow_id)).map(r => r.flow_id)).size,
    assemblyTiming: timing(events.filter(r => r.event === 'operation_finished' && r.step === 'import' && Number.isInteger(detail(r).photoCount)))
  };
  const notifications = exists('notification_deliveries') ? db.prepare('SELECT user_id,created_at,status FROM notification_deliveries').all().filter(eligible) : [];
  const groupStatuses = list => Object.fromEntries([...new Set(list.map(r => r.status))].map(status => [status,list.filter(r => r.status === status).length]));
  const orders = exists('payment_orders') && db.prepare('PRAGMA table_info(payment_orders)').all().some(c => c.name === 'is_test')
    ? db.prepare('SELECT id,user_id,created_at,status,paid_at FROM payment_orders WHERE is_test=0 ORDER BY created_at').all().filter(eligible) : [];
  const checkout = Object.fromEntries(['plan_selected','checkout_clicked','provider_opened'].map(event => [event, countUsers(events,event)]));
  checkout.offer = countUsers(events.filter(r => r.step === 'offer'), 'screen_view');
  checkout.orders = new Set(orders.map(r => r.user_id)).size;
  checkout.paid = new Set(orders.filter(r => r.status === 'paid').map(r => r.user_id)).size;
  checkout.statuses = groupStatuses(orders);
  checkout.returnSuccess = countUsers(events.filter(r=>r.event==='provider_return' && detail(r).outcome==='success'),'provider_return');
  checkout.returnFail = countUsers(events.filter(r=>r.event==='provider_return' && detail(r).outcome==='fail'),'provider_return');
  // Ordered conversion only uses the new observation window. Never divide old payments by new impressions.
  checkout.ordered = [0,0,0,0,0];
  for (const user of cohort) {
    const list = eventsByUser.get(user.id) || [];
    const offerIndex = list.findIndex(r => r.step === 'offer' && r.event === 'screen_view');
    const offer = list[offerIndex];
    const click = offer && list.find((r,i) => i>offerIndex && r.event === 'checkout_requested' && r.created_at >= offer.created_at);
    const ready = click && list.find(r => r.event === 'order_ready' && r.created_at >= click.created_at);
    const order = ready && orders.find(r => r.user_id === user.id && r.id === detail(ready).orderId);
    const redirect = order && list.find(r => r.event === 'provider_handoff' && detail(r).orderId === order.id && r.created_at >= ready.created_at);
    const paid = redirect && order.status === 'paid' && order.paid_at >= redirect.created_at;
    [offer,click,order,redirect,paid].forEach((v,i) => { if(v) checkout.ordered[i]++; });
  }
  const byUser = new Map();
  for (const r of engagement) { if (!byUser.has(r.user_id)) byUser.set(r.user_id,new Set()); byUser.get(r.user_id).add(day(r.created_at)); }
  const cohorts = new Map();
  for (const days of byUser.values()) {
    const first = Math.min(...days);
    if (!cohorts.has(first)) cohorts.set(first, { date: new Date(first*86400000).toISOString().slice(0,10), users: 0, d1Eligible:0,d1:0,d7Eligible:0,d7:0 });
    const row = cohorts.get(first); row.users++;
    for (const n of [1,7]) if (day(at) > first+n) { row[`d${n}Eligible`]++; if (days.has(first+n)) row[`d${n}`]++; }
  }
  const retention = [...cohorts.values()].sort((a,b) => b.date.localeCompare(a.date)).slice(0,60).map(r => ({...r,d1Rate:p(r.d1,r.d1Eligible),d7Rate:p(r.d7,r.d7Eligible)}));
  const publicRows = campaign ? [] : rows.filter(r => !r.user_id && r.step === 'catalog');
  const catalog = campaign ? null : publicEvents.filter(e => e.startsWith('catalog_') && !catalogJourneyPublicEvents.includes(e) && !catalogDetailPublicEvents.includes(e)).map(event => ({ event, events: publicRows.filter(r => r.event===event).length, visits: countUsers(publicRows,event) }));
  // A public visit is a browser tab, not an account. Count each visible presentation once,
  // and match actions to its random flow within the same anonymous subject.
  const benefitFlows = new Map();
  for (const r of publicRows.filter(r => benefitsEvents.includes(r.event) && r.flow_id)) {
    const key = r.subject + ':' + r.flow_id;
    if (!benefitFlows.has(key)) benefitFlows.set(key, []);
    benefitFlows.get(key).push(r);
  }
  const benefitViews = [], benefitCloses = [], benefitCtas = [];
  let unmatchedActions = 0;
  for (const list of benefitFlows.values()) {
    const view = list.find(r => r.event === 'benefits_view');
    if (view) benefitViews.push(view);
    for (const [event, target] of [['benefits_close', benefitCloses], ['benefits_cta', benefitCtas]]) {
      const actions = list.filter(r => r.event === event);
      const action = view && actions.find(r => r.created_at >= view.created_at && Number.isSafeInteger(r.duration_ms));
      if (action) target.push(action);
      else if (actions.length) unmatchedActions++;
    }
  }
  // The sales dialog is still a test-only catalogue preview. Shipping the
  // shared report must not turn an unreleased screen into observed zeroes.
  const catalogBenefits = campaign || !config.testContour ? null : {
    trackingSince: db.prepare("SELECT value FROM product_analytics_metadata WHERE key='catalog_benefits_since'").get().value,
    views: benefitViews.length, visits: new Set(benefitViews.map(r => r.subject)).size,
    closes: benefitCloses.length, ctas: benefitCtas.length, ctr: p(benefitCtas.length,benefitViews.length),
    closeTiming: timing(benefitCloses), ctaTiming: timing(benefitCtas), unmatchedActions
  };
  const health = list => {
    const reports = list.filter(r => r.event === 'telemetry_health');
    const last = new Map(); for (const r of reports) {const d=detail(r);last.set(r.subject+':'+d.session,d);}
    const details = [...last.values()];
    return { reports: reports.length, dropped: details.reduce((n,d)=>n+(d.dropped||0),0), pending:details.reduce((n,d)=>n+(d.pending||0),0), retried: list.filter(r => {const d=detail(r);return (d.attempts||0)>1||(d.recoveredAttempts||0)>1;}).length,
      clientErrors:list.filter(r=>r.event==='client_error').length, authErrors:list.filter(r=>r.event==='auth_error').length, lastEvent:list.at(-1)?.created_at || null,
      versions:[...new Set(list.map(r=>detail(r).version).filter(Boolean))].slice(-10) };
  };
  const errorGroups = new Map();
  for (const r of events) {
    if(r.event!=='client_error' && r.event!=='operation_finished')continue;
    const d=detail(r);
    if(r.event!=='client_error' && !(r.event==='operation_finished' && d.status>=400)) continue;
    const code=d.code || 'http_'+d.status, version=d.version || 'server-product-1', key=[r.step,code,version].join(':');
    if(!errorGroups.has(key))errorGroups.set(key,{step:r.step,code,version,count:0});errorGroups.get(key).count++;
  }
  const catalogSearch=(()=>{
    if(!exists('user_trials')||!exists('recipes'))return null;
    const saved=db.prepare("SELECT MIN(created_at) AS at FROM recipes WHERE user_id=? AND status IN ('ready','archived')");
    const trial=db.prepare("SELECT starts_at FROM user_trials WHERE user_id=?");
    return searchReport(events,db.prepare("SELECT value FROM product_analytics_metadata WHERE key='catalog_search_since'").get()?.value,
      at,detail,id=>({saved:saved.get(id)?.at,trial:trial.get(id)?.starts_at}));
  })();
  const chatCatalog=chatCatalogReport(events,db.prepare("SELECT value FROM product_analytics_metadata WHERE key='chat_catalog_since'").get()?.value,at,detail);
  const recipePicks=picksEnabled?pickReport(eventsByStep.get('other')||[],db.prepare("SELECT value FROM product_analytics_metadata WHERE key='picks_since'").get()?.value,at,detail):null;
  const catalogFilters=filterReport(eventsByStep.get('other')||[],db.prepare("SELECT value FROM product_analytics_metadata WHERE key='catalog_filters_since'").get()?.value,at,detail);
  const pathSince = db.prepare("SELECT value FROM product_analytics_metadata WHERE key='welcome_paths_since'").get().value;
  const pathImports = snapshot.welcomeImports ??= db.prepare(`SELECT j.user_id,j.created_at AS started,r.created_at AS saved
    FROM import_jobs j JOIN recipes r ON r.id=j.recipe_id AND r.user_id=j.user_id
    WHERE j.created_at>=? AND r.created_at>=j.created_at AND r.origin='imported' AND j.status='ready'
    ORDER BY j.created_at`).all(pathSince);
  const welcomePaths = welcomePathReport(eventsByStep.get('other') || [],pathImports,users,pathSince,at,detail);
  const goalSince = db.prepare("SELECT value FROM product_analytics_metadata WHERE key='welcome_goals_since'").get().value;
  const catalogSince = db.prepare("SELECT value FROM product_analytics_metadata WHERE key='catalog_entry_since'").get().value;
  const welcomeGoals = { trackingSince: goalSince, catalogSince };
  for (const step of goalSteps) {
    const since = step === 'goal_catalog' ? catalogSince : goalSince;
    const rows = (eventsByStep.get(step) || []).filter(r => r.created_at >= since && r.created_at <= at);
    welcomeGoals[step] = countUsers(rows, 'screen_view');
  }
  const guideEvents=eventsByStep.get('forward_guide') || [];
  const forwardGuide={trackingSince:db.prepare("SELECT value FROM product_analytics_metadata WHERE key='forward_guide_since'").get().value,
    opened:countUsers(guideEvents,'step_submit'),visible:countUsers(guideEvents,'screen_view'),errors:countUsers(guideEvents,'client_error'),
    p95:percentile(guideEvents.filter(r=>r.event==='screen_view' && Number.isInteger(r.duration_ms)).map(r=>r.duration_ms),.95)};
  return { platform: config.botPlatform, trackingSince: productTrackingSince(), welcomePaths, welcomeGoals, forwardGuide, appEntry, workspace:workspaceReport(events, workspaceTrackingSince(), workspaceInteractionsTrackingSince(), smartPlanTrackingSince(), familyMenuTrackingSince(), unifiedSince, recipesSince, estimateSince), latency:requestLatencyReport(events), steps:stepRows.filter(r=>steps.includes(r.step)), welcomeSteps:stepRows.filter(r=>welcomeSteps.includes(r.step)), errors:[...errorGroups.values()].sort((a,b)=>b.count-a.count).slice(0,50), timing:{visible:timing(visible),preview:timing(events.filter(r=>r.event==='request_preview_visible')),delivered:timing(delivered)}, quality, reasons,
    provider:{calls:provider.length,errors:provider.filter(r=>r.status!=='ok').length,input:provider.reduce((n,r)=>n+r.input_units,0),output:provider.reduce((n,r)=>n+r.output_units,0),complete:provider.filter(r=>r.usage_complete).length},
    imports:groupStatuses(imports),videoNutrition,photoImports,notifications:groupStatuses(notifications), trialReminders:trialReminderReport(cohort,campaign,at), trialDigest:trialDigestReport(cohort,campaign), checkout,retention,catalog,catalogBenefits,catalogFilters,chatCatalog,catalogSearch,...(recipePicks?{recipePicks}:{}),
    catalogGeneration:catalogGenerationReport(events,provider,db.prepare("SELECT value FROM product_analytics_metadata WHERE key='catalog_generation_since'").get()?.value,at,detail,
      db.prepare("SELECT value FROM product_analytics_metadata WHERE key='catalog_cover_since'").get()?.value),
    catalogJourney: campaign && !catalogCampaign ? null : catalogJourneyReport(rows,{campaign:catalogCampaign,at}),
    ...(!campaign && config.botPlatform==='telegram' && familyWebReportEnabled() ? {familyWeb:familyWebReport(at),
      ...(!config.testContour && config.production ? {familyAds:familyAdReport(db,at)} : {})} : {}),
    health:health(events),publicHealth:campaign?null:health(rows.filter(r=>!r.user_id)),writeFailures };
}
