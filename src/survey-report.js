import { config } from './config.js';
import { db } from './db.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { surveyGoals, surveySources, surveyResults } from './survey-copy.js';
import { surveyQuota } from './survey-pilot.js';
import { surveySince } from './survey-after-start.js';

const day = 86400000;
function group(automatic = false) {
  const counts = choices => Object.fromEntries(choices.map(([id]) => [id,0]));
  return { selected:0, queued:0, sending:0, sent:0, failed:0, unknown:0, skipped:0,
    accepted:0, declined:0, first:0, second:0, finished:0, comments:0, problems:0, activated:0,
    seconds:0, failures:0, rejected:0, observed24h:0, saved24h:0, returned24h:0, paid24h:0,
    ...(automatic ? { delaySeconds:0 } : {}),
    goals:counts(surveyGoals), sources:counts(surveySources), results:counts(surveyResults) };
}

export function pilotReport(at = Date.now(), wave = 1) {
  if (config.testContour) return null;
  const automatic = wave === 'auto';
  const since = automatic ? surveySince() : db.prepare('SELECT prepared FROM survey_pilot_batch WHERE id=? AND platform=?').get(wave,config.botPlatform)?.prepared;
  if (!since) return null;
  const report = { version:1, ...(wave === 1 ? {} : { wave }), platform:config.botPlatform, since,
    ...(automatic ? { waiting:0 } : {}), empty:group(automatic), saved:group(automatic) };
  const rows = automatic
    ? db.prepare(`SELECT p.*, n.submitted FROM survey_after_start p JOIN users u ON u.id=p.user_id
      LEFT JOIN survey_after_start_notes n ON p.user_id=n.user_id WHERE ${analyticsUserCondition}`).all(...analyticsExcludedIds)
    : db.prepare(`SELECT p.*, n.submitted FROM survey_pilot p JOIN users u ON u.id=p.user_id
      LEFT JOIN survey_pilot_notes n ON p.user_id=n.user_id WHERE p.wave=? AND ${analyticsUserCondition}`).all(wave,...analyticsExcludedIds);
  for (const r of rows) {
    if (automatic && r.status === 'queued') { report.waiting++; continue; }
    const g = report[r.cohort], s = JSON.parse(r.state);
    if (automatic && r.sent) g.delaySeconds += Math.max(0,Math.round((r.sent-r.due)/1000));
    g.selected++;
    g[r.status]++;
    g.failures += r.failures;
    g.rejected += r.rejected;
    if (s.accepted) g.accepted++;
    if (s.declined) g.declined++;
    if (s.goal && (s.goal !== 'save' || s.source)) {
      g.first++;
      g.goals[s.goal]++;
      if (s.source) g.sources[s.source]++;
    }
    if (s.answer) { g.second++; g.results[s.answer]++; }
    if (s.finished) {
      g.finished++;
      g.seconds += Math.max(0,Math.round((s.finished-s.accepted)/1000));
      if (s.tone === 'negative') g.problems++;
    }
    if (r.submitted) g.comments++;
    if (s.activated) g.activated++;
    if (!automatic && r.sent && r.sent+day <= at) {
      const start = new Date(r.sent).toISOString(), end = new Date(r.sent+day).toISOString();
      const seen = sql => Number(Boolean(db.prepare(sql).get(r.user_id,start,end)));
      g.observed24h++;
      g.saved24h += seen("SELECT 1 FROM recipes WHERE user_id=? AND created_at>=? AND created_at<? AND status IN ('ready','archived')");
      g.returned24h += seen("SELECT 1 FROM product_events WHERE user_id=? AND created_at>=? AND created_at<? AND event IN ('screen_view','workspace_view','workspace_action','workspace_interaction')");
      g.paid24h += seen("SELECT 1 FROM payment_orders WHERE user_id=? AND paid_at>=? AND paid_at<? AND is_test=0 AND status='paid'");
    }
  }
  return report;
}

function validCounters(value, shape) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === Object.keys(shape).length
    && Object.entries(shape).every(([k,v]) => Object.hasOwn(value,k) && (typeof v === 'object'
      ? validCounters(value[k],v) : Number.isSafeInteger(value[k]) && value[k] >= 0));
}

export function validMaxPilot(data, wave = 1) {
  const automatic = wave === 'auto';
  if (!data || data.platform !== 'max' || data.version !== 1 ||
      (automatic && (!Number.isSafeInteger(data.waiting) || data.waiting < 0)) ||
      (wave === 1 ? 'wave' in data : data.wave !== wave) ||
      Object.keys(data).length !== (automatic ? 7 : wave === 2 ? 6 : 5) ||
      !Number.isSafeInteger(data.since) || data.since <= 0) return false;
  return ['empty','saved'].every(k => {
    const g = data[k];
    return validCounters(g,group(automatic)) && (automatic ? g.queued === 0 : g.selected <= surveyQuota(wave,'max')[k])
      && g.selected === g.queued+g.sending+g.sent+g.failed+g.unknown+g.skipped
      && g.accepted+g.declined <= g.sent && g.first <= g.accepted && g.second <= g.first && g.finished <= g.second
      && g.activated <= g.finished && g.comments <= g.finished && g.problems <= g.finished
      && g.observed24h <= g.sent && Math.max(g.saved24h,g.returned24h,g.paid24h) <= g.observed24h
      && [g.goals,g.sources,g.results].every((c,i) => Object.values(c).reduce((a,b) => a+b,0) === [g.first,g.goals.save,g.second][i]);
  });
}

export async function pilotDashboard(transport = fetch, wave = 1) {
  if (config.testContour || config.botPlatform !== 'telegram') return null;
  const telegram = pilotReport(Date.now(),wave);
  if (!telegram) return null;
  const { maxFunnelOrigin:origin, maxFunnelToken:token } = config;
  let max = null;
  if (origin === 'https://recipeboibot-max.89-223-123-75.sslip.io' && /^[A-Za-z0-9_-]{43,128}$/.test(token)) {
    try {
      const query = wave === 'auto' ? '?wave=auto' : wave === 2 ? '?wave=2' : '';
      const response = await transport(origin+'/api/internal/survey-pilot'+query, { redirect:'error', signal:AbortSignal.timeout(4500),
        headers:{ authorization:'Bearer '+token } });
      if (response.ok) {
        const data = await response.json();
        if (validMaxPilot(data,wave)) max = data;
      }
    } catch { /* Missing coverage is shown separately. */ }
  }
  return { telegram, max };
}
