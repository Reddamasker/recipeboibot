import { randomBytes } from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';
import { getSubscriptionAccess, monthsAfter } from './subscriptions.js';
import { surveyGoals, surveyGreetings, surveyComments, surveyGifts, surveyQuestion } from './survey-copy.js';

// Private rehearsal only. No campaign scheduler, recipient parameter or billing writes.
const owner = '6971956699';
const bot = 'recipeboi_test_bot';
const day = 86400000;
const key = () => randomBytes(9).toString('hex');
const enabled = () => config.testContour && config.botPlatform === 'telegram'
  && config.testBotUsername === bot && String(config.analyticsOwnerId) === owner;
const isPrivate = chat => chat?.type === 'private' && String(chat.id) === owner;
const replyTitle = 'Напиши отзыв о «Твоих рецептах» одним сообщением.';
const date = value => new Date(value).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' });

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
      s.goal ? at : null, s.finished ?? null, s.activated ?? null, s.skipped ?? null, s.id);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function createRun(group, at) {
  const user = db.prepare('SELECT id FROM users WHERE telegram_id=?').get(owner);
  if (!user) throw Error('Owner has not started the test bot');
  const s = { group, id: key(), nonce: key(), step: 'goal' };
  db.prepare('INSERT INTO owner_survey_preview(user_id,session,state,started) VALUES(?,?,?,?)')
    .run(user.id, s.id, JSON.stringify(s), at);
  return s;
}

export function ownerSurveyReport() {
  if (!enabled()) return null;
  return db.prepare(`SELECT min(started) since, count(*) runs, count(delivered) delivered,
    count(answered) answered, count(finished) finished, count(activated) activated,
    count(CASE WHEN skipped=1 THEN 1 END) skipped, sum(failures) failures, sum(rejected) rejected,
    round(avg(finished-delivered)/1000.0,1) seconds FROM owner_survey_preview`).get();
}

function panel(s, url) {
  const rows = [];
  const button = (text, action) => rows.push([{ text, callback_data: 'os1:' + s.nonce + ':' + action }]);
  const choices = options => options.forEach(([id, label]) => button(label, id));
  const collection = () => {
    if (url) rows.push([{ text: 'Открыть мои рецепты', web_app: { url } }]);
  };
  let text;
  switch (s.step) {
    case 'goal':
      text = surveyGreetings[s.group];
      choices(surveyGoals[s.group]);
      break;
    case 'result': {
      const q = surveyQuestion(s.group, s.goal);
      text = '<b>' + q.title + '</b>';
      choices(q.options);
      button('Назад', 'back');
      break;
    }
    case 'comment':
      text = surveyComments[s.tone] + '\n\nДля ответа нажми «Написать отзыв». Этот шаг можно пропустить.';
      button('Написать отзыв', 'write');
      button('Пропустить', 'skip');
      button('Назад', 'back');
      break;
    case 'review':
      text = '<b>Отправить этот отзыв команде?</b>\n\nВ тесте комментарий останется только в тестовом боте.';
      button('Отправить отзыв', 'submit');
      if (s.tone !== 'negative') button('Сообщить о проблеме', 'problem');
      button('Изменить отзыв', 'write');
      button('Пропустить', 'skip');
      break;
    case 'gift':
      text = surveyGifts[s.tone] + '\n\nКоманда «Твои рецепты»\n\nАктивировать можно до ' + date(s.finished + 14 * day)
        + '.\n<i>Тест. Подписка не изменится.</i>';
      button(s.tone === 'negative' ? 'Получить месяц бесплатно' : 'Получить 7 дней бесплатно', 'activate');
      collection();
      break;
    case 'activated':
      text = '<b>Подарок активирован в тестовом режиме!</b>\n\nСрок доступа в этом примере — до ' + date(s.expires)
        + '. Реальная подписка не изменилась.\n\nСпасибо, что помогаешь нам становиться лучше!';
      collection();
      break;
    case 'expired':
      text = 'Срок активации тестового подарка истёк.';
      break;
    default: throw Error('Unknown preview step');
  }
  if (s.step !== 'goal') button('Тест · пройти заново', 'restart');
  button(s.group === 'empty' ? 'Тест · с рецептами' : 'Тест · без рецептов', 'switch');
  return { text, parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } };
}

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
  if (current()) throw Error('Invitation already attempted. Use /survey in the private test chat.');
  const me = await tg('getMe');
  if (!me.is_bot || me.username !== bot) throw Error('Unexpected bot identity');
  const chat = await tg('getChat', { chat_id: owner });
  if (!isPrivate(chat)) throw Error('Owner chat mismatch');
  if (current()) throw Error('Invitation already attempted');
  const at = Date.now(), s = createRun('empty', at);
  try { return await show(s, tg, url, at); }
  catch (error) { failed(s); throw error; }
}

