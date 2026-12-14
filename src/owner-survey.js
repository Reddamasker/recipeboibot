import { config } from './config.js';
import { db } from './db.js';
import { surveyReplyTo, key, replyTitle, surveyPanel, surveyNext } from './survey-flow.js';

// Private rehearsal only. No campaign scheduler, recipient parameter or billing writes.
const owner = '6971956699';
const bot = 'recipeboi_test_bot';
const version = 2;
const enabled = () => config.testContour && config.botPlatform === 'telegram'
  && config.testBotUsername === bot && String(config.analyticsOwnerId) === owner;
const isPrivate = chat => chat?.type === 'private' && String(chat.id) === owner;
if (enabled()) db.exec(`
  CREATE TABLE IF NOT EXISTS owner_survey_preview (
    seq INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session TEXT NOT NULL UNIQUE, state TEXT NOT NULL, started INTEGER NOT NULL,
    delivered INTEGER, answered INTEGER, finished INTEGER, activated INTEGER,
    skipped INTEGER, failures INTEGER NOT NULL DEFAULT 0, rejected INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS owner_survey_notes (
    session TEXT PRIMARY KEY REFERENCES owner_survey_preview(session) ON DELETE CASCADE,
    body TEXT NOT NULL
  );
`);

function current() {
  const row = db.prepare('SELECT state FROM owner_survey_preview ORDER BY seq DESC LIMIT 1').get();
  return row && JSON.parse(row.state);
}

function store(s, at, note) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (note !== undefined) {
      if (note === null) db.prepare('DELETE FROM owner_survey_notes WHERE session=?').run(s.id);
      else db.prepare('INSERT OR REPLACE INTO owner_survey_notes(session,body) VALUES(?,?)').run(s.id, note);
    }
    db.prepare(`UPDATE owner_survey_preview SET state=?, delivered=COALESCE(delivered,?),
      answered=COALESCE(answered,?),finished=COALESCE(finished,?),activated=COALESCE(activated,?),
      skipped=COALESCE(skipped,?) WHERE session=?`).run(JSON.stringify(s), s.mid ? at : null,
      s.goal && (s.goal !== 'save' || s.source) ? at : null,
      s.finished ?? null, s.activated ?? null, s.skipped ?? null, s.id);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function createRun(at) {
  const user = db.prepare('SELECT id FROM users WHERE telegram_id=?').get(owner);
  if (!user) throw Error('Owner has not started the test bot');
  const s = { version, id: key(), nonce: key(), step: 'consent' };
  db.prepare('INSERT INTO owner_survey_preview(user_id,session,state,started) VALUES(?,?,?,?)')
    .run(user.id, s.id, JSON.stringify(s), at);
  return s;
}

export function ownerSurveyReport() {
  if (!enabled()) return null;
  return db.prepare(`SELECT min(started) since, count(*) runs, count(delivered) delivered,
    count(json_extract(state,'$.accepted')) accepted, count(json_extract(state,'$.declined')) declined,
    count(answered) answered, count(finished) finished, count(activated) activated,
    count(CASE WHEN skipped=1 THEN 1 END) skipped, sum(failures) failures, sum(rejected) rejected,
    round(avg(finished-json_extract(state,'$.accepted'))/1000.0,1) seconds FROM owner_survey_preview
    WHERE json_extract(state,'$.version')=?`).get(version);
}

const panel = (s, url) => surveyPanel(s, url, true);

async function show(s, tg, url, at, note) {
  const body = { chat_id: owner, ...panel(s, url) };
  const result = s.mid
    ? await tg('editMessageText', { ...body, message_id: s.mid })
    : await tg('sendMessage', body);
  if (!isPrivate(result?.chat) || !Number.isSafeInteger(result.message_id)) throw Error('Unexpected survey delivery');
  s.mid = result.message_id;
  store(s, at, note);
  return s.mid;
}

function failed(s) {
  db.prepare('UPDATE owner_survey_preview SET failures=failures+1 WHERE session=?').run(s.id);
}

export async function inviteOwnerSurvey(tg, url) {
  if (!enabled()) throw Error('Survey preview requires the owner test contour');
  const previous = current();
  if (previous?.version === version) throw Error('Invitation already attempted. Use /survey in the private test chat.');
  if (previous && !Number.isSafeInteger(previous.mid)) throw Error('No message to update');
  const me = await tg('getMe');
  if (!me.is_bot || me.username !== bot) throw Error('Unexpected bot identity');
  const chat = await tg('getChat', { chat_id: owner });
  if (!isPrivate(chat)) throw Error('Owner chat mismatch');
  if (current()?.nonce !== previous?.nonce) throw Error('Preview changed during verification');
  return startRun(previous, tg, url, Date.now());
}

