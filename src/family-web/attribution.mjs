import {setupOrderClicks,expireOrderClicks} from './order-clicks.mjs';
import {createHash} from 'node:crypto';
import {familyAdsVersion,familyBehaviorVersion,familyClick} from './direct.mjs';

const day=86_400_000;
const validVisit=v=>typeof v==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const digest=v=>createHash('sha256').update('family-opt-out:'+v).digest('hex');
export function setupFamilyAttribution(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS family_web_attribution (
    visit TEXT PRIMARY KEY, yclid TEXT NOT NULL, campaign_id TEXT NOT NULL, ad_id TEXT,
    consent_version TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS family_attribution_expiry ON family_web_attribution(created_at);
  CREATE TABLE IF NOT EXISTS family_order_attribution (
    order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
    visit TEXT NOT NULL REFERENCES family_web_attribution(visit) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS family_order_visit ON family_order_attribution(visit);
  CREATE TABLE IF NOT EXISTS family_behavior_consent (
    visit TEXT PRIMARY KEY, version TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS family_behavior_expiry ON family_behavior_consent(created_at);
  CREATE TABLE IF NOT EXISTS family_ads_withdrawn (
    digest TEXT PRIMARY KEY, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS product_analytics_metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)')
    .run('family_web_attribution_since',new Date().toISOString());
  setupOrderClicks(db);
  const removeOld=()=>{try{expireFamilyAttribution(db);}catch{/* Next pass retries. */}};
  removeOld();
  setInterval(removeOld,60*60*1000).unref();
}
export function expireFamilyAttribution(db, at=Date.now()) {
  expireOrderClicks(db,at);
  db.prepare('DELETE FROM family_behavior_consent WHERE created_at<=?').run(new Date(at-30*day).toISOString());
  db.prepare('DELETE FROM family_web_attribution WHERE created_at<=?').run(new Date(at-30*day).toISOString());
  db.prepare('DELETE FROM family_ads_withdrawn WHERE created_at<=?').run(new Date(at-day).toISOString());
}
export function recordFamilyConsent(db, data, at=new Date()) {
  const {visit,version,allow,click,behavior}=data;
  if(!validVisit(visit) || version!==familyAdsVersion || typeof allow!=='boolean' ||
    (behavior!==undefined&&(!allow||behavior!==familyBehaviorVersion))||
    Object.keys(data).some(k=>!['visit','version','allow','click','behavior'].includes(k)))return false;
  const now=at.toISOString(),key=digest(visit);
  if(!allow) {
    // A delayed consent retry cannot restore the link after withdrawal.
    db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare('INSERT OR IGNORE INTO family_ads_withdrawn VALUES(?,?)').run(key,now);
      db.prepare('DELETE FROM family_behavior_consent WHERE visit=?').run(visit);
      db.prepare('DELETE FROM family_web_attribution WHERE visit=?').run(visit);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return true;
  }
  const saveBehavior=()=>{
    db.prepare(`INSERT OR IGNORE INTO family_behavior_consent(visit,version,created_at)
      SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM family_ads_withdrawn WHERE digest=?)`).run(visit,behavior,now,key);
    return db.prepare('SELECT version FROM family_behavior_consent WHERE visit=?').get(visit)?.version===behavior;
  };
  if(behavior&&click===undefined)return saveBehavior();
  if(!click || typeof click!=='object' || Array.isArray(click) || Object.values(click).some(v=>typeof v!=='string'))return false;
  const valid=familyClick(new URLSearchParams(click));
  if(!valid || Object.keys(click).some(k=>!Object.hasOwn(valid,k)))return false;
  db.prepare(`INSERT OR IGNORE INTO family_web_attribution
    (visit,yclid,campaign_id,ad_id,consent_version,created_at)
    SELECT ?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM family_ads_withdrawn WHERE digest=?)`)
    .run(visit,valid.yclid,valid.campaign_id,valid.ad_id??null,version,now,key);
  const row=db.prepare('SELECT yclid,campaign_id,ad_id FROM family_web_attribution WHERE visit=?').get(visit);
  return row?.yclid===valid.yclid && row.campaign_id===valid.campaign_id && row.ad_id===(valid.ad_id??null)&&(!behavior||saveBehavior());
}
export function linkFamilyVisit(db,orderId,visit,at) {
  if(!validVisit(visit))return;
  // Only for a newly created order. Requests replaying a browser key cannot
  // reassign an order, including once a visitor has withdrawn consent.
  db.prepare(`INSERT OR IGNORE INTO family_order_attribution (order_id,visit)
    SELECT ?,visit FROM family_web_attribution WHERE visit=? AND consent_version=? AND created_at BETWEEN ? AND ?`)
    .run(orderId,visit,familyAdsVersion,new Date(+at-30*60*1000).toISOString(),at.toISOString());
}
