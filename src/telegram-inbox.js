import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { db } from './db.js';
import { log } from './log.js';
import { replyTitle } from './survey-flow.js';

const attempt = new AsyncLocalStorage();
const maxAttempts = 4;
const pick = (value, keys) => value && Object.fromEntries(keys.filter(key => value[key] !== undefined).map(key => [key, value[key]]));
const person = value => pick(value, ['id', 'is_bot', 'first_name', 'last_name', 'username']);
const chat = value => pick(value, ['id', 'type', 'title']);
const media = value => pick(value, ['file_id', 'file_unique_id', 'duration', 'mime_type']);

// Keep only fields consumed by the chat workflows. Reply text is used solely
// to recognize the bot's own survey prompt. Forward attribution is unnecessary.
function compactUpdate(update) {
  const { update_id, message: m, callback_query: cb, my_chat_member: member } = update;
  if (cb) return { update_id, callback_query: { id: cb.id, data: cb.data, from: person(cb.from),
    message: cb.message && { message_id: cb.message.message_id, chat: chat(cb.message.chat) } } };
  if (member) return { update_id, my_chat_member: { chat: chat(member.chat), from: person(member.from),
    old_chat_member: pick(member.old_chat_member, ['status']), new_chat_member: pick(member.new_chat_member, ['status']) } };
  if (!m) return null;
  const reply = m.reply_to_message;
  return { update_id, message: { ...pick(m, ['message_id', 'date', 'text', 'caption']), chat: chat(m.chat), from: person(m.from),
    photo: m.photo?.length ? [media(m.photo.at(-1))] : undefined, voice: media(m.voice), audio: media(m.audio),
    document: m.document && true, video: m.video && true, sticker: m.sticker && true,
    forward_origin: (m.forward_origin || m.forward_from || m.forward_from_chat || m.forward_date) ? true : undefined,
    reply_to_message: reply && { message_id: reply.message_id, from: pick(reply.from, ['is_bot','username']),
      text: reply.text?.startsWith(replyTitle) ? replyTitle : undefined } } };
}

export function recordTelegramBatch(updates) {
  let offset = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const update of updates) {
      if (!Number.isSafeInteger(update.update_id) || update.update_id < 0) throw Error('Invalid Telegram update ID');
      const body = compactUpdate(update);
      if (body) {
        const dialog = (body.message || body.callback_query?.message || body.my_chat_member)?.chat?.id;
        const at = new Date().toISOString();
        db.prepare(`INSERT OR IGNORE INTO processed_updates(update_id,created_at,status,updated_at,body,dialog)
          VALUES(?,?,'queued',?,?,?)`).run(String(update.update_id), at, at, JSON.stringify(body), String(dialog ?? update.update_id));
      }
      offset = Math.max(offset, update.update_id + 1);
    }
    db.exec('COMMIT');
    return offset;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function finish(id, reason = null) {
  db.prepare(`UPDATE processed_updates SET status=?,reason=?,updated_at=?,body=NULL,dialog=NULL,effect=0,available_at=0
    WHERE update_id=? AND body IS NOT NULL`).run(reason ? 'failed' : 'done', reason, new Date().toISOString(), id);
}