async function startRun(previous, tg, url, at) {
  const next = createRun(at);
  if (previous?.mid) next.mid = previous.mid;
  try {
    const result = await show(next, tg, url, at);
    if (previous && !previous.finished) db.prepare('DELETE FROM owner_survey_notes WHERE session=?').run(previous.id);
    return result;
  } catch (error) {
    if (next.mid) db.prepare('DELETE FROM owner_survey_preview WHERE session=? AND delivered IS NULL').run(next.id);
    else failed(next);
    throw error;
  }
}

async function choose(s, action, tg, url, at) {
  if (action === 'restart') {
    await startRun(s, tg, url, at);
    return;
  }
  if (action === 'write') {
    const prompt = await tg('sendMessage', { chat_id: owner, text: replyTitle + '\n\nДо 3000 символов. Пропустить — /cancel.',
      reply_markup: { force_reply: true, input_field_placeholder: 'Напиши здесь свой отзыв…' } });
    if (!isPrivate(prompt?.chat) || !Number.isSafeInteger(prompt.message_id)) throw Error('Invalid survey prompt');
    store({ ...s, prompt: prompt.message_id, writing: at }, at);
    return;
  }
  const user = db.prepare('SELECT id FROM users WHERE telegram_id=?').get(owner);
  const next = surveyNext(s, action, at, user.id);
  await show(next, tg, url, at, action === 'skip' ? null : undefined);
}

export async function handleOwnerSurvey(update, tg, url, at = Date.now()) {
  if (!enabled()) return false;
  const cb = update.callback_query, msg = cb ? cb.message : update.message;
  if (!isPrivate(msg?.chat) || String((cb || msg).from?.id) !== owner) return false;
  if (cb && !String(cb.data || '').startsWith('os1:')) return false;
  const s = current();
  if (!s) return false;
  try {
    if (cb) {
      const selected = s.version === version && msg.message_id === s.mid && panel(s, url).reply_markup.inline_keyboard
        .flat().find(b => b.callback_data === cb.data);
      await tg('answerCallbackQuery', { callback_query_id: cb.id,
        ...(!selected ? { text: 'Этот шаг уже пройден. Открой последнее сообщение опроса.' } : {}) }).catch(() => {});
      if (!selected) {
        db.prepare('UPDATE owner_survey_preview SET rejected=rejected+1 WHERE session=?').run(s.id);
        return true;
      }
      await choose(s, cb.data.split(':')[2], tg, url, at);
      return true;
    }
    const input = msg.text?.trim();
    if (input === '/survey') {
      await startRun(null, tg, url, at);
      return true;
    }
    const reply = surveyReplyTo(msg);
    const toPrompt = s.version === version && s.accepted && s.prompt && reply?.message_id === s.prompt;
    if (reply?.from?.username === bot && reply.text?.startsWith(replyTitle) && !toPrompt) {
      await tg('sendMessage', { chat_id: owner, text: 'Этот вопрос уже закрыт. Пройти опрос заново — /survey.' });
      return true;
    }
    if (s.version !== version || !s.accepted || !s.prompt || (reply && !toPrompt)) return false;
    if (!toPrompt && at - s.writing > 600000) return false;
    if (input === '/cancel') {
      await choose(s, 'skip', tg, url, at);
      return true;
    }
    if (input?.startsWith('/') && !toPrompt) {
      store({ ...s, prompt: null, writing: null }, at);
      return false;
    }
    if (!toPrompt && (!input || msg.forward_origin)) return false;
    if (!input || input.length > 3000) {
      await tg('sendMessage', { chat_id: owner, text: 'Пришли отзыв текстом до 3000 символов или нажми /cancel.' });
      return true;
    }
    await show({ ...s, step: 'review', mid: null, prompt: null, writing: null, nonce: key() }, tg, url, at, input);
    return true;
  } catch {
    failed(s);
    await tg('sendMessage', { chat_id: owner, text: 'Не удалось обновить опрос. Попробуй ещё раз или начни заново командой /survey.' }).catch(() => {});
    return true;
  }
}
