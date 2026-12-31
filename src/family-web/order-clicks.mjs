// A paid-order source is distinct from a visitor's permission to record a session.
// Do not attach this record to a visit, a profile or the questionnaire log.
import {createHash} from 'node:crypto';
import {familyEditions,familySearchId,familyFunnelVersion,familyDirectVersion} from './direct.mjs';

export const orderClickBasis='family-order-interest-20261220-v1';
const day=86400000;
const validKey=value=>typeof value==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const digest=key=>createHash('sha256').update('family-order-off:'+key).digest('hex');

export function setupOrderClicks(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS family_funnel_grants (
    removal_hash TEXT PRIMARY KEY, version TEXT NOT NULL, entry TEXT NOT NULL, edition TEXT,
    created_at TEXT NOT NULL, ready INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS family_funnel_grant_date ON family_funnel_grants(created_at);
  CREATE TABLE IF NOT EXISTS family_funnel_delivery (
    removal_hash TEXT PRIMARY KEY REFERENCES family_funnel_grants(removal_hash) ON DELETE CASCADE,
    source TEXT NOT NULL, tagged INTEGER NOT NULL DEFAULT 0, hit INTEGER NOT NULL DEFAULT 0,
    result INTEGER NOT NULL DEFAULT 0, goal INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS family_order_clients (
    order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
    removal_hash TEXT NOT NULL REFERENCES family_funnel_grants(removal_hash) ON DELETE CASCADE,
    client_id TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS family_order_client_grant ON family_order_clients(removal_hash);
  CREATE TABLE IF NOT EXISTS family_order_clicks (
    order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
    yclid TEXT NOT NULL, campaign_id TEXT NOT NULL, ad_id TEXT, basis TEXT NOT NULL,
    created_at TEXT NOT NULL, removal_hash TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS family_order_click_expiry ON family_order_clicks(created_at);
  CREATE INDEX IF NOT EXISTS family_order_click_removal ON family_order_clicks(removal_hash);
  CREATE TABLE IF NOT EXISTS family_order_click_blocks (digest TEXT PRIMARY KEY, created_at TEXT NOT NULL);`);
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)')
    .run('family_funnel_since',new Date().toISOString());
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)')
    .run('family_delivery_since',new Date().toISOString());
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)')
    .run('family_order_clicks_since',new Date().toISOString());
}

export function expireOrderClicks(db,now) {
  db.prepare('DELETE FROM family_order_click_blocks WHERE created_at<=?').run(new Date(now-21*day).toISOString());
  db.prepare('DELETE FROM family_funnel_grants WHERE created_at<=?').run(new Date(now-22*day).toISOString());
  if(db.prepare('SELECT 1 FROM family_order_clients LIMIT 1').get()){
    db.prepare(`DELETE FROM family_order_clients WHERE created_at<=? OR
      (created_at<=? AND NOT EXISTS (SELECT 1 FROM family_web_orders o WHERE o.id=order_id AND o.paid_at IS NOT NULL))`)
      .run(new Date(now-21*day).toISOString(),new Date(now-day).toISOString());
  }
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
    db.prepare('DELETE FROM family_order_clients WHERE removal_hash=?').run(hash);
    db.prepare('DELETE FROM family_funnel_delivery WHERE removal_hash=?').run(hash);
    db.prepare('DELETE FROM family_funnel_grants WHERE removal_hash=?').run(hash);
    db.exec('RELEASE family_order_optout');
    return true;
  }catch(error){
    db.exec('ROLLBACK TO family_order_optout; RELEASE family_order_optout');
    throw error;
  }
}

// A random withdrawal key is independent of the site's anonymous analytics.
// The historical table name stays for older clients. Only v1 records an explicit choice.
export function recordFunnelStart(db,data,at=new Date()) {
  const direct=data?.version===familyDirectVersion,initial=direct?'started':'accepted';
  if(!data || typeof data!=='object' || Array.isArray(data) ||
     Object.keys(data).some(k=>!['key','version','entry','edition','state','source','signals'].includes(k)) ||
     !validKey(data.key) || (!direct && data.version!==familyFunnelVersion) ||
     (direct && (!data.edition || (data.state===initial && !data.source))) ||
     !['hero','nav','example','bottom'].includes(data.entry) ||
     ![initial,'ready','failed','progress'].includes(data.state) ||
     (data.source!==undefined&&(data.state!==initial||!data.edition||!['valid','missing','invalid'].includes(data.source))) ||
     (data.signals!==undefined&&data.state!=='progress') ||
     (data.edition!==undefined&&!['campaign',...Object.keys(familyEditions)].includes(data.edition)))return false;
  const hash=digest(data.key);
  // A delivery receipt can't create a start. No visit, click or client ID.
  if(direct && data.state!==initial && !db.prepare('SELECT 1 FROM family_funnel_grants WHERE removal_hash=? AND version=? AND entry=? AND edition=?')
    .get(hash,data.version,data.entry,data.edition))return false;
  if(data.state==='progress'){
    const flags=['tagged','hit','result','goal'],signals=data.signals;
    if(!data.edition||!Array.isArray(signals)||!signals.length||signals.length>flags.length||
       !signals.every(s=>flags.includes(s))||new Set(signals).size!==signals.length||
       (signals.includes('hit')&&!signals.includes('tagged'))||
       (signals.includes('goal')&&!signals.includes('result')))return false;
    return db.prepare(`UPDATE family_funnel_delivery SET
      tagged=MAX(tagged,?),hit=MAX(hit,?),result=MAX(result,?),goal=MAX(goal,?)
      WHERE removal_hash=? AND (source='valid' OR ?=0) AND EXISTS (
        SELECT 1 FROM family_funnel_grants WHERE removal_hash=? AND version=? AND entry=? AND edition=?)`)
      .run(...flags.map(f=>+signals.includes(f)),hash,+(signals.includes('tagged')||signals.includes('hit')),
        hash,data.version,data.entry,data.edition).changes===1;
  }
  const saved=db.prepare(`INSERT INTO family_funnel_grants(removal_hash,version,entry,edition,created_at,ready,failed)
    SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM family_order_click_blocks WHERE digest=?)
    ON CONFLICT(removal_hash) DO UPDATE SET ready=MAX(ready,excluded.ready),failed=MAX(failed,excluded.failed)
    WHERE entry=excluded.entry AND version=excluded.version AND edition IS excluded.edition`)
    .run(hash,data.version,data.entry,data.edition??null,at.toISOString(),+(data.state==='ready'),+(data.state==='failed'),hash).changes===1;
  if(saved&&data.source)db.prepare('INSERT OR IGNORE INTO family_funnel_delivery(removal_hash,source) VALUES(?,?)')
    .run(hash,data.source);
  if(saved&&direct&&data.state===initial)db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)')
    .run('family_direct_starts_since',at.toISOString());
  return saved;
}
export function linkFunnelClient(db,orderId,grant,edition,at) {
  if(!grant||typeof grant!=='object'||Array.isArray(grant)||!validKey(grant.key)||
     typeof grant.client!=='string'||!/^[1-9][0-9]{0,31}$/.test(grant.client)||
     Object.keys(grant).some(k=>!['key','client'].includes(k)))return false;
  const hash=digest(grant.key);
  return db.prepare(`INSERT OR IGNORE INTO family_order_clients(order_id,removal_hash,client_id,created_at)
    SELECT o.id,g.removal_hash,?,o.created_at FROM family_web_orders o JOIN family_funnel_grants g ON g.removal_hash=?
    WHERE o.id=? AND o.mode='live' AND o.paid_at IS NULL AND o.created_at=? AND g.version IN (?,?)
      AND g.created_at BETWEEN ? AND o.created_at AND g.edition IS ?
      AND NOT EXISTS(SELECT 1 FROM family_order_click_blocks WHERE digest=?)
      AND NOT EXISTS(SELECT 1 FROM family_order_clicks c WHERE c.order_id=o.id AND c.removal_hash!=g.removal_hash)`)
    .run(grant.client,hash,orderId,at.toISOString(),familyFunnelVersion,familyDirectVersion,new Date(+at-30*60000).toISOString(),edition??null,hash).changes===1;
}
