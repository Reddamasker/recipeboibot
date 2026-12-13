// Fixed server-side program. Run from /app via node --input-type=module - telegram|max.
// Do not import db.js or the dashboard: their startup code can write migrations.
import { DatabaseSync } from 'node:sqlite';
import { config } from './src/config.js';
import { analyticsExcludedIds, analyticsUserCondition } from './src/analytics-exclusions.js';
import { surveyResults } from './src/survey-copy.js';

const day = 86400000;
const offset = 3 * 3600000;
const date = ms => new Date(ms + offset).toISOString().slice(0, 10);
const iso = ms => new Date(ms).toISOString();
const percent = (n, d) => d ? 100 * n / d : null;
const now = Date.now();
const today = Math.floor((now + offset) / day) * day - offset;
const windows = { yesterday: [1, 0], previousDay: [2, 1], weekAgo: [8, 7], last7: [7, 0], previous7: [14, 7] };

function read(db, platform) {
  const has = table => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
  const since = table => has(table) ? db.prepare("SELECT value FROM " + table + " WHERE key='tracking_since'").get()?.value : null;
  const productSince = since('product_analytics_metadata');
  const openedSince = since('recipe_engagement_metadata');
  const eligible = 'JOIN users u ON u.id=e.user_id WHERE ' + analyticsUserCondition;
  const params = analyticsExcludedIds;
  // First ever observed opening, including activity before all comparison windows.
  const cohorts = new Map();
  if (has('recipe_engagement') && openedSince) {
    const rows = db.prepare(`WITH days AS (
      SELECT DISTINCT e.user_id, date(e.created_at, '+3 hours') d FROM recipe_engagement e
      ${eligible} AND e.event='recipe_opened' AND e.created_at < ?
    ), first AS (SELECT user_id, min(d) d FROM days GROUP BY user_id)
    SELECT f.d, count(*) n, count(a.user_id) d1, count(b.user_id) d7
    FROM first f LEFT JOIN days a ON a.user_id=f.user_id AND a.d=date(f.d,'+1 day')
    LEFT JOIN days b ON b.user_id=f.user_id AND b.d=date(f.d,'+7 days')
    WHERE f.d>=? GROUP BY f.d`).all(...params, iso(today), date(today - 21 * day));
    for (const row of rows) cohorts.set(row.d, row);
  }
  function retention(start, end, lag) {
    const first = start - lag * day, until = end - lag * day;
    if (!has('recipe_engagement') || !(Date.parse(openedSince) <= first)) return null;
    let eligible = 0, returned = 0;
    for (let at = first; at < until; at += day) {
      const row = cohorts.get(date(at));
      if (row) { eligible += row.n; returned += row['d' + lag]; }
    }
    return { from: date(first), through: date(until - day), eligible, returned, percent: percent(returned, eligible) };
  }

  function window([back, until]) {
    const start = today - back * day, end = today - until * day;
    const range = [iso(start), iso(end)];
    const all = (sql, column = 'created_at') => db.prepare(`${sql} ${eligible}
      AND e.${column} >= ? AND e.${column} < ?`).all(...params, ...range);
    const tracked = has('product_events') && Date.parse(productSince) <= start;
    const events = tracked ? all(`SELECT
      count(DISTINCT CASE WHEN event IN ('screen_view','workspace_view','workspace_action','workspace_interaction')
        THEN e.user_id END) active,
      count(*) FILTER (WHERE event='operation_finished' AND step='import') attempts,
      count(*) FILTER (WHERE event='operation_finished' AND step='import' AND json_extract(detail_json,'$.status')>=400) errors,
      count(*) FILTER (WHERE event='operation_finished' AND step='import' AND json_extract(detail_json,'$.status')>=500) serverErrors
      FROM product_events e`)[0] : null;
    if (events) events.errorPercent = percent(events.errors, events.attempts);
    const imports = has('import_jobs') ? all(`SELECT count(*) jobs,
      count(*) FILTER (WHERE status='ready') ready,
      count(*) FILTER (WHERE status IN ('failed','interrupted')) failed
      FROM import_jobs e`)[0] : null;
    if (imports) {
      imports.pending = imports.jobs - imports.ready - imports.failed;
      imports.readyPercent = percent(imports.ready, imports.jobs);
    }
    const cards = has('recipes') ? all(`SELECT
      count(*) FILTER (WHERE origin='imported' AND status IN ('ready','archived')) imported,
      count(*) FILTER (WHERE origin='generated' AND status IN ('ready','archived')) generated
      FROM recipes e`)[0] : null;
    const payments = has('payment_orders') ? all(`SELECT
      count(*) FILTER (WHERE status='paid' AND is_test=0) paid FROM payment_orders e`, 'paid_at')[0].paid : null;
    const web = platform === 'telegram' ? {
      visits: has('landing_visits') ? db.prepare('SELECT count(*) n FROM landing_visits WHERE opened_at>=? AND opened_at<?').get(...range).n : null,
      catalogSessionsOpened: tracked ? db.prepare(`SELECT count(DISTINCT subject) n FROM product_events
        WHERE user_id IS NULL AND event='catalog_open' AND created_at>=? AND created_at<?`).get(...range).n : null,
      d1: null, d7: null
    } : null;
    return { from: date(start), through: date(end - day), d1: retention(start, end, 1), d7: retention(start, end, 7),
      newAccounts: db.prepare(`SELECT count(*) n FROM users u WHERE ${analyticsUserCondition}
        AND u.created_at>=? AND u.created_at<?`).get(...params, ...range).n,
      events, imports, cards, payments, web, provider: providers(db, eligible, [...params, ...range], has('provider_requests')) };
  }

  const latest = has('product_events') ? db.prepare(`SELECT max(e.created_at) at FROM product_events e ${eligible}`).get(...params).at : null;
  return { version: 1, platform, source: 'SQLite', timeZone: 'Europe/Moscow', generatedAt: iso(now),
    latestEventAt: latest ? iso(Date.parse(latest)) : null,
    windows: Object.fromEntries(Object.entries(windows).map(([name, range]) => [name, window(range)])),
    survey: has('survey_pilot_batch') && has('survey_pilot') ? survey(db, platform, eligible) : null };
}

