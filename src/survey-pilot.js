import { db } from './db.js';
import { config } from './config.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { surveyReplyTo, key, surveyPanel, surveyNext, replyTitle } from './survey-flow.js';
import { grantSubscription, unlockFirstRecipe } from './subscriptions.js';

const day = 86400000;
const max = config.botPlatform === 'max';
export function surveyQuota(wave, platform = config.botPlatform) {
  if (wave === 1) return platform === 'max' ? { empty:9, saved:4 } : { empty:1, saved:1 };
  if (wave === 2) return platform === 'max' ? { empty:8, saved:5 } : { empty:2, saved:0 };
  throw Error('Unknown survey wave');
}
const enabled = !config.testContour && ['telegram', 'max'].includes(config.botPlatform);
if (enabled) db.exec(`
  CREATE TABLE IF NOT EXISTS survey_pilot_batch (
    id INTEGER PRIMARY KEY CHECK(id=1), platform TEXT NOT NULL, prepared INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS survey_pilot (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    cohort TEXT NOT NULL CHECK(cohort IN ('empty','saved')), state TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','sending','sent','failed','unknown','skipped')),
    attempted INTEGER, sent INTEGER, failures INTEGER NOT NULL DEFAULT 0, rejected INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS survey_pilot_notes (
    user_id TEXT PRIMARY KEY REFERENCES survey_pilot(user_id) ON DELETE CASCADE,
    body TEXT NOT NULL, submitted INTEGER NOT NULL
  );
`);
if (enabled && !db.prepare('PRAGMA table_info(survey_pilot)').all().some(column => column.name === 'wave')) {
  transaction(() => {
    if (db.prepare('PRAGMA table_info(survey_pilot)').all().some(column => column.name === 'wave')) return;
    db.exec(`
      ALTER TABLE survey_pilot_batch RENAME TO survey_pilot_batch_legacy;
      CREATE TABLE survey_pilot_batch (
        id INTEGER PRIMARY KEY CHECK(id IN (1,2)), platform TEXT NOT NULL, prepared INTEGER NOT NULL
      );
      INSERT INTO survey_pilot_batch SELECT id,platform,prepared FROM survey_pilot_batch_legacy;
      DROP TABLE survey_pilot_batch_legacy;
      ALTER TABLE survey_pilot ADD COLUMN wave INTEGER NOT NULL DEFAULT 1 CHECK(wave IN (1,2));
      ALTER TABLE survey_pilot ADD COLUMN delivery_code INTEGER;
    `);
  });
}
// Unconfirmed comments never enter the database, backups or analytics.
const drafts = new Map();
function keepDraft(id, body, at) {
  const draft = { body, expires:at+day };
  drafts.set(id,draft);
  setTimeout(() => { if (drafts.get(id) === draft) drafts.delete(id); },day).unref();
}

function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

const eligible = `${analyticsUserCondition} AND u.is_allowed=1
 AND ${max ? "EXISTS (SELECT 1 FROM max_chat_bindings b WHERE u.telegram_id='max:'||b.user_id)"
   : "u.telegram_id GLOB '[1-9]*' AND u.telegram_id NOT GLOB '*[^0-9]*'"}
 AND NOT EXISTS (SELECT 1 FROM trial_reminder_deliveries t WHERE t.user_id=u.id AND t.opted_out_at IS NOT NULL)
 AND NOT EXISTS (SELECT 1 FROM trial_digest_members t WHERE t.user_id=u.id AND t.opted_out_at IS NOT NULL)
 AND NOT EXISTS (SELECT 1 FROM trial_reminder_members m WHERE m.user_id=u.id AND m.stop_reason IN ('recipient_unavailable','opt_out'))
 AND NOT EXISTS (SELECT 1 FROM trial_digest_parts m WHERE m.user_id=u.id AND m.error_code='recipient_unavailable')
 AND NOT EXISTS (SELECT 1 FROM pending_intents t WHERE t.user_id=u.id AND json_extract(t.payload_json,'$.kind')='feedback')`;

