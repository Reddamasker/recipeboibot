// First-party counts for a few public link variants. No visit-to-order relation here.
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { familyEditions } from './family-web/direct.mjs';

export const editions=[...Object.keys(familyEditions),'campaign'];
const actions=['view','quiz','calculated','checkout','cancel','error'];
const day=86400000;
export const moscowDay=t=>new Date(t+10800000).toISOString().slice(0,10);

export function setupFamilyLinks(db,now=Date.now()) {
  db.exec(`CREATE TABLE IF NOT EXISTS family_link_days(
    day TEXT NOT NULL, edition TEXT NOT NULL, action TEXT NOT NULL, n INTEGER NOT NULL,
    PRIMARY KEY(day,edition,action));
    CREATE TABLE IF NOT EXISTS family_order_editions(
    order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
    edition TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS family_edition_expiry ON family_order_editions(created_at);`);
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)')
    .run('family_link_stats_since',new Date(now).toISOString());
  const cleanup=()=>{
    try { db.prepare('DELETE FROM family_order_editions WHERE created_at<=?').run(new Date(Date.now()-30*day).toISOString()); }
    catch { console.warn('family_edition_cleanup_failed'); }
  };
  cleanup();
  setInterval(cleanup,3600000).unref();
}

// Called inside the same savepoint as the first successful event delivery.
export function countFamilyLink(db,edition,action,now) {
  if(!editions.includes(edition) || !actions.includes(action))return;
  db.prepare(`INSERT INTO family_link_days VALUES(?,?,?,1)
    ON CONFLICT(day,edition,action) DO UPDATE SET n=n+1`).run(moscowDay(now),edition,action);
}

export function recordOrderEdition(db,id,edition,at) {
  if(!editions.includes(edition))return;
  db.prepare('INSERT OR IGNORE INTO family_order_editions VALUES(?,?,?)').run(id,edition,at.toISOString());
}

const blank=()=>({view:0,quiz:0,calculated:0,checkout:0,cancel:0,error:0,orders:0,paid:0,claimed:0,kopecks:0});
export function familyPeriod(period,now) {
  // At most 30 Moscow calendar days, so every retained order has full coverage.
  const to=moscowDay(now);
  const from=period==='today'?to:[moscowDay(now-29*day),'2026-12-19'].sort().at(-1);
  return {from,to};
}

export function familyLinkReport(db,period,now=Date.now()) {
  const {from,to}=familyPeriod(period,now);
  const start=new Date(from+'T00:00:00+03:00').toISOString(),at=new Date(now).toISOString();
  const since=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_link_stats_since'").get()?.value;
  if(!since || since>at || from>to)return null;
  const site=blank(),tagged=blank(),byEdition=Object.fromEntries(editions.map(k=>[k,blank()]));
  for(const row of db.prepare(`SELECT action,COUNT(*) n FROM family_web_events
    WHERE mode='live' AND created_at BETWEEN ? AND ? GROUP BY action`).all(start,at)){
    if(actions.includes(row.action))site[row.action]=row.n;
  }
  for(const r of db.prepare(`SELECT edition,action,SUM(n) n FROM family_link_days
    WHERE day BETWEEN ? AND ? GROUP BY edition,action`).all(from,to)){
    if(!editions.includes(r.edition)||!actions.includes(r.action))continue;
    byEdition[r.edition][r.action]=r.n;
    tagged[r.action]+=r.n;
  }
  // Aggregate orders independently. Events never carry invoice, account or browser keys.
  const orders=db.prepare(`SELECT e.edition,COUNT(*) orders,
      COUNT(CASE WHEN o.paid_at BETWEEN o.created_at AND ? THEN 1 END) paid,
      COUNT(CASE WHEN o.paid_at BETWEEN o.created_at AND ? AND o.claimed_at BETWEEN o.paid_at AND ? THEN 1 END) claimed,
      COALESCE(SUM(CASE WHEN o.paid_at BETWEEN o.created_at AND ? THEN o.amount_kopeks END),0) kopecks
    FROM family_web_orders o LEFT JOIN family_order_editions e ON e.order_id=o.id
    LEFT JOIN family_web_max_orders m ON m.order_id=o.id LEFT JOIN users u ON u.id=o.user_id
    WHERE o.mode='live' AND o.created_at BETWEEN ? AND ?
    AND ((o.user_id IS NULL AND o.claimed_at IS NULL) OR (${analyticsUserCondition})
      OR (m.owner_hash IS NOT NULL AND m.internal=0)) GROUP BY e.edition`)
    .all(at,at,at,at,start,at,...analyticsExcludedIds);
  for(const row of orders)for(const k of ['orders','paid','claimed','kopecks']){
    site[k]+=row[k];
    if(editions.includes(row.edition)){
      tagged[k]+=row[k];
      byEdition[row.edition][k]+=row[k];
    }
  }
  return {from,to,at,since,site,tagged,byEdition};
}
