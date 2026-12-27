// The website has no Telegram identity until a paid link is redeemed.
// A browser key authorizes status checks. Neither it nor a menu is sent to the provider.
import { createHash, randomInt, randomUUID, randomBytes } from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';
import {fulfillmentKey, recordDeliveryStep} from './family-fulfillment.js';
import { live, enabled, TEST_BOT, familyCheckoutMode } from './family-checkout-mode.js';
import { ownerMenuGrant } from './owner-menu.js';
export {familyCheckoutMode};
import {familyPriceKopeks as PRICE, supportedAmounts, migrateFamilyOrderPrices} from './family-order-pricing.js';
import { MAX_INVOICE_FLOOR } from './payment-routing.js';
import { familyBridgeConfigured, familyMaxBot } from './family-max-bridge.js';
import { linkOrderClick, linkFunnelClient } from './family-web/order-clicks.mjs';
import { setupFamilyAttribution, linkFamilyVisit } from './family-web/attribution.mjs';
import {recordPriceOrder} from './family-price-experiment.js';
import { setupFamilyLinks, recordOrderEdition } from './family-link-stats.js';
import { recordFamilyBasket } from './family-details.js';
import {setupFamilyMail,enrollMail,recordMailPayment,mailJobForCode,checkedMailRecovery} from './family-mail.js';
import {currentSettlement} from './family-mail-provider.js';

// All three databases use a single merchant. Preserve every existing test
// invoice in [900B, 1T) and reserve a separate, lower range for live orders.
export const LIVE_FAMILY_INVOICE_FLOOR = 800_000_000_000;
export const FAMILY_INVOICE_FLOOR = 900_000_000_000;
const LIVE_ORIGIN = 'https://dishfinder.ru';
const LIVE_BOT = 'Recipeboibot';
const DAY = 86_400_000;
const CLAIM_TTL = 15 * 60_000;
const error = (message, status = 400) => Object.assign(new Error(message), { status });
const sha = value => createHash('sha256').update(value).digest('hex');
const invoiceFloor = live ? LIVE_FAMILY_INVOICE_FLOOR : FAMILY_INVOICE_FLOOR;
const invoiceCeiling = live ? FAMILY_INVOICE_FLOOR : MAX_INVOICE_FLOOR;
export const familyWebOrigin = () => live ? LIVE_ORIGIN : config.appUrl;
export const familyMaxAvailable = () => (live || familyCheckoutMode()==='test') && familyBridgeConfigured(live);

if (enabled) db.exec(`CREATE TABLE IF NOT EXISTS family_web_orders (
  inv_id INTEGER PRIMARY KEY CHECK(inv_id >= ${invoiceFloor} AND inv_id < ${invoiceCeiling}),
  id TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK(mode IN (${live ? "'live'" : "'test','preview'"})),
  browser_hash TEXT NOT NULL UNIQUE,
  payload_json TEXT,
  amount_kopeks INTEGER NOT NULL CHECK(amount_kopeks IN (${supportedAmounts})),
  consent_version TEXT NOT NULL,
  consent_text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  paid_at TEXT,
  confirmation_hash TEXT,
  claim_hash TEXT UNIQUE,
  issued_at TEXT,
  claimed_at TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TEXT
);
CREATE INDEX IF NOT EXISTS family_web_orders_access ON family_web_orders(user_id,expires_at);
CREATE INDEX IF NOT EXISTS family_web_orders_created ON family_web_orders(created_at);
CREATE TABLE IF NOT EXISTS family_web_max_orders (
  order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
  owner_hash TEXT,
  internal INTEGER NOT NULL DEFAULT 0 CHECK(internal IN (0,1))
);
CREATE INDEX IF NOT EXISTS family_web_max_owner ON family_web_max_orders(owner_hash);`);