function candidates(at) {
  const rows = db.prepare(`WITH dates AS (SELECT ? AS start, ? AS finish), activity(uid,ts,meaningful) AS (
    SELECT user_id,created_at,NOT(event='step_submit' AND step='home') FROM product_events,dates
      WHERE created_at>=start AND created_at<finish AND event IN ('screen_view','workspace_view','workspace_action','workspace_interaction','step_submit')
    UNION ALL SELECT user_id,created_at,1 FROM recipe_engagement,dates WHERE event='recipe_opened' AND created_at>=start AND created_at<finish
    UNION ALL SELECT user_id,created_at,1 FROM recipes,dates WHERE status IN ('ready','archived') AND created_at>=start AND created_at<finish
    UNION ALL SELECT user_id,created_at,1 FROM import_jobs,dates WHERE created_at>=start AND created_at<finish
    UNION ALL SELECT user_id,started_at,0 FROM tagged_bot_starts,dates WHERE started_at>=start AND started_at<finish
  )
  SELECT u.id, u.telegram_id, CASE WHEN EXISTS (SELECT 1 FROM recipes r WHERE r.user_id=u.id AND r.status IN ('ready','archived'))
    THEN 'saved' ELSE 'empty' END cohort FROM activity a JOIN users u ON a.uid=u.id
  WHERE ${eligible} GROUP BY u.id HAVING max(meaningful)=1 AND max(ts)<? ORDER BY random()`)
    .all(new Date(at-14*day).toISOString(), new Date(at).toISOString(), ...analyticsExcludedIds, new Date(at-day).toISOString());
  return rows.filter(r => (max ? /^max:[1-9]\d*$/ : /^[1-9]\d*$/).test(r.telegram_id));
}

function prepare(at, wave, quota) {
  const existing = db.prepare('SELECT platform FROM survey_pilot_batch WHERE id=?').get(wave);
  if (existing) {
    if (existing.platform !== config.botPlatform) throw Error('Survey database mismatch');
    return;
  }
  if (wave === 2 && !db.prepare('SELECT 1 FROM survey_pilot_batch WHERE id=1 AND platform=?').get(config.botPlatform))
    throw Error('Missing first survey wave');
  const previous = new Set(db.prepare('SELECT user_id FROM survey_pilot').all().map(row => row.user_id));
  const pool = candidates(at).filter(row => !previous.has(row.id));
  db.prepare('INSERT INTO survey_pilot_batch(id,platform,prepared) VALUES(?,?,?)').run(wave, config.botPlatform, at);
  for (const [cohort, count] of Object.entries(quota)) {
    const group = pool.filter(r => r.cohort === cohort).slice(0, count);
    if (group.length !== count) throw Error('Insufficient eligible recipients');
    for (const r of group) db.prepare("INSERT INTO survey_pilot(user_id,cohort,wave,state,status) VALUES(?,?,?,?,'queued')")
      .run(r.id, cohort, wave, JSON.stringify({ step:'consent', nonce:key(), wave }));
  }
}

function deliveryId(result, target) {
  if (result?.chat?.type !== 'private' || String(result.chat.id) !== target ||
      !(max ? typeof result.message_id === 'string' && result.message_id.length > 0 : Number.isSafeInteger(result.message_id) && result.message_id > 0))
    throw Error('Unconfirmed private message');
  return result.message_id;
}

export function pilotStatus(wave = 1) {
  if (!enabled) return null;
  return db.prepare('SELECT cohort,status,count(*) n FROM survey_pilot WHERE wave=? GROUP BY cohort,status ORDER BY cohort,status').all(wave);
}