function providers(db, eligible, params, available) {
  if (!available) return null;
  // Do not export arbitrary model names, folder identifiers or provider responses.
  const rows = db.prepare(`SELECT CASE
    WHEN model LIKE 'gpt://%/aliceai-llm-flash' OR model='aliceai-llm-flash' THEN 'yandex/flash'
    WHEN model LIKE 'gpt://%/aliceai-llm' OR model='aliceai-llm' THEN 'yandex/alice'
    WHEN model LIKE 'gpt://%/qwen%' THEN 'yandex/qwen'
    WHEN model LIKE 'speechkit/%' THEN 'yandex/speechkit'
    WHEN model LIKE 'art://%' THEN 'yandex/art'
    WHEN model LIKE 'gpt://%' THEN 'yandex/other'
    WHEN model LIKE 'gpt-%' OR model LIKE 'whisper-%' THEN 'openai'
    ELSE 'unknown' END family,
    count(*) calls, count(*) FILTER (WHERE status!='ok') errors,
    count(*) FILTER (WHERE usage_complete=0) missingUsage,
    sum(input_units) input, sum(cached_input_units) cached, sum(output_units) output
    FROM provider_requests e ${eligible} AND e.created_at>=? AND e.created_at<? GROUP BY family ORDER BY family`).all(...params);
  return { byModel: rows, calls: rows.reduce((n, r) => n + r.calls, 0),
    errors: rows.reduce((n, r) => n + r.errors, 0) };
}

function survey(db, platform, eligible) {
  const batch = db.prepare('SELECT platform,prepared FROM survey_pilot_batch WHERE id=1').get();
  if (!batch || batch.platform !== platform) return null;
  const result = { since: iso(batch.prepared), selected: 0, sent: 0, accepted: 0, declined: 0, finished: 0,
    problems: 0, answers: Object.fromEntries(surveyResults.map(([id]) => [id, 0])) };
  for (const row of db.prepare(`SELECT e.status,e.state FROM survey_pilot e ${eligible}`).all(...analyticsExcludedIds)) {
    const state = JSON.parse(row.state);
    result.selected++;
    if (row.status === 'sent') result.sent++;
    if (state.accepted) result.accepted++;
    if (state.declined) result.declined++;
    if (Object.hasOwn(result.answers, state.answer)) result.answers[state.answer]++;
    if (state.finished) {
      result.finished++;
      if (state.tone === 'negative') result.problems++;
    }
  }
  return result;
}

const platform = process.argv[2];
if (!['telegram', 'max'].includes(platform) || platform !== config.botPlatform || config.testContour) {
  throw Error('Wrong daily review contour');
}
const db = new DatabaseSync(config.databasePath, { readOnly: true, timeout: 2000 });
try {
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
  const report = read(db, platform);
  db.exec('COMMIT');
  console.log(JSON.stringify(report));
} finally {
  db.close();
}