if (enabled) {
  migrateFamilyOrderPrices(db);
  // Before enabling unattended returns, separate unresolved historical sales
  // from new ones. A provider refund can be open while paid_at remains set.
  transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS family_recovery (
      order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
      code_hash TEXT UNIQUE, valid_until TEXT, redeemed_at TEXT, requires_review INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS family_recovery_migration (singleton INTEGER PRIMARY KEY CHECK(singleton=1))`);
    if(db.prepare('INSERT OR IGNORE INTO family_recovery_migration VALUES(1)').run().changes)
      db.exec(`INSERT OR IGNORE INTO family_recovery(order_id,requires_review)
        SELECT id,1 FROM family_web_orders WHERE mode='live' AND browser_hash NOT LIKE 'bot:%'
        AND paid_at IS NOT NULL AND issued_at IS NULL AND claimed_at IS NULL
        AND user_id IS NULL AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
  });
}

if (live) {
  setupFamilyMail(db);
  setupFamilyAttribution(db);
  setupFamilyLinks(db);
}

function isMaxOrder(row) {
  return !!db.prepare('SELECT 1 FROM family_web_max_orders WHERE order_id=?').get(row.id);
}

function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (cause) {
    db.exec('ROLLBACK');
    throw cause;
  }
}

function browserHash(key) {
  if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) throw error('Неверный ключ страницы заказа');
  return sha('family-browser:' + key);
}

function browserOrder(id, key) {
  const mode = familyCheckoutMode();
  if (!mode || typeof id !== 'string' || id.length !== 36) throw error('Заказ не найден', 404);
  const row = db.prepare('SELECT * FROM family_web_orders WHERE mode=? AND id=? AND browser_hash=?')
    .get(mode, id, browserHash(key));
  if (!row) throw error('Заказ не найден', 404);
  return row;
}

export function verifyFamilyWidgetOrder(id,key) {
  if(!['live','test'].includes(familyCheckoutMode()))throw error('Заказ не найден',404);
  browserOrder(id,key);
}

const expired = (row, at) => row.paid_at
  ? Date.parse(row.expires_at) <= at.getTime() : Date.parse(row.created_at) + DAY <= at.getTime();

function publicState(row, at) {
  const status = expired(row, at) ? 'expired' : row.claimed_at ? 'claimed' : row.paid_at ? 'paid' : 'pending';
  return { id: row.id, mode: row.mode, status, priceRub: row.amount_kopeks / 100,
    ...(isMaxOrder(row)?{platform:'max'}:{}) };
}

