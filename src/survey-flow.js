// A start command belongs to the bot even when sent as a reply to a survey prompt.
export function surveyReplyTo(message) {
  return /^\/start(?:@[A-Za-z0-9_]+)?$/i.test(message.text?.trim()) ? null : message.reply_to_message;
}

import { randomBytes } from 'node:crypto';
import { getSubscriptionAccess, monthsAfter } from './subscriptions.js';
import { surveyGoals, surveySources, surveyInvitation, surveySecondInvitation, surveyComments, surveyGifts, surveyResults } from './survey-copy.js';


const day = 86400000;
export const key = () => randomBytes(9).toString('hex');
export const replyTitle = 'Напиши отзыв о «Твоих рецептах» одним сообщением.';
const date = value => new Date(value).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' });

export function surveyPanel(s, url, preview = false) {
  const rows = [];
  const button = (text, action) => rows.push([{ text, callback_data: (preview ? 'os1:' : 'sp1:') + s.nonce + ':' + action }]);
  const choices = options => options.forEach(([id, label]) => button(label, id));
  const collection = () => {
    if (url) rows.push([{ text: 'Открыть мои рецепты', web_app: { url } }]);
  };
  let text;
  switch (s.step) {
    case 'consent':
      text = s.automatic || s.wave === 2 ? surveySecondInvitation : surveyInvitation;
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
      text = '<b>Отправить этот отзыв команде?</b>' + (preview ? '\n\nВ тесте комментарий останется только в тестовом боте.' : '');
      button('Отправить отзыв', 'submit');
      if (s.tone !== 'negative') button('Сообщить о проблеме', 'problem');
      button('Изменить отзыв', 'write');
      button('Пропустить', 'skip');
      break;
    case 'gift':
      text = surveyGifts[s.tone] + '\n\nКоманда «Твои рецепты»\n\nАктивировать можно до ' + date(s.finished + 14 * day)
        + '.' + (preview ? '\n<i>Тест. Подписка не изменится.</i>' : '');
      button(s.tone === 'negative' ? '🎁 Получить месяц бесплатно' : '🎁 Получить 7 дней бесплатно', 'activate');
      collection();
      break;
    case 'activated':
      text = preview ? '<b>✅ Подарок активирован в тестовом режиме!</b>\n\nСрок доступа в этом примере — до ' + date(s.expires)
        + '. Реальная подписка не изменилась.\n\nСпасибо, что помогаешь нам становиться лучше!'
        : '<b>✅ Подарок активирован!</b>\n\nПолный доступ до ' + date(s.expires) + '. Спасибо, что помогаешь нам становиться лучше!';
      collection();
      break;
    case 'expired':
      text = preview ? 'Срок активации тестового подарка истёк.' : 'Срок активации подарка истёк.';
      break;
    default: throw Error('Unknown survey step');
  }
  if (preview && ['gift', 'activated', 'expired'].includes(s.step)) button('Тест · пройти заново', 'restart');
  return { text, parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } };
}


export function surveyNext(s, action, at, userId) {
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
      const access = getSubscriptionAccess(userId, new Date(at));
      const start = access.active ? Date.parse(access.expiresAt) : at;
      next.expires = s.tone === 'negative' ? monthsAfter(start, 1) : new Date(start + 7 * day).toISOString();
      next.activated = at;
      next.step = 'activated';
    }
  }
  return next;
}