// Manual operator entrypoint only. Never called by startup, cron, HTTP or chat.
// A committed claim is never retried, even when the network result is ambiguous.
export async function pilotRun(phase, tg, identify, now = Date.now, wave = 1) {
  if (!enabled || !['prepare','send'].includes(phase)) throw Error('Survey pilot unavailable');
  const quota = surveyQuota(wave);
  const me = await identify();
  if (!me?.is_bot || me.username !== (max ? 'id500912857935_bot' : 'Recipeboibot')) throw Error('Survey bot mismatch');
  if (phase === 'prepare') transaction(() => prepare(now(), wave, quota));
  else {
    const batch = db.prepare('SELECT * FROM survey_pilot_batch WHERE id=?').get(wave);
    if (batch?.platform !== config.botPlatform || now()-batch.prepared > 3600000) throw Error('No current pilot roster');
    const slots = db.prepare("SELECT * FROM survey_pilot WHERE wave=? ORDER BY rowid").all(wave);
    if (Object.entries(quota).some(([group,n]) => slots.filter(r => r.cohort===group).length > n)) throw Error('Pilot cap exceeded');
    for (const slot of slots.filter(r => r.status === 'queued')) {
      const target = transaction(() => {
        const at = now();
        if (!db.prepare("UPDATE survey_pilot SET status='sending',attempted=? WHERE user_id=? AND status='queued'").run(at, slot.user_id).changes) return;
        const row = candidates(at).find(r => r.id === slot.user_id && r.cohort === slot.cohort);
        if (!row) db.prepare("UPDATE survey_pilot SET status='skipped' WHERE user_id=?").run(slot.user_id);
        return row?.telegram_id;
      });
      if (!target) continue;
      const s = JSON.parse(slot.state);
      try {
        s.mid = deliveryId(await tg('sendMessage', { chat_id:target, ...surveyPanel(s) }), target);
        db.prepare("UPDATE survey_pilot SET status='sent',sent=?,state=? WHERE user_id=? AND status='sending'")
          .run(now(), JSON.stringify(s), slot.user_id);
      } catch (error) {
        const code = error.telegramStatus || error.status;
        const status = code >= 400 && code < 500 ? 'failed' : 'unknown';
        db.prepare('UPDATE survey_pilot SET status=?,delivery_code=? WHERE user_id=?')
          .run(status, Number.isInteger(code) ? code : null, slot.user_id);
        if (code !== 403) break;
      }
    }
  }
  return pilotStatus(wave);
}

function save(id, s) {
  db.prepare('UPDATE survey_pilot SET state=? WHERE user_id=?').run(JSON.stringify(s),id);
}

function commitChoice(id, state, action, at) {
  return transaction(() => {
    const row = db.prepare('SELECT state FROM survey_pilot WHERE user_id=?').get(id);
    if (row?.state !== state) return;
    const s = JSON.parse(state);
    const next = surveyNext(s, action, at, id);
    next.redraw = true;
    next.previous = s.nonce + ':' + action;
    if (action === 'skip') drafts.delete(id);
    if (action === 'submit' || action === 'problem') {
      const draft = drafts.get(id);
      if (!draft || at >= draft.expires) {
        const reset = { ...s, step:'comment', nonce:key(), previous:next.previous, redraw:true };
        save(id, reset);
        return reset;
      }
      db.prepare('INSERT INTO survey_pilot_notes(user_id,body,submitted) VALUES(?,?,?)').run(id,draft.body,at);
      drafts.delete(id);
    }
    if (next.step === 'activated') {
      const previous = db.prepare('SELECT plan FROM user_subscriptions WHERE user_id=? AND revoked_at IS NULL AND expires_at>?')
        .get(id,new Date(at).toISOString());
      grantSubscription(id,previous?.plan === 'premium' ? 'premium' : 'subscription',next.expires,new Date(at));
      unlockFirstRecipe(id,new Date(at));
      db.prepare('UPDATE payment_recurring SET next_charge_at=?,updated_at=? WHERE user_id=? AND enabled=1 AND next_charge_at<?')
        .run(next.expires,new Date(at).toISOString(),id,next.expires);
    }
    save(id,next);
    return next;
  });
}

function current(id) {
  return db.prepare("SELECT state FROM survey_pilot WHERE user_id=? AND status='sent'").get(id)?.state;
}

