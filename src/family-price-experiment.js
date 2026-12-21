// A random offer receipt is independent of the quiz visit, ad identifiers and account.
// Only its digest can connect an observed price to a subsequently created order.
import {familyPriceRub} from './family-order-pricing.js';
import {createHash} from 'node:crypto';
import {analyticsExcludedIds,analyticsUserCondition} from './analytics-exclusions.js';

const day=86400000;
const idOk=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
const digest=id=>createHash('sha256').update('family-price-v1/'+id).digest('hex');
const scenarios=['saving','single','flat','partial'];
const variants=['month','week'];

export function setupFamilyPriceTest(db,now){
  db.exec(`CREATE TABLE IF NOT EXISTS family_price_signals(
    receipt TEXT NOT NULL,action TEXT NOT NULL,variant TEXT NOT NULL,scenario TEXT NOT NULL,
    edition TEXT,created_at TEXT NOT NULL,PRIMARY KEY(receipt,action));
    CREATE INDEX IF NOT EXISTS family_price_date ON family_price_signals(created_at);
    CREATE TABLE IF NOT EXISTS family_price_orders(
    order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
    receipt TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS family_price_receipt ON family_price_orders(receipt);
    CREATE INDEX IF NOT EXISTS family_price_expiry ON family_price_orders(created_at);`);
  // Existing rows describe the previous 349/87 offer. A delayed v1 tab
  // must never count as a new price exposure.
  if(!db.prepare('PRAGMA table_info(family_price_signals)').all().some(c=>c.name==='offer_rub'))
    db.exec('ALTER TABLE family_price_signals ADD COLUMN offer_rub INTEGER NOT NULL DEFAULT 349 CHECK(offer_rub IN (349,200))');
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)')
    .run('family_price_test_v2_since',new Date(now).toISOString());
}
export function purgeFamilyPriceTest(db,before){
  db.prepare('DELETE FROM family_price_signals WHERE created_at<=?').run(before);
  db.prepare('DELETE FROM family_price_orders WHERE created_at<=?').run(before);
}
export function recordPriceSignal(db,e,now){
  if(!['price_seen','price_intent'].includes(e.action)||!idOk(e.receipt)||
    (e.offerRub!==undefined && e.offerRub!==familyPriceRub)||!variants.includes(e.variant)||!scenarios.includes(e.scenario)||
    ![undefined,'budget','list','campaign'].includes(e.edition)||
    !Number.isInteger(e.attempt)||e.attempt<1||e.attempt>18||
    Object.keys(e).some(k=>!['action','receipt','variant','scenario','edition','attempt','offerRub','ago'].includes(k)))return false;
  db.prepare('INSERT OR IGNORE INTO family_price_signals(receipt,action,variant,scenario,edition,created_at,offer_rub) VALUES(?,?,?,?,?,?,?)')
    .run(digest(e.receipt),e.action,e.variant,e.scenario,e.edition??null,new Date(now).toISOString(),e.offerRub??349);
  return true;
}
export function recordPriceOrder(db,id,receipt,at){
  if(idOk(receipt))db.prepare('INSERT OR IGNORE INTO family_price_orders VALUES(?,?,?)')
    .run(id,digest(receipt),at.toISOString());
}

export function familyPriceReport(db,start,end,at){
  const since=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_price_test_v2_since'").get()?.value;
  if(!since||since>end)return null;
  // Receipt time, never an IP/time match. A retry or several orders cannot inflate conversion.
  const rows=db.prepare(`WITH exposure AS (
    SELECT s.receipt,s.variant,s.scenario,s.edition,s.created_at shown,
      MAX(i.created_at IS NOT NULL) intent,
      MAX(o.id IS NOT NULL) ordered,
      MAX(CASE WHEN o.paid_at BETWEEN o.created_at AND ? THEN 1 ELSE 0 END) paid,
      MAX(CASE WHEN o.paid_at BETWEEN o.created_at AND ? AND o.claimed_at BETWEEN o.paid_at AND ? THEN 1 ELSE 0 END) claimed,
      MAX(CASE WHEN o.paid_at BETWEEN o.created_at AND ? AND julianday(o.paid_at)<=julianday(s.created_at)+7 THEN 1 ELSE 0 END) paid7,
      MAX(CASE WHEN o.id IS NULL OR (o.user_id IS NULL AND o.claimed_at IS NULL)
        OR (${analyticsUserCondition}) OR (m.owner_hash IS NOT NULL AND m.internal=0) THEN 0 ELSE 1 END) internal
    FROM family_price_signals s
    LEFT JOIN family_price_signals i ON i.receipt=s.receipt AND i.action='price_intent' AND i.offer_rub=s.offer_rub AND i.created_at<=?
    LEFT JOIN family_price_orders p ON p.receipt=s.receipt AND p.created_at<=?
    LEFT JOIN family_web_orders o ON o.id=p.order_id AND o.mode='live' AND o.amount_kopeks=s.offer_rub*100
    LEFT JOIN users u ON u.id=o.user_id LEFT JOIN family_web_max_orders m ON m.order_id=o.id
    WHERE s.action='price_seen' AND s.offer_rub=? AND s.created_at BETWEEN ? AND ? GROUP BY s.receipt)
    SELECT variant,scenario,edition,COUNT(*) seen,SUM(intent) intent,SUM(ordered) ordered,SUM(paid) paid,
      SUM(claimed) claimed,SUM(shown<=?) mature,SUM(CASE WHEN shown<=? THEN paid7 ELSE 0 END) paid7
      FROM exposure WHERE internal=0 GROUP BY variant,scenario,edition`)
    .all(at,at,at,at,...analyticsExcludedIds,at,at,familyPriceRub,start,end,...Array(2).fill(new Date(Date.parse(at)-7*day).toISOString()));
  return {since,rows};
}
