import { createHash, randomUUID, timingSafeEqual, verify as verifySignature } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { db } from './db.js';
import { recordProduct } from './product-analytics.js';
import { config } from './config.js';
import { MAX_INVOICE_FLOOR, paymentContour, invoiceBelongsToContour } from './payment-routing.js';
import { LIVE_FAMILY_INVOICE_FLOOR, familyPaymentOrder, confirmSignedFamilyPayment, familyWebOrigin } from './family-checkout.js';
import { getPersonalAccess, getSubscriptionAccess, getTrialStatus, getFirstRecipeStatus, hasUsedTrialOrPromo, monthsAfter, getPendingFirstRecipe, unlockFirstRecipe } from './subscriptions.js';
import { promoQuote, reservedPromoOrder, reservePromo, consumePromo } from './promos.js';
import { publicSubscriptionPlans, subscriptionPeriodLabel, subscriptionPlan } from './plans.js';
import { log } from './log.js';
import { campaignPriceAssignment, campaignPromotion } from './campaign-prices.js';
import { PAYMENT_CONSENT_VERSION, PAYMENT_CONSENT_TEXT, paymentConsentDocuments, paymentConsentTerms } from './payment-consent.js';

const error = (message, status = 400) => Object.assign(new Error(message), { status });
const PAYMENT_ACTION = 'https://auth.robokassa.ru/Merchant/Index.aspx';
const RECURRING_ACTION = 'https://auth.robokassa.ru/Merchant/Recurring';
const ROBOKASSA_JWS_CERTIFICATE = readFileSync(new URL('./robokassa-jwtsign.cer', import.meta.url));

db.exec(`CREATE TABLE IF NOT EXISTS payment_experiment_assignments (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  experiment_key TEXT NOT NULL,
  variant TEXT NOT NULL,
  amount_kopeks INTEGER NOT NULL CHECK(amount_kopeks > 0),
  assigned_at TEXT NOT NULL,
  exposed_at TEXT,
  PRIMARY KEY(user_id,experiment_key)
);
CREATE TABLE IF NOT EXISTS payment_orders (
  inv_id INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  experiment_key TEXT NOT NULL,
  variant TEXT NOT NULL,
  amount_kopeks INTEGER NOT NULL CHECK(amount_kopeks > 0),
  currency TEXT NOT NULL DEFAULT 'RUB',
  kind TEXT NOT NULL CHECK(kind IN ('initial','recurring')),
  parent_inv_id INTEGER,
  auto_renew INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('pending','paid','failed','cancelled','refunded')),
  provider_op_key TEXT,
  provider_method TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS payment_orders_user_created ON payment_orders(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS payment_orders_status_created ON payment_orders(status,created_at);
CREATE TABLE IF NOT EXISTS payment_events (
  id TEXT PRIMARY KEY,
  inv_id INTEGER NOT NULL REFERENCES payment_orders(inv_id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  signature_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(inv_id,kind,signature_hash)
);
CREATE TABLE IF NOT EXISTS payment_recurring (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  parent_inv_id INTEGER NOT NULL REFERENCES payment_orders(inv_id),
  amount_kopeks INTEGER NOT NULL CHECK(amount_kopeks > 0),
  next_charge_at TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TEXT,
  cancelled_at TEXT,
  updated_at TEXT NOT NULL
);`);

if (!db.prepare('PRAGMA table_info(payment_orders)').all().some(column => column.name === 'promo_code')) db.exec('ALTER TABLE payment_orders ADD COLUMN promo_code TEXT');
if (!db.prepare('PRAGMA table_info(payment_orders)').all().some(column => column.name === 'period_months')) db.exec('ALTER TABLE payment_orders ADD COLUMN period_months INTEGER NOT NULL DEFAULT 1');
// NULL keeps historical orders explicitly unclassified; current settings cannot
// prove which mode was used for a payment created before this migration.
if (!db.prepare('PRAGMA table_info(payment_orders)').all().some(column => column.name === 'is_test')) db.exec('ALTER TABLE payment_orders ADD COLUMN is_test INTEGER CHECK(is_test IN (0,1))');
if (!db.prepare('PRAGMA table_info(payment_recurring)').all().some(column => column.name === 'period_months')) db.exec('ALTER TABLE payment_recurring ADD COLUMN period_months INTEGER NOT NULL DEFAULT 1');