export async function handlePilot(update, tg, url, at = Date.now()) {
  if (!enabled) return false;
  const cb = update.callback_query, msg = cb ? cb.message : update.message;
  if (cb && !String(cb.data || '').startsWith('sp1:')) return false;
  const target = String(msg?.chat?.id);
  if (msg?.chat?.type !== 'private' || String((cb || msg).from?.id) !== target) return false;
  const row = db.prepare("SELECT p.user_id,p.state FROM survey_pilot p JOIN users u ON u.id=p.user_id WHERE u.telegram_id=? AND u.is_allowed=1 AND p.status='sent'").get(target);
  if (!row) return false;
  const { user_id:id, state } = row, s = JSON.parse(state);
  const post = async body => deliveryId(await tg('sendMessage', { chat_id:target, ...body }), target);
  const render = next => tg('editMessageText', { chat_id:target, message_id:next.mid, ...surveyPanel(next,url) });
  try {
    if (cb) {
      const match = msg.message_id === s.mid;
      const selected = match && surveyPanel(s,url).reply_markup.inline_keyboard.flat().some(b => b.callback_data === cb.data);
      const retry = match && s.redraw && cb.data === 'sp1:' + s.previous;
      await tg('answerCallbackQuery', { callback_query_id:cb.id,
        ...(!selected && !retry ? { text:'Этот шаг уже пройден.' } : {}) }).catch(() => {});
      if (!selected && !retry) {
        db.prepare('UPDATE survey_pilot SET rejected=rejected+1 WHERE user_id=?').run(id);
        return true;
      }
      if (current(id) !== state) return true;
      const action = cb.data.split(':')[2];
      if (selected && action === 'write') {
        const prompt = await post({ text:replyTitle + '\n\nДо 3000 символов. Пропустить — /cancel.',
          ...(!max ? { reply_markup:{ force_reply:true, input_field_placeholder:'Напиши здесь свой отзыв…' } } : {}) });
        if (current(id) === state) save(id,{ ...s, prompt, writing:at });
        return true;
      }
      const next = retry ? s : commitChoice(id,state,action,at);
      if (next) {
        await render(next);
        db.prepare('UPDATE survey_pilot SET state=? WHERE user_id=? AND state=?')
          .run(JSON.stringify({ ...next, redraw:false }),id,JSON.stringify(next));
      }
      return true;
    }
    const reply = surveyReplyTo(msg);
    const direct = reply && s.prompt && reply.message_id === s.prompt;
    if (!direct && reply?.from?.is_bot && reply.text?.startsWith(replyTitle)) {
      await post({ text:'Этот вопрос уже закрыт.' });
      return true;
    }
    if (!s.accepted || !s.prompt || (reply && !direct)) return false;
    const input = msg.text?.trim();
    if (input === '/cancel') {
      const next = commitChoice(id,state,'skip',at);
      if (next) await render(next);
      return true;
    }
    if (at-s.writing > 600000 || input?.startsWith('/') || msg.forward_origin || msg.maxLinkedContent ||
        msg.photo || msg.voice || msg.audio || msg.video || msg.document || (!direct && /^https?:\/\/\S+$/i.test(input))) {
      save(id,{ ...s, prompt:null, writing:null });
      if (!direct) return false;
      await post({ text:'Чтобы написать отзыв, нажми кнопку в опросе ещё раз.' });
      return true;
    }
    if (!input || input.length > 3000) {
      await post({ text:'Пришли отзыв текстом до 3000 символов или нажми /cancel.' });
      return true;
    }
    const next = { ...s, step:'review', nonce:key(), prompt:null, writing:null, redraw:false };
    next.mid = await post(surveyPanel(next,url));
    transaction(() => {
      if (current(id) !== state) return;
      keepDraft(id,input,at);
      save(id,next);
    });
    return true;
  } catch {
    db.prepare('UPDATE survey_pilot SET failures=failures+1 WHERE user_id=?').run(id);
    await post({ text:'Не удалось обновить опрос. Попробуй ещё раз.' }).catch(() => {});
    return true;
  }
}
