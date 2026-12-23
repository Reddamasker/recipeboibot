import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from './config.js';
import { fulfillmentCustomer, fulfillmentKey, markFulfillmentComplaint, markFulfillmentSiteComplaint } from './family-fulfillment.js';
import { initSupportDesk, purchaseFacts, registerSupportRequest, siteSupportStatus, supportIncoming,
  supportOwnerReady, supportTick } from './support-desk.js';
import { db, getPendingIntent, clearPendingIntent, setPendingIntent } from './db.js';
import { log } from './log.js';

db.exec(`CREATE TABLE IF NOT EXISTS feedback_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  telegram_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  username TEXT,
  message TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_id, request_key)
);
CREATE INDEX IF NOT EXISTS feedback_delivery ON feedback_messages(delivered_at, next_attempt_at);`);

initSupportDesk(db);
export const feedbackRouteReady = () => supportOwnerReady(db, config);
export const isSupportReplyEnabled = feedbackRouteReady;
export const getSiteSupportCase = orderRef => siteSupportStatus(db,orderRef);
export function getChatSupportCase(userId, senderId, caseId) {
  if (typeof caseId !== 'string' || !userId || !senderId) return null;
  const row = db.prepare(`SELECT c.id,c.number,c.state FROM support_cases c JOIN users u ON u.id=c.user_id
    WHERE c.id=? AND c.user_id=? AND c.platform=? AND c.recipient=? AND u.telegram_id=c.recipient`)
    .get(caseId,userId,config.botPlatform,String(senderId));
  if (!row) return null;
  const reply = db.prepare(`SELECT text FROM support_replies WHERE case_id=? AND state='sent' AND channel=?
    ORDER BY sent_at DESC LIMIT 1`).get(caseId,config.botPlatform);
  return { caseId:row.id, number:row.number, status:row.state, ...(reply && { reply:reply.text }) };
}
const draftsEnabled = () => process.env.SUPPORT_DRAFTS_DISABLED !== 'true';

export function supportPurchase({ user_id, platform, purchase_json }, orderRef) {
  try {
    if (platform !== 'site') return purchaseFacts(fulfillmentCustomer(db,user_id));
    const key = orderRef ? fulfillmentKey(orderRef) : JSON.parse(purchase_json || 'null')?.key;
    if (!key) return null;
    const row = db.prepare(`SELECT key,platform,source,paid_at AS paidAt,claimed_at AS claimedAt,
      requested_at AS requestedAt,visible_at AS visibleAt,expires_at AS expiresAt,error_at AS errorAt
      FROM family_delivery_orders WHERE key=?`).get(key);
    return purchaseFacts(row) || { key, source:'site', state:'unavailable' };
  } catch { return null; } // A missing report must never block a request.
}

// Capture the service context at startup. A rejected owner notification must
// not poison the MAX/Telegram delivery context of the customer's receipt.
const outsideCustomerUpdate = AsyncLocalStorage.snapshot();
const inFlight = new Map();
export async function deliverFeedback(row, send) {
  if (row.delivered_at || row.next_attempt_at > Date.now()) return Boolean(row.delivered_at);
  if (inFlight.has(row.id)) return inFlight.get(row.id);
  const table = row.source === 'site' ? 'support_incoming' : 'feedback_messages';
  const delivery = (async () => {
    try {
      await send(row);
      db.prepare('UPDATE ' + table + ' SET delivered_at=? WHERE id=?').run(new Date().toISOString(), row.id);
      return true;
    } catch (error) {
      const delay = Math.min(3600000, 60000 * 2 ** Math.min(row.attempts, 6));
      db.prepare('UPDATE ' + table + ' SET attempts=attempts+1, next_attempt_at=? WHERE id=?').run(Date.now() + delay, row.id);
      log('warn', 'feedback_delivery_failed', { feedbackId: row.id });
      return false;
    }
  })();
  inFlight.set(row.id, delivery);
  try { return await delivery; } finally { inFlight.delete(row.id); }
}

export async function submitFeedback(userId, sender, input, send) {
  // A site case is possible only from the verified order handler, never from app form fields.
  const platform = userId === null && input.source === 'site' ? 'site' : config.botPlatform;
  const purchase = supportPurchase({ user_id:userId, platform },platform === 'site' ? input.orderRef : undefined);
  const { row, repeated, complaintKey, complaintAt, skipComplaint } = registerSupportRequest(db,
    { userId, sender, input, platform, purchase, drafts:draftsEnabled() });
  if (!repeated && row.category !== 'other') {
    if (platform === 'site') markFulfillmentSiteComplaint(db,input.orderRef);
    else if (!skipComplaint) markFulfillmentComplaint(db,userId,complaintAt,complaintKey);
  }
  const receipt = { id:row.id, caseId:row.caseId, number:row.caseNumber, repeated };
  if (input.deferDelivery === true && (input.source === 'chat' || platform === 'site')) {
    // Registration committed before this attempt. On interruption the existing
    // scheduler finds the pending row, and inFlight coalesces concurrent retries.
    void outsideCustomerUpdate(deliverFeedback,row,send).catch(() => log('warn','feedback_queue_failed'));
    return { ...receipt, delivered:Boolean(row.delivered_at) };
  }
  return { ...receipt, delivered:await deliverFeedback(row,send) };
}

let timer;
export function restoreFeedbackConversation(userId) {
  const pending = getPendingIntent(userId);
  if (pending?.kind !== 'feedback') return;
  clearPendingIntent(userId);
  if (pending.resumeIntent) setPendingIntent(userId, pending.resumeIntent);
}

let draining = false;
export async function flushFeedback(send) {
  if (draining) return;
  draining = true;
  try {
    supportTick(db,{ ready:feedbackRouteReady(), drafts:draftsEnabled() });
    for (const row of db.prepare('SELECT * FROM feedback_messages WHERE delivered_at IS NULL AND next_attempt_at<=? ORDER BY created_at LIMIT 10').all(Date.now()))
      await deliverFeedback(supportIncoming(db,row.id) || row, send);
    for (const row of db.prepare(`SELECT id FROM support_incoming WHERE message_id IS NULL AND delivered_at IS NULL
      AND next_attempt_at<=? ORDER BY created_at LIMIT 10`).all(Date.now())) await deliverFeedback(supportIncoming(db,row.id),send);
  } finally { draining = false; }
}
export function startFeedbackScheduler(send) {
  if (timer) return;
  const flush = () => void flushFeedback(send).catch(() => log('warn', 'feedback_queue_failed'));
  timer = setInterval(flush, 60000); timer.unref(); flush();
}
export function stopFeedbackScheduler() { clearInterval(timer); timer = null; }