async function choose(s, action, tg, url, at) {
  if (action === 'switch' || action === 'restart') {
    const group = action === 'switch' ? (s.group === 'empty' ? 'saved' : 'empty') : s.group;
    const next = createRun(group, at);
    next.mid = s.mid;
    try { await show(next, tg, url, at); }
    catch (error) {
      db.prepare('DELETE FROM owner_survey_preview WHERE session=? AND delivered IS NULL').run(next.id);
      throw error;
    }
    if (!s.finished) db.prepare('DELETE FROM owner_survey_notes WHERE session=?').run(s.id);
    return;
  }
  if (action === 'write') {
    const prompt = await tg('sendMessage', { chat_id: owner, text: replyTitle + '\n\nДо 3000 символов. Пропустить — /cancel.',
      reply_markup: { force_reply: true, input_field_placeholder: 'Напиши здесь свой отзыв…' } });
    if (!isPrivate(prompt?.chat) || !Number.isSafeInteger(prompt.message_id)) throw Error('Invalid survey prompt');
    store({ ...s, prompt: prompt.message_id, writing: at }, at);
    return;
  }
  const next = { ...s, nonce: key(), prompt: null, writing: null };
  if (action === 'back') {
    next.step = s.step === 'result' ? 'goal' : 'result';
    if (next.step === 'goal') delete next.goal;
    delete next.answer;
    delete next.tone;
  } else if (s.step === 'goal') {
    next.goal = action;
    next.step = 'result';
  } else if (s.step === 'result') {
    const choice = surveyQuestion(s.group, s.goal).options.find(([id]) => id === action);
    next.answer = action;
    next.tone = choice[2] || 'negative';
    next.step = 'comment';
  } else if (s.step === 'comment' || s.step === 'review') {
    if (action === 'problem') next.tone = 'negative';
    next.finished = at;
    next.skipped = Number(action === 'skip');
    next.step = 'gift';
  } else if (s.step === 'gift') {
    if (at >= s.finished + 14 * day) next.step = 'expired';
    else {
      const user = db.prepare('SELECT id FROM users WHERE telegram_id=?').get(owner);
      const access = getSubscriptionAccess(user.id, new Date(at));
      const start = access.active ? Date.parse(access.expiresAt) : at;
      next.expires = s.tone === 'negative' ? monthsAfter(start, 1) : new Date(start + 7 * day).toISOString();
      next.activated = at;
      next.step = 'activated';
    }
  }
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
      const selected = msg.message_id === s.mid && panel(s, url).reply_markup.inline_keyboard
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
      await show(createRun('empty', at), tg, url, at);
      return true;
    }
    const reply = msg.reply_to_message;
    const toPrompt = s.prompt && reply?.message_id === s.prompt;
    if (reply?.from?.username === bot && reply.text?.startsWith(replyTitle) && !toPrompt) {
      await tg('sendMessage', { chat_id: owner, text: 'Этот вопрос уже закрыт. Пройти опрос заново — /survey.' });
      return true;
    }
    if (!s.prompt || (reply && !toPrompt)) return false;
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
