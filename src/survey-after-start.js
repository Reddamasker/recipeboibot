import { config } from './config.js';
import { db } from './db.js';
import { log } from './log.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { automaticSurveys, availableRecipient, surveyRetired, surveysEnabled, transaction, verifySurveyBot } from './survey-delivery.js';
import { key } from './survey-flow.js';

const day = 24 * 60 * 60 * 1000;
const interval = 30000;
const max = config.botPlatform === 'max';
const privateTarget = max ? /^max:[1-9]\d*$/ : /^[1-9]\d*$/;
if (surveysEnabled) db.exec(`
  CREATE TABLE IF NOT EXISTS survey_after_start_rollout (
    platform TEXT PRIMARY KEY, since INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS survey_after_start (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    started INTEGER NOT NULL, due INTEGER NOT NULL, state TEXT NOT NULL,
    cohort TEXT CHECK(cohort IN ('empty','saved')),
    status TEXT NOT NULL CHECK(status IN ('queued','sending','sent','failed','unknown','skipped')),
    attempted INTEGER, sent INTEGER, delivery_code INTEGER, retry_at INTEGER,
    failures INTEGER NOT NULL DEFAULT 0, rejected INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS survey_due ON survey_after_start(status,due);
  CREATE TABLE IF NOT EXISTS survey_after_start_notes (
    user_id TEXT PRIMARY KEY REFERENCES survey_after_start(user_id) ON DELETE CASCADE,
    body TEXT NOT NULL, submitted INTEGER NOT NULL
  );
`);

export function surveySince() {
  if (!surveysEnabled) return null;
  return db.prepare('SELECT since FROM survey_after_start_rollout WHERE platform=?').get(config.botPlatform)?.since ?? null;
}

const outsidePilot = `NOT EXISTS (SELECT 1 FROM private_test_profiles t WHERE t.owner_user_id=u.id OR t.test_user_id=u.id)
  AND NOT EXISTS (SELECT 1 FROM survey_pilot p WHERE p.user_id=u.id)`;

// Capture a real start before the chat handler grants access. App-only profiles
// can already exist, and a subsequent deep link must never move the deadline.
export function registerSurveyStart(user, message, now = Date.now()) {
  if (!surveysEnabled || surveyRetired() || user.is_allowed || message.chat?.type !== 'private' || message.from?.is_bot ||
      !privateTarget.test(user.telegram_id) || String(message.from?.id) !== user.telegram_id ||
      String(message.chat.id) !== user.telegram_id || !/^\/start(?:@[a-zA-Z0-9_]+)?(?:\s|$)/i.test(message.text?.trim() || '')) return;
  const since = surveySince();
  if (since === null) return;
  const timestamp = max && /^start:\d+$/.test(message.message_id)
    ? Number(message.message_id.slice(6)) : Number(message.date)*1000;
  // Telegram timestamps have one-second precision. Queueing starts no earlier
  // than the platform event and never on an update from before the rollout.
  if (timestamp > 0 && timestamp < Math.floor(since/1000)*1000) return;
  const started = timestamp > 0 && timestamp <= now ? Math.max(timestamp,since) : now;
  db.prepare(`INSERT OR IGNORE INTO survey_after_start(user_id,started,due,state,status)
    SELECT u.id,?,?,?,'queued' FROM users u WHERE u.id=? AND u.is_allowed=0 AND ${analyticsUserCondition} AND ${outsidePilot}
    AND NOT EXISTS (SELECT 1 FROM acquisition_starts a WHERE a.user_id=u.id)`)
    .run(started,started+day,JSON.stringify({ step:'consent', automatic:true, nonce:key() }),user.id,...analyticsExcludedIds);
}

function claim(id, at) {
  return transaction(() => {
    const row = db.prepare(`SELECT p.user_id,p.state,u.telegram_id,
      CASE WHEN EXISTS (SELECT 1 FROM recipes r WHERE r.user_id=p.user_id AND r.status IN ('ready','archived'))
        THEN 'saved' ELSE 'empty' END cohort,
      (${availableRecipient} AND ${outsidePilot}) allowed
      FROM survey_after_start p JOIN users u ON u.id=p.user_id WHERE p.user_id=? AND p.status='queued'
        AND p.due<=? AND (p.retry_at IS NULL OR p.retry_at<=?)`)
      .get(...analyticsExcludedIds,id,at,at);
    if (!row) return null;
    const allowed = row.allowed && privateTarget.test(row.telegram_id);
    db.prepare(`UPDATE survey_after_start SET cohort=?,status=?,attempted=?,retry_at=NULL,delivery_code=NULL WHERE user_id=? AND status='queued'`)
      .run(row.cohort,allowed ? 'sending' : 'skipped',allowed ? at : null,id);
    return allowed ? row : null;
  });
}

let running = null, timer = null, resumeAt = 0;
async function dispatch(tg, identify, now) {
  const at = now();
  if (!surveysEnabled || surveyRetired() || at < resumeAt || surveySince() === null) return;
  // If the process died after a claim the provider may already have the message.
  db.prepare("UPDATE survey_after_start SET status='unknown' WHERE status='sending' AND attempted<?").run(at-120000);
  const due = db.prepare(`SELECT user_id FROM survey_after_start WHERE status='queued'
    AND due<=? AND (retry_at IS NULL OR retry_at<=?) ORDER BY due LIMIT 25`).all(at,at);
  if (!due.length) return;
  await verifySurveyBot(identify);
  for (const {user_id:id} of due) {
    const row = claim(id,now());
    if (!row) continue;
    const result = await automaticSurveys.send(row,row.telegram_id,tg,now);
    if (result.sent || result.code === 403 || result.code === 400) continue;
    if (result.code === 429) {
      // A definitive rate-limit refusal can safely be retried after the cooldown.
      resumeAt = now() + Math.max(30,Number(result.retryAfter)||0)*1000;
      db.prepare("UPDATE survey_after_start SET status='queued', retry_at=? WHERE user_id=? AND status='failed' AND delivery_code=429").run(resumeAt,id);
    }
    log('warn','survey_delivery_interrupted',{ code:result.code || 'unknown' });
    break;
  }
}

export function runSurveyCycle(tg, identify, now = Date.now) {
  if (!running) running = dispatch(tg,identify,now).finally(() => { running=null; });
  return running;
}

export function startSurveyScheduler(tg, identify) {
  if (!surveysEnabled || surveyRetired() || config.dashboardPreview || (!max && !config.telegramPolling)) return;
  db.prepare('INSERT OR IGNORE INTO survey_after_start_rollout(platform,since) VALUES(?,?)').run(config.botPlatform,Date.now());
  const tick = () => runSurveyCycle(tg,identify).catch(() => log('warn','survey_cycle_failed',{}));
  clearInterval(timer);
  timer = setInterval(tick,interval);
  timer.unref();
  void tick();
}

export function stopSurveyScheduler() {
  clearInterval(timer);
  timer = null;
  return running;
}