// Mark committed workflow writes in their own transaction. TEMP triggers are
// private to the polling connection; writes from unrelated async work have no ID.
let installed = false;
function trackWorkflowWrites() {
  if (installed) return;
  db.function('telegram_work_id', () => attempt.getStore()?.active ? attempt.getStore().id : null);
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name<>'processed_updates'").all();
  for (const { name } of tables) {
    const table = name.replaceAll('"', '""');
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS "tg_work_${action}_${table}" AFTER ${action} ON main."${table}"
        WHEN telegram_work_id() IS NOT NULL BEGIN UPDATE processed_updates SET effect=1
          WHERE update_id=telegram_work_id() AND effect=0; END`);
    }
  }
  installed = true;
}

export function recoverTelegramInbox() {
  trackWorkflowWrites();
  const interrupted = db.prepare("SELECT update_id,effect,attempts FROM processed_updates WHERE status='processing' AND body IS NOT NULL").all();
  for (const row of interrupted) {
    if (row.effect || row.attempts >= maxAttempts) finish(row.update_id, row.effect ? 'interrupted_after_effect' : 'retry_limit');
    else db.prepare("UPDATE processed_updates SET status='queued' WHERE update_id=?").run(row.update_id);
  }
  // Old pollers could acknowledge the platform after an error. Without a body
  // or effect record there is no safe way to reconstruct their workflow.
  db.prepare(`UPDATE processed_updates SET status='failed',reason='legacy_outcome_unknown'
    WHERE body IS NULL AND reason IS NULL AND status IN ('failed','processing')`).run();
}

const transient = error => error?.telegramStatus === 429 || error?.telegramStatus >= 500
  || ['TimeoutError','AbortError'].includes(error?.name) || error?.errcode === 5 || error?.errcode === 6
  || ['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET'].includes(error?.cause?.code || error?.code);

export async function telegramWorkflowCall(method, request, wait = sleep) {
  const ctx = attempt.getStore();
  if (!ctx?.active) return request();
  if (ctx.unknown) throw ctx.unknown;
  const ephemeral = ['getFile','sendChatAction','answerCallbackQuery'].includes(method);
  if (!ephemeral) db.prepare('UPDATE processed_updates SET effect=1 WHERE update_id=? AND effect=0').run(ctx.id);
  for (let n = 1; ; n++) {
    try {
      const result = await request();
      if (!ephemeral) ctx.lastRejection = null;
      return result;
    } catch (error) {
      const status = error?.telegramStatus;
      const noConnection = ['ECONNREFUSED','EAI_AGAIN','ENOTFOUND','UND_ERR_CONNECT_TIMEOUT'].includes(error?.cause?.code);
      if (!ephemeral && !noConnection && (!status || status >= 500)) {
        ctx.unknown = Object.assign(new Error('Telegram delivery outcome unknown'), { deliveryUnknown: true });
        throw ctx.unknown;
      }
      const delay = (error.retryAfter || n) * 1000;
      if (n >= 3 || !(noConnection || transient(error)) || delay > 10000) {
        if (!ephemeral) ctx.lastRejection = error;
        throw error;
      }
      await wait(delay);
    }
  }
}

export async function drainTelegramInbox(handler, { now = Date.now, running = () => true } = {}) {
  while (running()) {
    // Older entries in a dialog block later ones across backoff and restarts.
    const row = db.prepare(`UPDATE processed_updates SET status='processing',attempts=attempts+1 WHERE rowid=(
      SELECT q.rowid FROM processed_updates q WHERE q.status='queued' AND q.available_at<=?
        AND NOT EXISTS(SELECT 1 FROM processed_updates p WHERE p.dialog=q.dialog AND p.body IS NOT NULL AND p.rowid<q.rowid)
      ORDER BY q.rowid LIMIT 1) RETURNING update_id,body,attempts`).get(now());
    if (!row) return;
    const ctx = { id: row.update_id, active: true };
    try {
      await attempt.run(ctx, () => handler(JSON.parse(row.body)));
      if (ctx.unknown || ctx.lastRejection) throw ctx.unknown || ctx.lastRejection;
      finish(ctx.id);
    } catch (error) {
      const effect = db.prepare('SELECT effect FROM processed_updates WHERE update_id=?').get(ctx.id).effect;
      const retry = !effect && !ctx.unknown && transient(error) && row.attempts < maxAttempts;
      let reason = 'handler_failed';
      if (ctx.unknown) reason = 'delivery_unknown';
      else if (error?.telegramStatus >= 400 && error.telegramStatus < 500 && error.telegramStatus !== 429) reason = 'platform_rejected';
      else if (effect) reason = 'failed_after_effect';
      else if (transient(error)) reason = retry ? 'temporary' : 'retry_limit';
      if (retry) db.prepare("UPDATE processed_updates SET status='queued',available_at=?,reason=? WHERE update_id=?")
        .run(now() + Math.max(2 ** row.attempts, error.retryAfter || 0) * 1000, reason, ctx.id);
      else finish(ctx.id, reason);
      log('warn', 'telegram_update_failed', { updateId: ctx.id, attempts: row.attempts, reason, terminal: !retry });
    } finally { ctx.active = false; }
  }
}