// The route validates the planner's full schema before passing in a normalized payload.
export function createFamilyCheckout({payload, consent, checkoutKey, platform='telegram', adVisit, orderClick, measurement, edition, basketCost, priceReceipt, offerRub, botOwner, paywallConsent=false, mailFallback=false} = {}, at = new Date()) {
  const mode = familyCheckoutMode();
  if (!mode) throw error('Семейная оплата недоступна', 503);
  if (!['telegram','max'].includes(platform)) throw error('Проверьте мессенджер');
  if (platform==='max'&&!familyMaxAvailable()) throw error('Семейное меню в MAX временно недоступно',503);
  if (consent !== true) throw error(live ? 'Подтвердите условия оплаты' : 'Подтвердите условия тестовой оплаты');
  // The anonymous site never accepts an owner. A bot request gets a separate
  // idempotency namespace, inaccessible to browser status and redemption keys.
  const hash = botOwner ? 'bot:' + sha(JSON.stringify([platform,botOwner.id,browserHash(checkoutKey)])) : browserHash(checkoutKey);
  const data = JSON.stringify(payload);
  if (!payload?.state || !Array.isArray(payload.state.plan) || payload.state.plan.length !== 7 ||
      !Number.isInteger(payload.adults) || !Number.isInteger(payload.kids) ||
      payload.adults < 1 || payload.kids < 0 || payload.adults + payload.kids > 6 ||
      !data || Buffer.byteLength(data) > (payload.bundle?.version===1 ? 65536 : 8192)) throw error('Проверьте параметры семейного меню');
  return transaction(() => {
    let order = db.prepare('SELECT * FROM family_web_orders WHERE browser_hash=?').get(hash);
    if (order && (order.mode !== mode || (offerRub!==undefined && order.amount_kopeks!==offerRub*100) || order.payload_json !== data || expired(order, at) ||
        isMaxOrder(order)!==(platform==='max'))) {
      throw error('Для нового меню начните новый заказ', 409);
    }
    if (!order) {
      // Retain order evidence, but remove obsolete menus and redemption links.
      db.prepare(`UPDATE family_web_orders SET payload_json=NULL,claim_hash=NULL
        WHERE payload_json IS NOT NULL AND (expires_at<=? OR (paid_at IS NULL AND created_at<=?))
        ${live ? `AND NOT EXISTS (SELECT 1 FROM owner_menu_grants g WHERE g.order_id=family_web_orders.id
          AND g.revoked_at IS NULL AND g.expires_at>?)` : ''}`)
        .run(at.toISOString(), new Date(at.getTime() - 30 * DAY).toISOString(), ...(live?[at.toISOString()]:[]));
      const id = randomUUID();
      let invId;
      do { invId = randomInt(invoiceFloor, invoiceCeiling); }
      while (db.prepare('SELECT 1 FROM family_web_orders WHERE inv_id=?').get(invId));
      db.prepare(`INSERT INTO family_web_orders
        (inv_id,id,mode,browser_hash,payload_json,amount_kopeks,consent_version,consent_text,created_at)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(invId,id,mode,hash,data,PRICE,botOwner?'family-bot-'+mode+'-20261221-v1':
          live&&mailFallback?'family-live-mail-20261227-v1':
          paywallConsent?(live?'family-live-20261222-v5':'family-test-20261222-v4'):live?'family-live-20261221-v4':'family-test-20261221-v3',
          botOwner ? (live?'Принимаю условия доступа и публичную оферту. 200 ₽ за 30 дней, без автопродления. Доступ в этом аккаунте.':
            'Тестовая оплата в этом аккаунте. 200 ₽ за 30 дней, без списания и автопродления.') :
          paywallConsent?'Принимаю условия доступа и оферту':
          live ? 'Принимаю условия доступа и публичную оферту. 200 ₽ за 30 дней, без автопродления.'
            : 'Принимаю условия /family-menu/terms. Семейное меню на 30 дней. 200 ₽, тестовая оплата без списания и автопродления.',
          at.toISOString());
      if (platform==='max') db.prepare('INSERT INTO family_web_max_orders(order_id) VALUES(?)').run(id);
      if (botOwner) {
        if(platform==='max')db.prepare('UPDATE family_web_max_orders SET owner_hash=?,internal=? WHERE order_id=?')
          .run(botOwner.id,botOwner.internal?1:0,id);
        else db.prepare('UPDATE family_web_orders SET user_id=? WHERE id=?').run(botOwner.id,id);
      }
      if (live && !botOwner) {
        if(mailFallback)enrollMail(db,id);
        try { recordPriceOrder(db,id,priceReceipt,at); }
        catch { console.warn('family_price_metric_failed'); }
        try { recordFamilyBasket(db,id,basketCost,at); }
        catch { console.warn('family_basket_metric_failed'); }
      }
      if (live && edition) {
        try { recordOrderEdition(db,id,edition,at); }
        catch { console.warn('family_order_edition_failed'); }
      }
      if (live && orderClick) {
        try { linkOrderClick(db,id,orderClick,edition,at); }
        catch { console.warn('family_order_click_failed'); }
      } else if (live && adVisit && !measurement) {
        try { linkFamilyVisit(db,id,adVisit,at); }
        catch { console.warn('family_attribution_link_failed'); } // Never block a purchase on measurement.
      }
      if(live && measurement && (!orderClick||orderClick.key===measurement.key)){
        try {linkFunnelClient(db,id,measurement,edition,at);}
        catch {console.warn('family_measurement_link_failed');}
      }
      order = db.prepare('SELECT * FROM family_web_orders WHERE id=?').get(id);
    }
    return { ...publicState(order, at), paymentUrl: mode !== 'preview' && !order.paid_at
      ? familyWebOrigin() + '/payment/start/' + order.id : null };
  });
}

// Used only by the existing signed provider form. The return URL carries a public
// order UUID, never the independent browser credential or a Telegram claim token.
export function familyPaymentOrder(id, at = new Date()) {
  const mode = familyCheckoutMode();
  if (mode !== 'test' && mode !== 'live') return null;
  const row = db.prepare('SELECT * FROM family_web_orders WHERE id=? AND mode=?').get(id,mode);
  if (!row) return null;
  if (row.paid_at || expired(row, at) || (live && db.prepare('SELECT 1 FROM owner_menu_grants WHERE order_id=?').get(id)))
    throw error('Ссылка на оплату недоступна', 410);
  return { ...(row.browser_hash.startsWith('bot:')?{botOrder:true}:{}), id:row.id, inv_id:row.inv_id, amount_kopeks:row.amount_kopeks, kind:'family', is_test:live?0:1, auto_renew:0 };
}

function markPaid(invId, mode, evidence, at, amount) {
  const row = db.prepare('SELECT paid_at,payload_json,amount_kopeks FROM family_web_orders WHERE inv_id=? AND mode=?').get(invId,mode);
  if (!row) throw error('Заказ не найден');
  if (row.amount_kopeks !== amount) throw error('Неверная сумма семейной оплаты');
  if (row.paid_at) return;
  if (!row.payload_json) throw error('Срок заказа истёк', 410);
  db.prepare(`UPDATE family_web_orders SET paid_at=?,confirmation_hash=?,expires_at=?,
      claimed_at=CASE WHEN browser_hash LIKE 'bot:%' THEN ? ELSE claimed_at END
    WHERE inv_id=? AND mode=? AND paid_at IS NULL`)
    .run(at.toISOString(),evidence,new Date(at.getTime()+30*DAY).toISOString(),at.toISOString(),invId,mode);
}

// Called by billing.js only after its ResultURL password or JWS certificate check.
export function confirmSignedFamilyPayment({invId,amount,signatureHash,contour,jws,payerMail}, at = new Date()) {
  const mode=familyCheckoutMode();
  if ((mode !== 'test' && mode !== 'live') || !Number.isSafeInteger(amount) ||
      !Number.isSafeInteger(invId) || invId < invoiceFloor || invId >= invoiceCeiling ||
      (jws !== true && contour !== (live ? 'production' : 'test')) ||
      !/^[0-9a-f]{64}$/.test(signatureHash)) throw error('Неверное подтверждение семейной оплаты');
  transaction(()=>{
    markPaid(invId, mode, signatureHash, at, amount);
    if(live){
      // The payment always wins. A broken mail queue must not roll it back.
      try{recordMailPayment(db,invId,jws?null:payerMail,+at);}
      catch{console.warn('family_mail_callback_failed');}
    }
  });
  return 'OK'+invId;
}

export function confirmFamilyPreview(id, checkoutKey, at = new Date()) {
  if (familyCheckoutMode() !== 'preview') throw error('Предпросмотр недоступен', 404);
  transaction(() => {
    const row = browserOrder(id, checkoutKey);
    if (expired(row, at)) throw error('Срок заказа истёк', 410);
    markPaid(row.inv_id, 'preview', 'local-preview', at, row.amount_kopeks);
  });
  return familyCheckoutStatus(id,checkoutKey,at);
}

// The operator reviews ownership AND current settlement, including refunds,
// in the verified payment channel. Never use a public receipt number as a key.
export function prepareFamilyRecovery({orderKey,ownerApproved,verifiedPayer,paymentCurrent,noRefund},at=new Date()){
  if(!live||![ownerApproved,verifiedPayer,paymentCurrent,noRefund].every(v=>v===true)||
    typeof orderKey!=='string'||!/^[a-f0-9]{16}$/.test(orderKey))throw error('Требуется проверка покупки',403);
  return transaction(()=>{
    const rows=db.prepare(`SELECT id,expires_at FROM family_web_orders WHERE mode='live' AND paid_at IS NOT NULL
      AND confirmation_hash IS NOT NULL AND user_id IS NULL AND claimed_at IS NULL AND browser_hash NOT LIKE 'bot:%'
      AND payload_json IS NOT NULL AND expires_at>?`).all(at.toISOString()).filter(r=>fulfillmentKey(r.id)===orderKey);
    if(rows.length!==1)throw error('Восстановление недоступно',409);
    const row=rows[0],code=randomBytes(18).toString('base64url');
    const until=new Date(Math.min(Date.parse(row.expires_at),+at+24*60*60*1000)).toISOString();
    db.prepare(`INSERT INTO family_recovery(order_id,code_hash,valid_until) VALUES(?,?,?)
      ON CONFLICT(order_id) DO UPDATE SET code_hash=excluded.code_hash,valid_until=excluded.valid_until,redeemed_at=NULL`)
      .run(row.id,sha('recovery:'+code),until);
    return {code,until};
  });
}
export async function redeemFamilyMail(code,checkoutKey,check=currentSettlement){
  const unavailable=()=>error('Ссылка недоступна. Обратитесь в поддержку',404);
  if(!live)throw unavailable();
  const next=browserHash(checkoutKey);
  const job=mailJobForCode(db,code);
  if(!job||job.redeemed_at&&job.browser_hash!==next)throw unavailable();
  const state=await check(job.inv_id);
  if(state==='unknown')throw error('Не удалось проверить платёж. Повторите попытку',503);
  if(state!=='success')throw unavailable();
  return transaction(()=>{
    const at=new Date();
    const id=checkedMailRecovery(db,code,next,at);
    if(!id)throw unavailable();
    recordDeliveryStep(db,fulfillmentKey(id),'restored',at.toISOString());
    return {id};
  });
}

export function recoverFamilyOrder(code,checkoutKey,at=new Date()){
  const unavailable=()=>error('Проверьте код восстановления или обратитесь в поддержку',404);
  if(!live||typeof code!=='string'||!/^[A-Za-z0-9_-]{24}$/.test(code))throw unavailable();
  const next=browserHash(checkoutKey);
  return transaction(()=>{
    const row=db.prepare(`SELECT o.id,o.browser_hash,r.redeemed_at FROM family_recovery r
      JOIN family_web_orders o ON o.id=r.order_id WHERE r.code_hash=? AND r.valid_until>?
      AND o.mode='live' AND o.paid_at IS NOT NULL AND o.confirmation_hash IS NOT NULL AND o.user_id IS NULL
      AND o.claimed_at IS NULL AND o.browser_hash NOT LIKE 'bot:%' AND o.payload_json IS NOT NULL AND o.expires_at>?`)
      .get(sha('recovery:'+code),at.toISOString(),at.toISOString());
    if(!row||row.redeemed_at&&row.browser_hash!==next)throw unavailable();
    if(!row.redeemed_at){
      db.prepare('UPDATE family_web_orders SET browser_hash=?,issued_at=NULL,claim_hash=NULL WHERE id=?').run(next,row.id);
      db.prepare('UPDATE family_recovery SET redeemed_at=?,requires_review=0 WHERE order_id=?').run(at.toISOString(),row.id);
      recordDeliveryStep(db,fulfillmentKey(row.id),'restored',at.toISOString());
    }
    return {id:row.id};
  });
}

export function recordFamilyRedirect(id,checkoutKey,at=new Date()){
  const row=browserOrder(id,checkoutKey);
  if(live&&row.paid_at&&row.issued_at&&!expired(row,at)&&!row.browser_hash.startsWith('bot:'))
    recordDeliveryStep(db,fulfillmentKey(id),'redirect',at.toISOString());
}

export function familyCheckoutStatus(id, checkoutKey, at = new Date()) {
  if (!familyCheckoutMode()) throw error('Заказ не найден', 404);
  return transaction(() => {
    const row = browserOrder(id, checkoutKey);
    const result = publicState(row, at);
    const bot = result.platform==='max' ? 'https://max.ru/'+familyMaxBot : 'https://t.me/'+(live?LIVE_BOT:TEST_BOT);
    if (result.status === 'claimed' && row.mode !== 'preview')
      result.botUrl = bot + (live || result.platform==='max' ? '?start=family_menu' : '');
    if (result.status !== 'paid') return result;
    if(live&&db.prepare('SELECT 1 FROM family_recovery WHERE order_id=? AND requires_review=1').get(id))
      return {...result,status:'review'};
    const renew = !row.issued_at || Date.parse(row.issued_at) + CLAIM_TTL <= at.getTime();
    const issued = renew ? at.toISOString() : row.issued_at;
    const token = createHash('sha256').update('family-claim:'+id+':'+checkoutKey+':'+issued).digest('base64url');
    if (renew) db.prepare('UPDATE family_web_orders SET claim_hash=?, issued_at=? WHERE id=?')
      .run(sha(token), issued, id);
    if(live)recordDeliveryStep(db,fulfillmentKey(id),'issued',issued);
    if (row.mode === 'preview') result.claimToken = token;
    else result.botUrl = bot+'?start='+(live?'fl_':'fm_')+token;
    return result;
  });
}

const access = row => ({ id:row.id, expiresAt:row.expires_at, payload: JSON.parse(row.payload_json),
  ...(live && row.paid_at ? {paidAt:row.paid_at} : {}) });

export function claimFamilyCheckout(userId, token, at = new Date()) {
  const mode = familyCheckoutMode();
  if (!mode || typeof userId !== 'string' || !userId || typeof token !== 'string' ||
      !/^[a-zA-Z0-9_-]{43}$/.test(token)) throw error('Ссылка недоступна', 404);
  return transaction(() => {
    const row = db.prepare('SELECT * FROM family_web_orders WHERE mode=? AND claim_hash=?')
      .get(mode,sha(token));
    if (!row?.paid_at || isMaxOrder(row) || !row.issued_at || !row.payload_json ||
        expired(row, at) || Date.parse(row.issued_at) + CLAIM_TTL <= at.getTime()) {
      throw error('Получите новую ссылку на странице оплаты', 410);
    }
    if (row.claimed_at && row.user_id !== userId) throw error('Меню уже привязано', 409);
    if (!row.claimed_at) db.prepare(`UPDATE family_web_orders SET user_id=?,claimed_at=?
      WHERE id=? AND claimed_at IS NULL`).run(userId, at.toISOString(), row.id);
    return access(row);
  });
}

export function getFamilyAccess(userId, at = new Date()) {
  const mode = familyCheckoutMode();
  if (!mode || !userId) return null;
  const row = db.prepare(`SELECT id,paid_at,expires_at,payload_json FROM family_web_orders
    WHERE mode=? AND user_id=? AND claimed_at IS NOT NULL AND paid_at IS NOT NULL
      AND payload_json IS NOT NULL AND expires_at>? ORDER BY paid_at DESC,inv_id DESC LIMIT 1`)
    .get(mode,userId,at.toISOString());
  if (row) return access(row);
  const grant=ownerMenuGrant(userId,at,true);
  return grant ? {...access(grant),ownerGrant:true} : null;
}

// Separate owner records prevent an ID from another database being treated as
// a local user. A MAX order cannot take the Telegram redemption path or vice versa.
export function claimMaxFamilyOrder(owner,digest,internal,at) {
  if (!familyMaxAvailable()) throw error('Недоступно',404);
  return transaction(()=>{
    const row=db.prepare(`SELECT o.*,m.owner_hash FROM family_web_orders o
      JOIN family_web_max_orders m ON m.order_id=o.id
      WHERE o.claim_hash=? AND o.mode=? AND o.user_id IS NULL`).get(digest,familyCheckoutMode());
    if (!row?.paid_at || !row.issued_at || !row.payload_json || expired(row,at) ||
        Date.parse(row.issued_at)+CLAIM_TTL<=at.getTime()) throw error('Ссылка недоступна',410);
    if (row.claimed_at && row.owner_hash!==owner) throw error('Меню уже привязано',409);
    if (!row.claimed_at) {
      db.prepare('UPDATE family_web_max_orders SET owner_hash=?,internal=? WHERE order_id=?')
        .run(owner,internal?1:0,row.id);
      db.prepare('UPDATE family_web_orders SET claimed_at=? WHERE id=?').run(at.toISOString(),row.id);
    }
    return access(row);
  });
}

export function getMaxFamilyOrder(owner,at) {
  if (!familyMaxAvailable()) return null;
  const row=db.prepare(`SELECT o.id,o.paid_at,o.expires_at,o.payload_json FROM family_web_orders o
    JOIN family_web_max_orders m ON m.order_id=o.id WHERE m.owner_hash=? AND o.mode=?
    AND o.paid_at IS NOT NULL AND o.claimed_at IS NOT NULL AND o.user_id IS NULL
    AND o.payload_json IS NOT NULL AND o.expires_at>? ORDER BY o.paid_at DESC,o.inv_id DESC LIMIT 1`)
    .get(owner,familyCheckoutMode(),at.toISOString());
  return row?access(row):null;
}
