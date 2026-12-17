import { config } from './config.js';
import { db } from './db.js';
import { analyticsUserCondition } from './analytics-exclusions.js';
import { surveyPanel } from './survey-flow.js';

const max = config.botPlatform === 'max';
export const surveysEnabled = !config.testContour && ['telegram', 'max'].includes(config.botPlatform);
export const surveyRetired = () => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='interview_rollout' AND type='table'").get()
  && db.prepare('SELECT 1 FROM interview_rollout WHERE platform=?').get(config.botPlatform));
export const availableRecipient = `${analyticsUserCondition} AND u.is_allowed=1
 AND ${max ? "EXISTS (SELECT 1 FROM max_chat_bindings b WHERE u.telegram_id='max:'||b.user_id)"
   : "u.telegram_id GLOB '[1-9]*' AND u.telegram_id NOT GLOB '*[^0-9]*'"}
 AND NOT EXISTS (SELECT 1 FROM trial_reminder_deliveries t WHERE t.user_id=u.id AND t.opted_out_at IS NOT NULL)
 AND NOT EXISTS (SELECT 1 FROM trial_digest_members t WHERE t.user_id=u.id AND t.opted_out_at IS NOT NULL)
 AND NOT EXISTS (SELECT 1 FROM trial_reminder_members m WHERE m.user_id=u.id AND m.stop_reason IN ('recipient_unavailable','opt_out'))
 AND NOT EXISTS (SELECT 1 FROM trial_digest_parts m WHERE m.user_id=u.id AND m.error_code='recipient_unavailable')
`;

export function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function deliveryId(result, target) {
  if (result?.chat?.type !== 'private' || String(result.chat.id) !== target ||
      !(max ? typeof result.message_id === 'string' && result.message_id.length > 0 : Number.isSafeInteger(result.message_id) && result.message_id > 0))
    throw Error('Unconfirmed private message');
  return result.message_id;
}

export async function verifySurveyBot(identify) {
  const me = await identify();
  if (!me?.is_bot || me.username !== (max ? 'id500912857935_bot' : 'Recipeboibot')) throw Error('Survey bot mismatch');
}

// Both queues share the same confirmation, failure and callback rules.
function surveyStore(automatic) {
  const table = automatic ? 'survey_after_start' : 'survey_pilot';
  const notes = automatic ? 'survey_after_start_notes' : 'survey_pilot_notes';
  return {
    table, notes,
    async send(slot, target, tg, now) {
      if (surveyRetired()) throw Error('Survey retired');
      const state = JSON.parse(slot.state);
      try {
        state.mid = deliveryId(await tg('sendMessage', { chat_id:target, ...surveyPanel(state) }), target);
        db.prepare(`UPDATE ${table} SET status='sent',sent=?,state=? WHERE user_id=? AND status='sending'`)
          .run(now(), JSON.stringify(state),slot.user_id);
        return { sent:true };
      } catch (error) {
        const code = error.telegramStatus || error.status;
        const status = code >= 400 && code < 500 ? 'failed' : 'unknown';
        db.prepare(`UPDATE ${table} SET status=?,delivery_code=? WHERE user_id=? AND status='sending'`)
          .run(status,Number.isInteger(code) ? code : null,slot.user_id);
        return { sent:false, code, retryAfter:error.retryAfter };
      }
    },
    current(id) {
      return db.prepare(`SELECT state FROM ${table} WHERE user_id=? AND status='sent'`).get(id)?.state;
    },
    save(id, state) {
      db.prepare(`UPDATE ${table} SET state=? WHERE user_id=?`).run(JSON.stringify(state),id);
    }
  };
}

export const manualSurveys = surveyStore(false);
export const automaticSurveys = surveyStore(true);