// A period is identified by its parent and the last paid child preceding the
// first attempt. Old retries issued before that callback share the same anchor.
for (const [name, type] of [['renewal_anchor', 'INTEGER'], ['renewal_check_at', 'TEXT'], ['renewal_resolution', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(payment_orders)').all().some(column => column.name === name)) db.exec(`ALTER TABLE payment_orders ADD COLUMN ${name} ${type}`);
}
db.exec(`CREATE INDEX IF NOT EXISTS payment_orders_renewal ON payment_orders(parent_inv_id,renewal_anchor) WHERE kind='recurring';
  UPDATE payment_orders AS child SET renewal_anchor=COALESCE((
    SELECT prior.inv_id FROM payment_orders prior WHERE prior.parent_inv_id=child.parent_inv_id
      AND prior.kind='recurring' AND prior.inv_id<child.inv_id AND prior.paid_at<=child.created_at
    ORDER BY prior.paid_at DESC, prior.inv_id DESC LIMIT 1),child.parent_inv_id)
  WHERE child.kind='recurring' AND child.renewal_anchor IS NULL`);

// Each database shares one merchant, so MAX invoices use a disjoint namespace.
// Never reclassify or renumber existing orders: recurring parents keep their IDs.
function assertInvoiceNamespace(invId) {
  if (!invoiceBelongsToContour(invId, config)) throw error('Номер счёта не соответствует платёжному контуру', 400);
}
function reserveInvoiceNamespace() {
  db.exec('BEGIN IMMEDIATE');
  try {
    const invalid = config.botPlatform === 'max'
      ? db.prepare('SELECT inv_id FROM payment_orders WHERE inv_id < ? OR inv_id > ? LIMIT 1').get(MAX_INVOICE_FLOOR, Number.MAX_SAFE_INTEGER)
      : db.prepare('SELECT inv_id FROM payment_orders WHERE inv_id >= ? LIMIT 1').get(MAX_INVOICE_FLOOR);
    if (invalid) throw new Error('Существующий счёт принадлежит другому платёжному контуру');
    const sequence = Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='payment_orders'").get()?.seq || 0);
    if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence >= Number.MAX_SAFE_INTEGER || (config.botPlatform !== 'max' && sequence >= MAX_INVOICE_FLOOR - 1)) throw new Error('Платёжная нумерация исчерпана');
    if (config.botPlatform === 'max' && sequence < MAX_INVOICE_FLOOR - 1) {
      if (db.prepare("SELECT 1 FROM sqlite_sequence WHERE name='payment_orders'").get()) db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='payment_orders'").run(MAX_INVOICE_FLOOR - 1);
      else db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('payment_orders',?)").run(MAX_INVOICE_FLOOR - 1);
    }
    db.exec('COMMIT');
  } catch (cause) { db.exec('ROLLBACK'); throw cause; }
}
function assertNextInvoiceNamespace() {
  const next = Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='payment_orders'").get()?.seq || 0) + 1;
  assertInvoiceNamespace(next);
  if (config.botPlatform === 'telegram' && next >= LIVE_FAMILY_INVOICE_FLOOR) throw error('Платёжная нумерация исчерпана', 409);
}
reserveInvoiceNamespace();

const nowIso = (at = new Date()) => at.toISOString();
db.exec(`CREATE TABLE IF NOT EXISTS payment_consent_history (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, inv_id INTEGER,
  action TEXT NOT NULL CHECK(action IN ('granted','revoked')),
  version TEXT NOT NULL, consent_text TEXT NOT NULL, terms_text TEXT NOT NULL,
  documents_json TEXT NOT NULL, amount_kopeks INTEGER, period_months INTEGER,
  source TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS payment_consent_user_date ON payment_consent_history(user_id,created_at);`);
function recordConsent(userId, order, action, at) {
  db.prepare(`INSERT INTO payment_consent_history VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    randomUUID(), userId, order?.inv_id || null, action, PAYMENT_CONSENT_VERSION,
    PAYMENT_CONSENT_TEXT, order ? paymentConsentTerms(order.amount_kopeks, order.period_months) : 'Отказ от всех регулярных списаний',
    JSON.stringify(paymentConsentDocuments), order?.amount_kopeks || null, order?.period_months || null,
    action === 'granted' ? 'authenticated_checkout' : 'authenticated_subscription', nowIso(at));
}
const formatAmount = (kopeks) => `${Math.floor(kopeks / 100)}.${String(kopeks % 100).padStart(2, '0')}`;
const parseAmount = (value) => {
  const match = String(value || '').match(/^(\d+)(?:\.(\d{1,6}))?$/);
  if (!match || /[1-9]/.test((match[2] || '').slice(2))) return null;
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0').slice(0, 2));
};
const hash = (value, password = '') => createHash(config.robokassaHash).update(`${value}${password}`).digest('hex');
const secureEqual = (left, right) => {
  const a = Buffer.from(String(left || '').toLowerCase());
  const b = Buffer.from(String(right || '').toLowerCase());
  return a.length === b.length && timingSafeEqual(a, b);
};
const html = (value = '') => String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function hasFirstValue(userId) {
  if (db.prepare("SELECT 1 FROM recipes WHERE user_id=? AND status='ready' LIMIT 1").get(userId)) return 'saved';
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dinner_events'").get()
      && db.prepare("SELECT 1 FROM dinner_events WHERE user_id=? AND event='recipe_cooked' LIMIT 1").get(userId)) return 'cooked';
  return getPendingFirstRecipe(userId) ? 'selected' : getFirstRecipeStatus(userId).delivered ? 'received' : null;
}

function assignmentFor(userId, at = new Date()) {
  let assignment = db.prepare('SELECT * FROM payment_experiment_assignments WHERE user_id=? AND experiment_key=?').get(userId, config.paymentExperimentKey);
  if (assignment) return assignment;
  const digest = createHash('sha256').update(`${config.paymentExperimentKey}:${userId}`).digest();
  const amountRub = config.paymentPriceVariants[digest.readUInt32BE(0) % config.paymentPriceVariants.length];
  const variant = `price_${amountRub}`;
  db.prepare('INSERT INTO payment_experiment_assignments(user_id,experiment_key,variant,amount_kopeks,assigned_at) VALUES(?,?,?,?,?)')
    .run(userId, config.paymentExperimentKey, variant, amountRub * 100, nowIso(at));
  return db.prepare('SELECT * FROM payment_experiment_assignments WHERE user_id=? AND experiment_key=?').get(userId, config.paymentExperimentKey);
}

function renewalAmount(row) {
  const plan = subscriptionPlan(row.period_months || 1);
  return plan ? Math.min(row.amount_kopeks, Math.round(plan.priceRub * 100)) : row.amount_kopeks;
}

function recurringFor(userId) {
  const row = db.prepare('SELECT * FROM payment_recurring WHERE user_id=?').get(userId);
  return row ? { enabled: Boolean(row.enabled), priceRub: renewalAmount(row) / 100, periodMonths: row.period_months, nextChargeAt: row.next_charge_at, cancelledAt: row.cancelled_at } : { enabled: false, nextChargeAt: null, cancelledAt: null };
}

export function billingAvailable() {
  return config.robokassaConfigured;
}

export function canUseAutomaticImport(userId, at = new Date()) {
  return getSubscriptionAccess(userId, at).active || (!hasUsedTrialOrPromo(userId, at) && getFirstRecipeStatus(userId).available);
}

export function getBillingOffer(userId, at = new Date()) {
  const unlockedFirstRecipe=unlockFirstRecipe(userId,at);
  const firstValue = hasFirstValue(userId);
  const access = getSubscriptionAccess(userId, at);
  const trial = getTrialStatus(userId, at);
  const assignment = firstValue || hasUsedTrialOrPromo(userId, at) ? assignmentFor(userId, at) : null;
  const pending = db.prepare("SELECT id,inv_id,amount_kopeks,variant,auto_renew,created_at,promo_code,period_months FROM payment_orders WHERE user_id=? AND status='pending' AND kind='initial' ORDER BY created_at DESC LIMIT 1").get(userId);
  return {
    mode: config.robokassaConfigured ? 'provider' : 'unavailable',
    available: config.robokassaConfigured,
    active: access.active,
    accessSource: access.source,
    ...(access.familyExpiresAt ? {familyExpiresAt:access.familyExpiresAt} : {}),
    ...(access.ownerGrant ? {ownerGrant:true} : {}),
    firstRecipe: getFirstRecipeStatus(userId),
    pendingFirstRecipe:getPendingFirstRecipe(userId),
    unlockedFirstRecipe,
    trial: { ...trial, eligible: !trial.used && !access.active },
    expiresAt: access.expiresAt,
    hasFirstRecipe: Boolean(firstValue),
    firstValue,
    offerShown: Boolean(assignment?.exposed_at),
    recurringSupported: config.robokassaConfigured && config.robokassaRecurring,
    consentVersion: PAYMENT_CONSENT_VERSION,
    consentText: PAYMENT_CONSENT_TEXT,
    recurring: recurringFor(userId),
    offer: assignment ? { variant: `period_1_price_${subscriptionPlan(1).priceRub}`, priceRub: subscriptionPlan(1).priceRub, currency: 'RUB', period: 'month', periodMonths: 1 } : null,
    plans: assignment ? publicSubscriptionPlans().map(plan => ({ ...plan, consentTerms: paymentConsentTerms(plan.priceRub * 100, plan.months) })) : [],
    campaignPromotion: assignment ? campaignPromotion(userId) : null,
    pendingOrder: pending && pending.amount_kopeks <= subscriptionPlan(pending.period_months || 1).priceRub * 100 ? publicOrder(pending) : null
  };
}

export function recordBillingExposure(userId, at = new Date()) {
  if (!hasFirstValue(userId) || getSubscriptionAccess(userId,at).source==='family') return false;
  assignmentFor(userId, at);
  return db.prepare('UPDATE payment_experiment_assignments SET exposed_at=? WHERE user_id=? AND experiment_key=? AND exposed_at IS NULL')
    .run(nowIso(at), userId, config.paymentExperimentKey).changes > 0;
}

function publicOrder(row) {
  return {
    id: row.id,
    invId: row.inv_id,
    priceRub: row.amount_kopeks / 100,
    promoCode: row.promo_code || null,
    variant: row.variant,
    status: row.status || 'pending',
    autoRenew: Boolean(row.auto_renew),
    createdAt: row.created_at,
    paidAt: row.paid_at || null,
    periodMonths: Number(row.period_months || 1)
  };
}

export function createPaymentOrder(userId, { autoRenew = false, consentVersion, promoCode, periodMonths = 1 } = {}, at = new Date()) {
  if (getSubscriptionAccess(userId,at).source==='family') throw error('Семейный доступ уже активен. Дополнительная оплата не нужна.', 409);
  const plan = subscriptionPlan(periodMonths);
  if (!plan) throw error('Выберите срок подписки: 1 месяц, 3 месяца или 1 год');
  const promo = promoCode !== undefined ? promoQuote(userId, promoCode, plan.months) : null;
  if (promo?.discountPercent === 100) throw error('Активируйте бесплатный доступ без оплаты');
  if (promo && autoRenew) throw error('Оплата по промокоду не подключает автопродление');
  if (!config.robokassaConfigured) throw error('Оплата пока не настроена', 503);
  if (!promo && !hasFirstValue(userId) && !getTrialStatus(userId, at).used) throw error('Сначала начните бесплатный пробный период', 409);
  if (autoRenew && !config.robokassaRecurring) throw error('Автопродление пока не подключено у платёжного провайдера', 409);
  if (autoRenew && consentVersion !== PAYMENT_CONSENT_VERSION) throw error('Подтвердите актуальные условия регулярных списаний', 400);
  const assignment = assignmentFor(userId, at);
  const campaignAssignment = campaignPriceAssignment(userId, at);
  recordBillingExposure(userId, at);
  const recentAfter = new Date(at.getTime() - 30 * 60 * 1000).toISOString();
  const reserved = promo && reservedPromoOrder(userId, promo.code);
  const existing = reserved ? db.prepare("SELECT * FROM payment_orders WHERE id=? AND user_id=? AND status='pending'").get(reserved, userId)
    : !promo && db.prepare("SELECT * FROM payment_orders WHERE user_id=? AND kind='initial' AND status='pending' AND promo_code IS NULL AND auto_renew=? AND period_months=? AND amount_kopeks=? AND created_at>? ORDER BY created_at DESC LIMIT 1").get(userId, autoRenew ? 1 : 0, plan.months, Math.round(plan.priceRub * 100), recentAfter);
  if (existing) {
    assertInvoiceNamespace(existing.inv_id);
    if (promo && (existing.period_months !== plan.months || existing.amount_kopeks !== Math.round(promo.priceRub * 100))) {
      throw error('С этим промокодом уже создан заказ на другой срок. Завершите его оплату перед созданием нового заказа.', 409);
    }
    db.prepare('UPDATE payment_orders SET updated_at=? WHERE id=?').run(nowIso(at), existing.id);
    if (autoRenew) recordConsent(userId, existing, 'granted', at);
    return { ...publicOrder(existing), paymentUrl: `${config.appUrl}/payment/start/${existing.id}` };
  }
  if (reserved) throw error('Заказ с этим промокодом уже завершён', 409);
  const id = randomUUID();
  const timestamp = nowIso(at);
  db.exec('BEGIN IMMEDIATE');
  try {
    assertNextInvoiceNamespace();
    db.prepare(`INSERT INTO payment_orders(id,user_id,experiment_key,variant,amount_kopeks,kind,auto_renew,status,created_at,updated_at,promo_code,period_months,is_test)
      VALUES(?,?,?,?,?,'initial',?,'pending',?,?,?,?,?)`)
      .run(id, userId, campaignAssignment?.experiment_key || config.paymentExperimentKey, promo ? promo.discountPercent === 99 ? 'promo_99' : `promo_${promo.code}` : `period_${plan.months}_price_${plan.priceRub}`, Math.round((promo ? promo.priceRub : plan.priceRub) * 100), autoRenew ? 1 : 0, timestamp, timestamp, promo?.code || null, plan.months, config.robokassaTest || config.testContour ? 1 : 0);
    if (promo) reservePromo(userId, promo.code, id);
    if (autoRenew) recordConsent(userId, db.prepare('SELECT * FROM payment_orders WHERE id=?').get(id), 'granted', at);
    db.exec('COMMIT');
  } catch (cause) { db.exec('ROLLBACK'); throw cause; }
  const order = db.prepare('SELECT * FROM payment_orders WHERE id=?').get(id);
  return { ...publicOrder(order), paymentUrl: `${config.appUrl}/payment/start/${id}` };
}

export function getPaymentOrder(userId, id) {
  const row = db.prepare('SELECT * FROM payment_orders WHERE id=? AND user_id=?').get(id, userId);
  if (!row) throw error('Заказ не найден', 404);
  return publicOrder(row);
}

function receiptFor(order) {
  const period = subscriptionPeriodLabel(order.period_months || 1);
  const item = {
    name: order.kind === 'family' ? 'Семейное меню «Твои рецепты» на 30 дней' : `Доступ к сервису «Твои рецепты» на ${period}`,
    quantity: 1,
    sum: order.amount_kopeks / 100,
    payment_method: config.paymentMethod,
    payment_object: 'service',
    tax: config.paymentTax
  };
  return encodeURIComponent(JSON.stringify({ ...(config.paymentSno ? { sno: config.paymentSno } : {}), items: [item] }));
}

function returnUrls(order) {
  const id = encodeURIComponent(order.id);
  if (order.kind === 'family') {
    if(order.botOrder){
      const url=familyWebOrigin()+'/payment/family-return';
      return {successUrl:url,failUrl:url+'?failed=1'};
    }
    const successUrl = `${familyWebOrigin()}/family-menu/?return=${id}`;
    return { successUrl, failUrl: successUrl + '&failed=1' };
  }
  return { successUrl: `${config.appUrl}/payment/success?order=${id}`, failUrl: `${config.appUrl}/payment/fail?order=${id}` };
}

function signatureForOrder(order, { recurringChild = false } = {}) {
  const outSum = formatAmount(order.amount_kopeks);
  const receipt = receiptFor(order);
  const resultUrl = `${config.appUrl}/api/payments/robokassa/result`;
  const contour = paymentContour(config);
  if (recurringChild) return hash(`${config.robokassaMerchantLogin}:${outSum}:${order.inv_id}:${receipt}:${resultUrl}:${config.robokassaPassword1}:Shp_contour=${contour}`);
  const { successUrl, failUrl } = returnUrls(order);
  const base = `${config.robokassaMerchantLogin}:${outSum}:${order.inv_id}:${receipt}:${resultUrl}:${successUrl}:GET:${failUrl}:GET:`;
  return hash(`${base}${config.robokassaPassword1}:Shp_contour=${contour}`);
}

function paymentFields(order) {
  const period = subscriptionPeriodLabel(order.period_months || 1);
  const { successUrl, failUrl } = returnUrls(order);
  return [
    ['MerchantLogin', config.robokassaMerchantLogin],
    ['OutSum', formatAmount(order.amount_kopeks)],
    ['InvId', String(order.inv_id)],
    ['Description', order.kind === 'family' ? 'Семейное меню Твои рецепты на 30 дней' : `Доступ к сервису Твои рецепты на ${period}`],
    ['SignatureValue', signatureForOrder(order)],
    ['Culture', 'ru'],
    ['Encoding', 'utf-8'],
    ['Receipt', receiptFor(order)],
    ['ResultUrl2', `${config.appUrl}/api/payments/robokassa/result`],
    ['SuccessUrl2', successUrl],
    ['SuccessUrl2Method', 'GET'],
    ['FailUrl2', failUrl],
    ['FailUrl2Method', 'GET'],
    ['Shp_contour', paymentContour(config)],
    ...(config.robokassaTest ? [['IsTest', '1']] : []),
    ...(order.auto_renew ? [['Recurring', 'true'], ['PaymentMethods', 'BankCard']] : [])
  ];
}

export function familyWidgetFields(id) {
  const order=familyPaymentOrder(id);
  if(!order||order.is_test!==Number(config.robokassaTest))throw error('Заказ не найден',404);
  assertInvoiceNamespace(order.inv_id);
  return Object.fromEntries(paymentFields(order));
}

export function paymentRedirectDocument(id, at = new Date()) {
  if (!config.robokassaConfigured) throw error('Оплата пока не настроена', 404);
  const order = db.prepare("SELECT * FROM payment_orders WHERE id=? AND kind='initial'").get(id) || familyPaymentOrder(id, at);
  if (order) assertInvoiceNamespace(order.inv_id);
  if (order?.kind !== 'family') {
    if (!order || order.status !== 'pending') throw error('Ссылка на оплату недоступна', 404);
    if (order.amount_kopeks > subscriptionPlan(order.period_months || 1).priceRub * 100) throw error('Цена снизилась. Вернитесь в приложение и создайте оплату по новому тарифу.', 409);
    if (Date.parse(order.updated_at) < at.getTime() - 24 * 60 * 60 * 1000) throw error('Срок ссылки на оплату истёк', 410);
  }
  const fields = paymentFields(order).map(([name, value]) => `<input type="hidden" name="${html(name)}" value="${html(value)}">`).join('');
  if (order.kind !== 'family' && order.is_test === 0) recordProduct(order.user_id, 'provider_handoff', {step:'checkout',detail:{orderId:order.id}});
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Переход к оплате</title><body><main><h1>Переходим к защищённой оплате</h1><p>Если страница не открылась автоматически, нажмите кнопку.</p><form id="pay" method="post" action="${PAYMENT_ACTION}">${fields}<button type="submit">Перейти к оплате</button></form></main><script>document.getElementById('pay').submit()</script></body></html>`;
}

export function paymentReturnDocument(kind, orderId) {
  const success = kind === 'success';
  const observedOrder = db.prepare('SELECT id,user_id FROM payment_orders WHERE id=? AND is_test=0').get(orderId || '');
  if (observedOrder) recordProduct(observedOrder.user_id, 'provider_return', {step:'payment_result',detail:{outcome:success?'success':'fail'}});
  const bot = config.testContour ? config.testBotUsername : 'Recipeboibot';
  const route = { view: 'payment-result', ...(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(String(orderId || '')) ? { order: String(orderId) } : {}) };
  const returnUrl = config.botPlatform === 'max'
    ? `https://max.ru/${config.maxBotUsername}?startapp=${Buffer.from(JSON.stringify(route)).toString('base64url')}`
    : `https://t.me/${bot}?start=dinner`;
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${success ? 'Платёж принят' : 'Платёж не завершён'}</title><style>body{margin:0;background:#f3f0f7;color:#2d2633;font:16px/1.5 system-ui}main{max-width:520px;margin:12vh auto;padding:32px}a{display:inline-block;margin-top:20px;padding:14px 20px;border-radius:12px;background:#6d4f7d;color:#fff;text-decoration:none;font-weight:700}</style><main><h1>${success ? 'Платёж принят' : 'Платёж не завершён'}</h1><p>${success ? 'Robokassa приняла платёж. Вернитесь в приложение: мы проверим серверное подтверждение и сразу откроем доступ.' : 'Деньги не списаны. Вернитесь в приложение, чтобы повторить оплату.'}</p><a href="${html(returnUrl)}">Вернуться в бот</a></main></html>`;
}

const parameter = (params, name) => params[name] ?? params[name.toLowerCase()] ?? params[name.toUpperCase()];

function confirmRobokassaPayment({ outSum, invId, signatureHash, paymentMethod, opKey, contour, jws = false, payerMail }, at = new Date()) {
  assertInvoiceNamespace(invId);
  if (config.botPlatform === 'telegram' && invId >= LIVE_FAMILY_INVOICE_FLOOR) {
    return confirmSignedFamilyPayment({invId, amount: parseAmount(outSum), signatureHash, contour, jws, payerMail}, at);
  }
  const order = db.prepare('SELECT * FROM payment_orders WHERE inv_id=?').get(invId);
  if (!order || parseAmount(outSum) !== order.amount_kopeks) throw error('Заказ или сумма не совпадают', 400);
  const timestamp = nowIso(at);
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = db.prepare('SELECT * FROM payment_orders WHERE inv_id=?').get(invId);
    if (['pending', 'failed'].includes(current.status) && current.renewal_resolution !== 'returned') {
      db.prepare("UPDATE payment_orders SET status='paid',provider_method=?,provider_op_key=?,paid_at=?,updated_at=? WHERE inv_id=?")
        .run(paymentMethod || null, opKey || null, timestamp, timestamp, invId);
      const alreadyGranted = current.kind === 'recurring' && db.prepare(`SELECT 1 FROM payment_orders
        WHERE parent_inv_id=? AND renewal_anchor=? AND paid_at IS NOT NULL AND inv_id<>?`).get(current.parent_inv_id, current.renewal_anchor, invId);
      if (alreadyGranted) log('warn', 'payment_recurring_duplicate_paid', { invId });
      else grantPaidPeriod(current, timestamp, at);
    }
    const eventKind = current.renewal_resolution === 'returned' ? 'confirmation_after_return' : 'paid';
    db.prepare('INSERT OR IGNORE INTO payment_events(id,inv_id,kind,signature_hash,created_at) VALUES(?,?,?,?,?)')
      .run(randomUUID(), invId, eventKind, signatureHash, timestamp);
    db.exec('COMMIT');
  } catch (cause) { db.exec('ROLLBACK'); throw cause; }
  return `OK${invId}`;
}

function grantPaidPeriod(current, timestamp, at) {
  const access = db.prepare('SELECT * FROM user_subscriptions WHERE user_id=?').get(current.user_id);
  const currentAccess = getPersonalAccess(current.user_id, at);
  const baseDate = currentAccess.active ? new Date(currentAccess.expiresAt) : at;
  const expiresAt = monthsAfter(baseDate, current.period_months || 1);
  const startsAt = access && !access.revoked_at && Date.parse(access.expires_at) > at.getTime() ? access.starts_at : timestamp;
  db.prepare(`INSERT INTO user_subscriptions(user_id,plan,starts_at,expires_at,updated_at) VALUES(?,'subscription',?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET plan='subscription',starts_at=excluded.starts_at,expires_at=excluded.expires_at,revoked_at=NULL,updated_at=excluded.updated_at`)
    .run(current.user_id, startsAt, expiresAt, timestamp);
  if (current.promo_code) {
    consumePromo(current.user_id, current.id, at, expiresAt);
    db.prepare('UPDATE payment_recurring SET next_charge_at=?,updated_at=? WHERE user_id=? AND enabled=1')
      .run(new Date(Date.parse(expiresAt) - 86400000).toISOString(), timestamp, current.user_id);
  }
  if (current.kind === 'initial' && current.auto_renew) {
    db.prepare(`INSERT INTO payment_recurring(user_id,enabled,parent_inv_id,amount_kopeks,period_months,next_charge_at,retry_count,updated_at)
      VALUES(?,1,?,?,?,?,0,?) ON CONFLICT(user_id) DO UPDATE SET enabled=1,parent_inv_id=excluded.parent_inv_id,amount_kopeks=excluded.amount_kopeks,period_months=excluded.period_months,next_charge_at=excluded.next_charge_at,retry_count=0,cancelled_at=NULL,updated_at=excluded.updated_at`)
      .run(current.user_id, current.inv_id, current.amount_kopeks, current.period_months || 1, new Date(Date.parse(expiresAt) - 24 * 60 * 60 * 1000).toISOString(), timestamp);
  } else if (current.kind === 'recurring') {
    // An older mandate can settle after a replacement was activated. The newly
    // paid access also postpones that mandate, without changing its consent.
    db.prepare(`UPDATE payment_recurring SET next_charge_at=MAX(next_charge_at,?),updated_at=?
      WHERE user_id=? AND enabled=1 AND parent_inv_id<>?`).run(new Date(Date.parse(expiresAt) - 86400000).toISOString(), timestamp, current.user_id, current.parent_inv_id);
    db.prepare('UPDATE payment_recurring SET next_charge_at=?,retry_count=0,updated_at=? WHERE user_id=? AND enabled=1 AND parent_inv_id=?')
      .run(new Date(Date.parse(expiresAt) - 24 * 60 * 60 * 1000).toISOString(), timestamp, current.user_id, current.parent_inv_id);
  }
}

export function processRobokassaResult(params, at = new Date(), trustedAddress = false) {
  if (!config.robokassaConfigured) throw error('Оплата не настроена', 404);
  const outSum = String(parameter(params, 'OutSum') || '');
  const invId = Number(parameter(params, 'InvId'));
  const received = String(parameter(params, 'SignatureValue') || '');
  if (!Number.isSafeInteger(invId) || invId < 1 || !received) throw error('Некорректное уведомление', 400);
  const shp = Object.entries(params).filter(([key]) => /^Shp_/i.test(key)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`);
  const base = [outSum, String(invId), config.robokassaPassword2, ...shp].join(':');
  const expected = hash(base);
  if (!secureEqual(received, expected)) throw error('Некорректная подпись', 400);
  const contour = parameter(params, 'Shp_contour');
  if ((contour !== undefined && contour !== paymentContour(config)) || (config.botPlatform === 'max' && contour !== 'max')) throw error('Уведомление другого платёжного контура', 400);
  return confirmRobokassaPayment({
    outSum,
    invId,
    contour,
    signatureHash: createHash('sha256').update(received.toLowerCase()).digest('hex'),
    payerMail:trustedAddress===true&&Object.keys(params).filter(k=>k.toLowerCase()==='email').length===1
      ? (parameter(params,'EMail')??params.Email):null,
    paymentMethod: parameter(params, 'PaymentMethod'),
    opKey: parameter(params, 'OpKey')
  }, at);
}

function decodeJwsPart(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw error('Некорректное уведомление', 400);
  try { return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); }
  catch { throw error('Некорректное уведомление', 400); }
}

export function processRobokassaResultJws(compactJws, at = new Date(), publicKey = ROBOKASSA_JWS_CERTIFICATE) {
  if (!config.robokassaConfigured) throw error('Оплата не настроена', 404);
  const token = String(compactJws || '').trim();
  if (token.length > 16_000) throw error('Запрос слишком большой', 413);
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) throw error('Некорректное уведомление', 400);
  const header = decodeJwsPart(parts[0]);
  const payload = decodeJwsPart(parts[1]);
  if (header.alg !== 'RS256') throw error('Некорректная подпись', 400);
  let verified = false;
  try {
    verified = verifySignature('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'), publicKey, Buffer.from(parts[2], 'base64url'));
  } catch {}
  if (!verified) throw error('Некорректная подпись', 400);
  if (payload?.header?.type !== 'PaymentStateNotification' || payload?.header?.version !== '1.0.0') throw error('Некорректное уведомление', 400);
  const data = payload.data;
  const invId = Number(data?.invId);
  const outSum = String(data?.incSum || '');
  if (!Number.isSafeInteger(invId) || invId < 1 || data?.state !== 'OK' || String(data?.shop || '') !== config.robokassaMerchantLogin) {
    throw error('Некорректное уведомление', 400);
  }
  return confirmRobokassaPayment({
    outSum,
    invId,
    jws: true,
    signatureHash: createHash('sha256').update(token).digest('hex'),
    paymentMethod: data.paymentMethod,
    opKey: data.opKey
  }, at);
}

export function cancelAutoRenew(userId, at = new Date()) {
  const timestamp = nowIso(at);
  db.exec('BEGIN IMMEDIATE');
  try {
  recordConsent(userId, null, 'revoked', at);
  // A callback for an initial payment after cancellation must not reactivate renewal.
  db.prepare("UPDATE payment_orders SET auto_renew=0 WHERE user_id=? AND kind='initial' AND status IN ('pending','failed')").run(userId);
  db.prepare('UPDATE payment_recurring SET enabled=0,cancelled_at=?,next_charge_at=NULL,updated_at=? WHERE user_id=?').run(timestamp, timestamp, userId);
  db.exec('COMMIT');
  } catch (cause) { db.exec('ROLLBACK'); throw cause; }
  return recurringFor(userId);
}

function createRecurringOrder(row, at, anchor) {
  assertInvoiceNamespace(row.parent_inv_id);
  assertNextInvoiceNamespace();
  const assignment = db.prepare('SELECT * FROM payment_experiment_assignments WHERE user_id=? AND experiment_key=?').get(row.user_id, config.paymentExperimentKey);
  const parent = db.prepare('SELECT experiment_key,variant FROM payment_orders WHERE inv_id=? AND user_id=?').get(row.parent_inv_id, row.user_id);
  const id = randomUUID();
  const timestamp = nowIso(at);
  db.prepare(`INSERT INTO payment_orders(id,user_id,experiment_key,variant,amount_kopeks,kind,parent_inv_id,auto_renew,status,created_at,updated_at,period_months,is_test,renewal_anchor,renewal_check_at)
    VALUES(?,?,?,?,?,'recurring',?,1,'pending',?,?,?,?,?,?)`)
    .run(id, row.user_id, parent?.experiment_key || config.paymentExperimentKey, parent?.variant || assignment?.variant || `price_${row.amount_kopeks / 100}`, renewalAmount(row), row.parent_inv_id, timestamp, timestamp, row.period_months || 1, config.robokassaTest || config.testContour ? 1 : 0, anchor, nextCheck(at));
  return db.prepare('SELECT * FROM payment_orders WHERE id=?').get(id);
}

async function submitRecurring(order, transport = fetch) {
  assertInvoiceNamespace(order.inv_id);
  assertInvoiceNamespace(order.parent_inv_id);
  const period = subscriptionPeriodLabel(order.period_months || 1);
  const fields = new URLSearchParams({
    MerchantLogin: config.robokassaMerchantLogin,
    OutSum: formatAmount(order.amount_kopeks),
    InvoiceID: String(order.inv_id),
    PreviousInvoiceID: String(order.parent_inv_id),
    Description: `Автопродление доступа к сервису Твои рецепты на ${period}`,
    SignatureValue: signatureForOrder(order, { recurringChild: true }),
    Receipt: receiptFor(order),
    ResultUrl2: `${config.appUrl}/api/payments/robokassa/result`,
    Shp_contour: paymentContour(config),
    ...(config.robokassaTest ? { IsTest: '1' } : {})
  });
  const response = await transport(RECURRING_ACTION, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: fields, signal: AbortSignal.timeout(15000) });
  const text = (await response.text()).trim();
  if (!response.ok || text !== `OK+${order.inv_id}`) throw new Error(`Robokassa recurring rejected: ${response.status} ${text.slice(0, 120)}`);
}

const nextCheck = at => new Date(at.getTime() + 15 * 60_000).toISOString();
const unresolved = "kind='recurring' AND status IN ('pending','failed') AND renewal_resolution IS NULL";
const dueRenewals = `SELECT r.* FROM payment_recurring r
  JOIN payment_orders p ON p.inv_id=r.parent_inv_id AND p.user_id=r.user_id
  WHERE r.enabled=1 AND r.next_charge_at<=? AND p.kind='initial' AND p.status='paid'
    AND p.auto_renew=1 AND p.is_test=?
    AND EXISTS(SELECT 1 FROM payment_consent_history c WHERE c.inv_id=p.inv_id AND c.user_id=r.user_id AND c.action='granted')
    AND NOT EXISTS(SELECT 1 FROM payment_orders o WHERE o.user_id=r.user_id AND ${unresolved})`;

async function reconcileRecurring(order, at, transport) {
  // Claim the read-only check before awaiting the provider. A crash only delays a read.
  if (!db.prepare(`UPDATE payment_orders SET renewal_check_at=? WHERE inv_id=? AND ${unresolved}
    AND (renewal_check_at IS NULL OR renewal_check_at<=?)`).run(nextCheck(at), order.inv_id, nowIso(at)).changes) return;
  const body = new URLSearchParams({
    MerchantLogin: config.robokassaMerchantLogin, InvoiceID: String(order.inv_id),
    Signature: hash(`${config.robokassaMerchantLogin}:${order.inv_id}:${config.robokassaPassword2}`)
  });
  const response = await transport('https://auth.robokassa.ru/Merchant/WebService/Service.asmx/OpStateExt', {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error('Status check unavailable');
  const xml = (await response.text()).trim();
  // Read only the documented response envelope. Ambiguous or incomplete XML,
  // query errors (including "not found") and non-final states keep the hold.
  const root = xml.replace(/^<\?xml[^?]*\?>\s*/, '').match(/^<OperationStateResponse(?:\s[^>]*)?>([\s\S]*)<\/OperationStateResponse>$/);
  const fields = root?.[1].match(/^\s*<Result>([\s\S]*?)<\/Result>\s*<State>([\s\S]*?)<\/State>([\s\S]*)$/);
  const code = section => section.match(/^\s*<Code>(\d+)<\/Code>(?![\s\S]*<Code>)/)?.[1];
  if (!fields || /<!|<(?:State|Result)>/.test(fields.slice(1).join('')) || code(fields[1]) !== '0') throw new Error('Status check inconclusive');
  const state = code(fields[2]);
  if (state === '100') {
    const info = fields[3].match(/^\s*<Info>([\s\S]*?)<\/Info>/)?.[1];
    const sums = [...(info || '').matchAll(/<OutSum>([\d.]+)<\/OutSum>/g)];
    const currency = info?.match(/<OutCurrLabel>([^<]+)<\/OutCurrLabel>/)?.[1];
    const outSum = sums.length === 1 ? sums[0][1] : null;
    if ((currency && !/^(?:RUB|RUR)$/i.test(currency)) || parseAmount(outSum) !== order.amount_kopeks) throw new Error('Status check amount mismatch');
    confirmRobokassaPayment({ invId: order.inv_id, outSum, signatureHash: hash(`OpStateExt:${order.inv_id}:100`) }, at);
  } else if (state === '60') {
    // Money was returned. State 10 can still be revised by support.
    db.exec('BEGIN IMMEDIATE');
    try {
      const changed = db.prepare(`UPDATE payment_orders SET status='failed',renewal_resolution='returned',updated_at=?
        WHERE inv_id=? AND ${unresolved}`).run(nowIso(at), order.inv_id).changes;
      if (changed) db.prepare(`UPDATE payment_recurring SET retry_count=retry_count+?,next_charge_at=MAX(next_charge_at,?),updated_at=?
        WHERE parent_inv_id=? AND enabled=1 AND NOT EXISTS(SELECT 1 FROM payment_orders
          WHERE parent_inv_id=? AND renewal_anchor=? AND paid_at IS NOT NULL)`).run(order.status === 'failed' ? 0 : 1, new Date(at.getTime() + 12 * 3600000).toISOString(),
          nowIso(at), order.parent_inv_id, order.parent_inv_id, order.renewal_anchor);
      db.exec('COMMIT');
    } catch (cause) { db.exec('ROLLBACK'); throw cause; }
  }
}

function reserveRenewal(userId, at, mode) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare(`${dueRenewals} AND r.user_id=?`).get(nowIso(at), mode, userId);
    let order;
    if (row && invoiceBelongsToContour(row.parent_inv_id, config)) {
      if (row.retry_count >= 3) {
        db.prepare('UPDATE payment_recurring SET enabled=0,next_charge_at=NULL,updated_at=? WHERE user_id=?').run(nowIso(at), userId);
      } else {
        const previous = db.prepare(`SELECT inv_id FROM payment_orders WHERE parent_inv_id=? AND paid_at IS NOT NULL
          ORDER BY paid_at DESC,inv_id DESC LIMIT 1`).get(row.parent_inv_id);
        order = createRecurringOrder(row, at, previous?.inv_id || row.parent_inv_id);
        db.prepare('UPDATE payment_recurring SET last_attempt_at=?,updated_at=? WHERE user_id=?').run(nowIso(at), nowIso(at), userId);
      }
    }
    db.exec('COMMIT');
    return order;
  } catch (cause) { db.exec('ROLLBACK'); throw cause; }
}

let recurringCycleRunning = false;
export async function runRecurringCycle(at = new Date(), transport = fetch) {
  const mode = config.robokassaTest || config.testContour ? 1 : 0;
  if (mode && transport === fetch) return;
  if (recurringCycleRunning || !config.robokassaConfigured || !config.robokassaRecurring) return;
  recurringCycleRunning = true;
  try {
    const outstanding = db.prepare(`SELECT * FROM payment_orders WHERE ${unresolved} AND is_test=?
      AND (renewal_check_at IS NULL OR renewal_check_at<=?) ORDER BY renewal_check_at,inv_id LIMIT 20`).all(mode, nowIso(at));
    for (const order of outstanding) {
      try { await reconcileRecurring(order, at, transport); }
      catch { log('warn', 'payment_recurring_check_inconclusive', { invId: order.inv_id }); }
    }
    const due = db.prepare(`${dueRenewals} ORDER BY r.next_charge_at LIMIT 20`).all(nowIso(at), mode);
    for (const { user_id } of due) {
      const order = reserveRenewal(user_id, at, mode);
      if (!order) continue;
      try { await submitRecurring(order, transport); }
      catch { log('warn', 'payment_recurring_submission_unknown', { invId: order.inv_id }); }
    }
  } finally { recurringCycleRunning = false; }
}

let recurringTimer = null;
export function startBillingScheduler() {
  if (recurringTimer || !config.robokassaConfigured || !config.robokassaRecurring) return;
  const tick = () => runRecurringCycle().catch((cause) => log('error', 'payment_recurring_cycle_failed', { error: cause }));
  void tick();
  recurringTimer = setInterval(tick, 15 * 60 * 1000);
  recurringTimer.unref?.();
}

export function stopBillingScheduler() {
  if (recurringTimer) clearInterval(recurringTimer);
  recurringTimer = null;
}
