// A paid-order source is distinct from a visitor's permission to record a session.
// Do not attach this record to a visit, a profile or the questionnaire log.
import {createHash} from 'node:crypto';
import {familyEditions,familySearchId} from './direct.mjs';

export const orderClickBasis='family-order-interest-20261220-v1';
const day=86400000;
const validKey=value=>typeof value==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const digest=key=>createHash('sha256').update('family-order-off:'+key).digest('hex');

export function setupOrderClicks(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS family_order_clicks (
    order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
    yclid TEXT NOT NULL, campaign_id TEXT NOT NULL, ad_id TEXT, basis TEXT NOT NULL,
    created_at TEXT NOT NULL, removal_hash TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS family_order_click_expiry ON family_order_clicks(created_at);
  CREATE INDEX IF NOT EXISTS family_order_click_removal ON family_order_clicks(removal_hash);
  CREATE TABLE IF NOT EXISTS family_order_click_blocks (digest TEXT PRIMARY KEY, created_at TEXT NOT NULL);`);
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)')
    .run('family_order_clicks_since',new Date().toISOString());
}

export function expireOrderClicks(db,now) {
  db.prepare('DELETE FROM family_order_click_blocks WHERE created_at<=?').run(new Date(now-21*day).toISOString());
  if(!db.prepare('SELECT 1 FROM family_order_clicks LIMIT 1').get())return;
  db.prepare(`DELETE FROM family_order_clicks WHERE created_at<=? OR
    (created_at<=? AND NOT EXISTS (SELECT 1 FROM family_web_orders o WHERE o.id=order_id AND o.paid_at IS NOT NULL))`)
    .run(new Date(now-21*day).toISOString(),new Date(now-day).toISOString());
}

// Called only in the first successful creation transaction. A checkout retry
// (including one from a different ad) cannot modify the original source.
export function linkOrderClick(db,orderId,source,edition,at) {
  if(!source || typeof source!=='object' || Array.isArray(source) ||
     Object.keys(source).some(k=>!['yclid','campaign_id','ad_id','key'].includes(k)) ||
     !validKey(source.key) || source.campaign_id!==familySearchId ||
     typeof source.yclid!=='string' || !/^[1-9][0-9]{0,127}$/.test(source.yclid))return false;
  if(source.ad_id===undefined ? edition!=='campaign' :
     !Object.hasOwn(familyEditions,edition) || familyEditions[edition]!==source.ad_id)return false;
  const hash=digest(source.key);
  return db.prepare(`INSERT OR IGNORE INTO family_order_clicks
    (order_id,yclid,campaign_id,ad_id,basis,created_at,removal_hash)
    SELECT id,?,?,?,?,created_at,? FROM family_web_orders
    WHERE id=? AND mode='live' AND created_at=? AND paid_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM family_order_click_blocks WHERE digest=?)`)
    .run(source.yclid,familySearchId,source.ad_id??null,orderClickBasis,hash,orderId,at.toISOString(),hash).changes===1;
}

export function withdrawOrderClicks(db,key,at=new Date()) {
  if(!validKey(key))return false;
  const hash=digest(key);
  db.exec('SAVEPOINT family_order_optout');
  try {
    db.prepare('INSERT OR REPLACE INTO family_order_click_blocks VALUES(?,?)').run(hash,at.toISOString());
    db.prepare('DELETE FROM family_order_clicks WHERE removal_hash=?').run(hash);
    db.exec('RELEASE family_order_optout');
    return true;
  }catch(error){
    db.exec('ROLLBACK TO family_order_optout; RELEASE family_order_optout');
    throw error;
  }
}
