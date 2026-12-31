import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { platformLegalDocument } from '../src/platform-legal.js';
import { familyAdsVersion, familyCounter } from '../src/family-web/direct.mjs';

test('Telegram legal documents remain byte identical for every billing mode', () => {
  for (const file of ['offer.html', 'privacy.html', 'terms.html']) {
    const content = fs.readFileSync('public/' + file, 'utf8');
    for (const robokassaConfigured of [true, false]) assert.equal(platformLegalDocument(content, { botPlatform: 'telegram', robokassaConfigured }), content);
  }
});

test('MAX legal documents reflect configured bot and billing availability', () => {
  const raw = '<header>Telegram</header><p>нажать Start</p><a href="https://t.me/Recipeboibot">@Recipeboibot</a>';
  const ready = platformLegalDocument(raw, { botPlatform: 'max', maxBotUsername: 'max_test_bot', robokassaConfigured: true });
  assert.match(ready, /https:\/\/max\.ru\/max_test_bot/);
  assert.match(ready, /@max_test_bot/);
  assert.match(ready, /нажать «Начать»/);
  assert.doesNotMatch(ready, /Telegram|пока не подключена/);
  const disabled = platformLegalDocument(raw, { botPlatform: 'max', maxBotUsername: 'max_test_bot', robokassaConfigured: false });
  assert.match(disabled, /Оплата в MAX пока не подключена/);
});

test('the public offer, privacy policy and terms do not disclose a mobile number', () => {
  for (const file of ['offer.html', 'privacy.html', 'terms.html']) {
    const raw = fs.readFileSync('public/' + file, 'utf8');
    assert.doesNotMatch(raw, /\btel:|(?:\+7|\b8)[\s()-]*9(?:[\s()-]*\d){9}\b/i);
    if (file === 'privacy.html') assert.match(raw, /Оператор сервиса[^<]*<a href="mailto:support@dishfinder\.ru"/);
    if (file === 'offer.html') assert.match(raw, /id="details"[\s\S]*href="mailto:support@dishfinder\.ru"/);
  }
});

test('shared terms and policy keep both messenger destinations and navigable public sections', () => {
  for (const file of ['offer.html', 'privacy.html']) {
    const raw = fs.readFileSync('public/' + file, 'utf8');
    assert.match(raw, file === 'privacy.html' ? /Редакция от 31 декабря 2026 года/ : /Редакция от 27 декабря 2026 года/);
    assert.doesNotMatch(raw, /Проект редакции|<script\b/i);
    assert.match(raw, /href="https:\/\/t\.me\/Recipeboibot">Telegram<\/a>/);
    assert.match(raw, /href="https:\/\/max\.ru\/id500912857935_bot">MAX<\/a>/);
    const contacts = [...raw.matchAll(/href="mailto:([^"]+)">([^<]+)<\/a>/g)];
    assert.equal(contacts.length, file === 'offer.html' ? 3 : 4);
    for (const [, to, text] of contacts) assert.deepEqual([to, text], ['support@dishfinder.ru', 'support@dishfinder.ru']);
    const ids = [...raw.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(ids).size, ids.length);
    for (const [, id] of raw.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.includes(id), id);
    const configured = { botPlatform: 'max', maxBotUsername: 'id500912857935_bot', robokassaConfigured: true };
    assert.equal(platformLegalDocument(raw, configured), raw);
    const disabled = platformLegalDocument(raw, { ...configured, robokassaConfigured: false });
    if (file === 'offer.html') assert.match(disabled, /Оплата личной подписки в боте MAX пока не подключена/);
    else assert.equal(disabled, raw);
  }
});

test('privacy distinguishes the first-party visit log, campaign goals, optional recording and confirmed payment', () => {
  const page = fs.readFileSync('public/privacy.html', 'utf8');
  const section = page.split('id="family-analytics"')[1].split('</section>')[0];
  assert.match(section, /В этих итогах нет номеров визитов и рекламных кликов/);
  assert.match(section, /href="#family-steps">журнал действий на сайте<\/a> работают и без Метрики/);
  assert.match(section, /Без отдельного разрешения Вебвизор и карты не включаются/);
  assert.match(section, /по рекламной ссылке[\s\S]*автоматически запускается счётчик[\s\S]*ООО «ЯНДЕКС»[\s\S]*не регистрируются как согласие/);
  assert.match(section, /id="family-order-click"[\s\S]*После подтверждения платежа сервер[\s\S]*Возврат на сайт сам по себе не подтверждает оплату/);
  assert.match(section, /Отключить рекламный учёт[\s\S]*до открытия анкеты[\s\S]*ClientID[\s\S]*через сутки[\s\S]*через 21 день/);
  assert.match(section, /family-direct-20261231-v1[\s\S]*family-funnel-20261221-v1[\s\S]*Отключить рекламный учёт/);
  assert.doesNotMatch(section, /законный интерес оператора/);
  assert.match(section, /прежней версии страницы[\s\S]*30 минут после согласия/);
  assert.match(section, /Как отозвать согласие[\s\S]*Отключить рекламный учёт[\s\S]*mailto:/);
  assert.match(page, /href="\/my-recipes\/"[\s\S]*автоматически загружаться Яндекс Метрика с Вебвизором[\s\S]*Metricool/);
  assert.doesNotMatch(page, /<(?:script|iframe|img)\b|mc\.yandex\./i);
});

test('one-off family contract is separate from auto-renewal and optional campaign consent', () => {
  const offer = fs.readFileSync('public/offer.html', 'utf8');
  const privacy = fs.readFileSync('public/privacy.html', 'utf8');
  assert.match(offer, /id="family-menu"[\s\S]*200 ₽ за 30 дней для одной семьи[\s\S]*Платёж разовый, без автопродления/);
  assert.match(offer, /3\.9\.2\.[^<]+импорт рецептов из соцсетей[^<]+личная книга рецептов с поиском[^<]+без дополнительной подписки/);
  assert.doesNotMatch(offer,/Личный доступ и «Семейное меню» приобретаются отдельно/);
  assert.match(offer, /https:\/\/dishfinder\.ru\/family-menu\/terms/);
  assert.match(offer, /id="auto-renew">Автопродление личного доступа/);
  assert.match(offer, /id="refund"[\s\S]*отказаться от услуги в любое время/);
  assert.match(privacy, /id="family-analytics"[\s\S]*отдельно разрешить[\s\S]*или отказаться/);
  assert.ok(privacy.includes(familyAdsVersion));
  assert.ok(privacy.includes(String(familyCounter)));
  assert.match(privacy, /yclid[\s\S]*Только после нажатия «Разрешить»[\s\S]*Вебвизор, карты кликов[\s\S]*на странице возврата Вебвизор отключён/);
  assert.match(privacy, /до 30 суток с момента согласия или до его отзыва/);
  assert.match(privacy, /Отключить рекламный учёт[\s\S]*mailto:support@dishfinder\.ru/);
  assert.match(privacy, /\/delete_data CONFIRM/);
});
