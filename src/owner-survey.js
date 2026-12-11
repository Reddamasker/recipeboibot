import { randomBytes } from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';
import { getSubscriptionAccess, monthsAfter } from './subscriptions.js';
import { surveyGoals, surveySources, surveyInvitation, surveyComments, surveyGifts, surveyResults } from './survey-copy.js';

// Private rehearsal only. No campaign scheduler, recipient parameter or billing writes.
const owner = '6971956699';
const bot = 'recipeboi_test_bot';
const version = 2;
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

function panel(s, url) {
  const rows = [];
  const button = (text, action) => rows.push([{ text, callback_data: 'os1:' + s.nonce + ':' + action }]);
  const choices = options => options.forEach(([id, label]) => button(label, id));
  const collection = () => {
    if (url) rows.push([{ text: 'Открыть мои рецепты', web_app: { url } }]);
  };
  let text;
  switch (s.step) {
    case 'consent':
      text = surveyInvitation;
      button('✅ Да, участвую', 'yes');
      button('Нет, спасибо', 'no');
      break;
    case 'declined':
      text = 'Хорошо, спасибо за ответ! Опрос закрыт.';
      break;
    case 'goal':
      text = '<b>1 из 2 · Что хотелось сделать в «Твоих рецептах»?</b>\n\nВыбери главную цель.';
      choices(surveyGoals);
      break;
    case 'source':
      text = '<b>Откуда хотелось сохранить рецепт?</b>\n\nДля книги, журнала, тетради или распечатки выбери «С бумажной страницы».';
      choices(surveySources);
      button('← Назад', 'back');
      break;
    case 'result':
      text = '<b>2 из 2 · Как всё прошло?</b>';
      choices(surveyResults);
      button('← Назад', 'back');
      break;
    case 'comment':
      text = surveyComments[s.tone] + '\n\nДля ответа нажми «Написать отзыв». Этот шаг можно пропустить.';
      button('✍️ Написать отзыв', 'write');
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
      button(s.tone === 'negative' ? '🎁 Получить месяц бесплатно' : '🎁 Получить 7 дней бесплатно', 'activate');
      collection();
      break;
    case 'activated':
      text = '<b>✅ Подарок активирован в тестовом режиме!</b>\n\nСрок доступа в этом примере — до ' + date(s.expires)
        + '. Реальная подписка не изменилась.\n\nСпасибо, что помогаешь нам становиться лучше!';
      collection();
      break;
    case 'expired':
      text = 'Срок активации тестового подарка истёк.';
      break;
    default: throw Error('Unknown preview step');
  }
  if (['gift', 'activated', 'expired'].includes(s.step)) button('Тест · пройти заново', 'restart');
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
  const next = { ...s, nonce: key(), prompt: null, writing: null };
  if (s.step === 'consent') {
    if (action === 'yes') {
      next.accepted = at;
      next.step = 'goal';
    } else {
      next.declined = at;
      next.step = 'declined';
    }
  } else if (action === 'back') {
    next.step = s.step === 'comment' ? 'result' : s.step === 'result' && s.goal === 'save' ? 'source' : 'goal';
    if (next.step === 'goal') delete next.goal;
    if (next.step !== 'result') delete next.source;
    delete next.answer;
    delete next.tone;
  } else if (s.step === 'goal') {
    next.goal = action;
    next.step = action === 'save' ? 'source' : 'result';
  } else if (s.step === 'source') {
    next.source = action;
    next.step = 'result';
  } else if (s.step === 'result') {
    const choice = surveyResults.find(([id]) => id === action);
    next.answer = action;
    next.tone = choice[2];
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
    const reply = msg.reply_to_message;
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
