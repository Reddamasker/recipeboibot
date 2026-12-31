// First-party counts for a few public link variants. No visit-to-order relation here.
import {setupFamilyPriceTest,purgeFamilyPriceTest,familyPriceReport} from './family-price-experiment.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { orderClickBasis } from './family-web/order-clicks.mjs';
import { familyEditions, familySearchId, familyDirectVersion, familyFunnelVersion } from './family-web/direct.mjs';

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
  setupFamilyPriceTest(db,now);
  const cleanup=()=>{
    try { purgeFamilyPriceTest(db,new Date(Date.now()-30*day).toISOString()); }
    catch { console.warn('family_price_cleanup_failed'); }
    try { db.prepare('DELETE FROM family_order_editions WHERE created_at<=?').run(new Date(Date.now()-30*day).toISOString()); }
    catch { console.warn('family_edition_cleanup_failed'); }
  };
  cleanup();
  setInterval(cleanup,3600000).unref();
}

// Called inside the same savepoint as the first successful event delivery.
export function countFamilyLink(db,edition,action,now,attempt=1) {
  if(!editions.includes(edition) || !actions.includes(action))return;
  const inc=db.prepare(`INSERT INTO family_link_days VALUES(?,?,?,1)
    ON CONFLICT(day,edition,action) DO UPDATE SET n=n+1`);
  inc.run(moscowDay(now),edition,action);
  if(action==='calculated'&&attempt>1)inc.run(moscowDay(now),edition,'retried_result');
}

function deliveryReport(db,start,end,from,to) {
  const since=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_delivery_since'").get()?.value;
  if(!since||since>end)return null;
  const rows=Object.fromEntries(['all',...editions].map(k=>[k,{
    valid:0,missing:0,invalid:0,tagged:0,hit:0,result:0,goal:0,retried:0
  }]));
  const add=({edition,...values})=>{
    if(!editions.includes(edition))return;
    for(const [key,n] of Object.entries(values)){
      rows.all[key]+=n;
      rows[edition][key]+=n;
    }
  };
  for(const row of db.prepare(`SELECT g.edition,SUM(d.source='valid') valid,SUM(d.source='missing') missing,
    SUM(d.source='invalid') invalid,SUM(d.tagged) tagged,SUM(d.hit) hit,SUM(d.result) result,SUM(d.goal) goal
    FROM family_funnel_grants g JOIN family_funnel_delivery d USING(removal_hash)
    WHERE g.created_at BETWEEN ? AND ? GROUP BY g.edition`).all(start>since?start:since,end))add(row);
  for(const row of db.prepare(`SELECT edition,SUM(n) retried FROM family_link_days WHERE day BETWEEN ? AND ?
    AND action='retried_result' GROUP BY edition`).all(from,to))add(row);
  return {since,...rows};
}

export function recordOrderEdition(db,id,edition,at) {
  if(!editions.includes(edition))return;
  db.prepare('INSERT OR IGNORE INTO family_order_editions VALUES(?,?,?)').run(id,edition,at.toISOString());
}

const blank=()=>({view:0,quiz:0,calculated:0,checkout:0,cancel:0,error:0,orders:0,paid:0,claimed:0,kopecks:0});
const midnight=date=>Date.parse(date+'T00:00:00+03:00');
const validDay=date=>/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(midnight(date)) && moscowDay(midnight(date))===date;
export function familyPeriod(params,now=Date.now()) {
  // Only the last 30 Moscow calendar days have full order attribution coverage.
  if(typeof params==='string')params=new URLSearchParams({period:params});
  const max=moscowDay(now),min=[moscowDay(now-29*day),'2026-12-19'].sort().at(-1);
  const period=params.get('period')??'run';
  const from=period==='custom'?params.get('from'):period==='today'?max:min;
  const to=period==='custom'?params.get('to'):max;
  if(!['run','today','custom'].includes(period) || ['period','from','to'].some(k=>params.getAll(k).length>1)
    || (period!=='custom' && (params.has('from')||params.has('to')))
    || (period==='custom' && (!validDay(from)||!validDay(to)||from<min||from>to||to>max))){
    throw Object.assign(Error('Выберите даты от запуска кампании в пределах последних 30 дней по Москве.'),{status:400});
  }
  const start=new Date(midnight(from)).toISOString();
  const end=new Date(Math.min(now,midnight(to)+day-1)).toISOString();
  return {from,to,min,max,start,end};
}

// The source breakdown stays anonymous. Never attach a link edition or an ad ID
// to an individual shopping choice. This experiment covers the whole site.
export function familyShopReport(db,start,end,at){
  const since=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_hero_shop_since'").get()?.value;
  if(!since||since>end)return null;
  const blank=()=>({seen:0,mature:0,picked:0,quiz:0,calculated:0,errors:0});
  const result={since,control:blank(),picker:blank()};
  // Date filters select visits by entry. Follow each one across midnight for
  // ten minutes. Reloaded pages and delayed deliveries cannot inflate counts.
  const rows=db.prepare(`WITH visits AS (
    SELECT v.visit, v.created_at entered, strftime('%Y-%m-%dT%H:%M:%fZ',v.created_at,'+10 minutes') until
    FROM family_web_events v WHERE v.mode='live' AND v.action='view' AND v.created_at BETWEEN ? AND ?
    AND NOT EXISTS (SELECT 1 FROM family_order_attribution a JOIN family_web_orders o ON o.id=a.order_id
      LEFT JOIN family_web_max_orders m ON m.order_id=o.id LEFT JOIN users u ON u.id=o.user_id
      WHERE a.visit=v.visit AND o.mode='live' AND NOT COALESCE((o.user_id IS NULL AND o.claimed_at IS NULL)
        OR (${analyticsUserCondition}) OR (m.owner_hash IS NOT NULL AND m.internal=0),0))
  ), exposures AS (
    SELECT v.visit,v.entered,v.until,
      MAX(s.answer='"shop_control"') control,MAX(s.answer='"shop_picker"') picker,
      MAX(s.answer='"shop_choice"') picked,MAX(s.answer='"sample_error"') failed
    FROM visits v JOIN family_quiz_steps s ON s.visit=v.visit AND s.kind='landing'
      AND s.created_at<v.until AND s.created_at<=?
    WHERE s.answer IN ('"shop_control"','"shop_picker"','"shop_choice"','"sample_error"')
    GROUP BY v.visit
  )
  SELECT x.picker,x.picked,x.until<=? mature,
    MAX(e.action='quiz') quiz,MAX(e.action='calculated') calculated,
    MAX(x.failed OR e.action IN ('error','prices_error','menu_error','store_error')) errors
  FROM exposures x JOIN family_web_events e ON e.visit=x.visit AND e.mode='live'
    AND e.created_at>=x.entered AND e.created_at<x.until AND e.created_at<=?
  WHERE x.control+x.picker=1 GROUP BY x.visit`).iterate(start<since?since:start,end,...analyticsExcludedIds,at,at,at);
  for(const row of rows){
    const bucket=row.picker?result.picker:result.control;
    bucket.seen++;
    if(!row.mature)continue;
    bucket.mature++;
    if(row.picker)bucket.picked+=row.picked;
    for(const key of ['quiz','calculated','errors'])bucket[key]+=row[key];
  }
  return result;
}

// A checkout-capable render marks support for these measurements. Older
// clients and results with no payable offer do not belong in the denominator.
function payControlsReport(db,start,end,at){
  const since=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_pay_controls_since'").get()?.value;
  if(!since||since>end)return null;
  const empty=()=>({ready:0,termsSeen:0,paySeen:0,blocked:0,accepted:0,submitted:0,acceptedAfter:0,submittedAfter:0});
  const result={since,all:empty(),budget:empty(),list:empty()};
  const wallSince=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_paywall_v1_since'").get()?.value;
  if(wallSince&&wallSince<=end)for(const arm of ['shopping','calendar'])result[arm]={since:wallSince,all:empty(),budget:empty(),list:empty()};
  const rows=db.prepare(`WITH ready AS (
    SELECT visit,MIN(seq) first_seq,MIN(created_at) first_at FROM family_quiz_steps
    WHERE step=7 AND kind='pay_ready' AND created_at BETWEEN ? AND ? GROUP BY visit
    HAVING MIN(created_at) BETWEEN ? AND ?
  )
  SELECT a.ad_id ad,MAX(CASE WHEN s.seq=r.first_seq THEN s.answer END) screen,
    MAX(s.kind='terms_seen') termsSeen, MAX(s.kind='pay_seen') paySeen,
    MIN(CASE WHEN s.kind='pay_blocked' THEN s.seq END) blockedAt,
    MAX(CASE WHEN s.kind='terms_on' THEN s.seq END) acceptedAt,
    MAX(CASE WHEN s.kind='submit' THEN s.seq END) submittedAt
  FROM ready r JOIN family_quiz_steps s ON s.visit=r.visit AND s.step=7 AND s.seq>=r.first_seq AND s.created_at<=?
  LEFT JOIN family_web_attribution a ON a.visit=r.visit AND a.campaign_id=?
  WHERE NOT EXISTS (SELECT 1 FROM family_order_attribution link JOIN family_web_orders o ON o.id=link.order_id
    LEFT JOIN family_web_max_orders m ON m.order_id=o.id LEFT JOIN users u ON u.id=o.user_id
    WHERE link.visit=r.visit AND o.mode='live' AND NOT COALESCE((o.user_id IS NULL AND o.claimed_at IS NULL)
      OR (${analyticsUserCondition}) OR (m.owner_hash IS NOT NULL AND m.internal=0),0))
  GROUP BY r.visit`).iterate(since,at,start,end,at,familySearchId,...analyticsExcludedIds);
  for(const row of rows){
    const edition=Object.keys(familyEditions).find(k=>familyEditions[k]===row.ad);
    const arm=row.screen==='"shopping"'?result.shopping:row.screen==='"calendar"'?result.calendar:null;
    const entries=edition?[result.all,result[edition]]:[result.all];
    if(arm)entries.push(arm.all,...(edition?[arm[edition]]:[]));
    for(const entry of entries){
      entry.ready++;
      entry.termsSeen+=row.termsSeen;
      entry.paySeen+=row.paySeen;
      if(row.acceptedAt!=null)entry.accepted++;
      if(row.submittedAt!=null)entry.submitted++;
      if(row.blockedAt!=null){
        entry.blocked++;
        if(row.acceptedAt>row.blockedAt)entry.acceptedAfter++;
        if(row.submittedAt>row.blockedAt)entry.submittedAfter++;
      }
    }
  }
  return result;
}

export function familyLinkReport(db,params,now=Date.now()) {
  const {from,to,min,max,start,end}=familyPeriod(params,now);
  const at=new Date(now).toISOString();
  const since=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_link_stats_since'").get()?.value;
  if(!since || since>end || from>to)return null;
  const site=blank(),tagged=blank(),byEdition=Object.fromEntries(editions.map(k=>[k,blank()]));
  for(const row of db.prepare(`SELECT action,COUNT(*) n FROM family_web_events
    WHERE mode='live' AND created_at BETWEEN ? AND ? GROUP BY action`).all(start,end)){
    if(actions.includes(row.action))site[row.action]=row.n;
  }
  for(const r of db.prepare(`SELECT edition,action,SUM(n) n FROM family_link_days
    WHERE day BETWEEN ? AND ? GROUP BY edition,action`).all(from,to)){
    if(!editions.includes(r.edition)||!actions.includes(r.action))continue;
    byEdition[r.edition][r.action]=r.n;
    tagged[r.action]+=r.n;
  }
  // Select orders by creation date. Payment and fulfilment reflect their current status.
  const orders=db.prepare(`SELECT e.edition,COUNT(*) orders,
      COUNT(CASE WHEN o.paid_at BETWEEN o.created_at AND ? THEN 1 END) paid,
      COUNT(CASE WHEN o.paid_at BETWEEN o.created_at AND ? AND o.claimed_at BETWEEN o.paid_at AND ? THEN 1 END) claimed,
      COALESCE(SUM(CASE WHEN o.paid_at BETWEEN o.created_at AND ? THEN o.amount_kopeks END),0) kopecks
    FROM family_web_orders o LEFT JOIN family_order_editions e ON e.order_id=o.id
    LEFT JOIN family_web_max_orders m ON m.order_id=o.id LEFT JOIN users u ON u.id=o.user_id
    WHERE o.mode='live' AND o.created_at BETWEEN ? AND ? AND o.browser_hash NOT LIKE 'bot:%'
    AND ((o.user_id IS NULL AND o.claimed_at IS NULL) OR (${analyticsUserCondition})
      OR (m.owner_hash IS NOT NULL AND m.internal=0)) GROUP BY e.edition`)
    .all(at,at,at,at,start,end,...analyticsExcludedIds);
  for(const row of orders)for(const k of ['orders','paid','claimed','kopecks']){
    site[k]+=row[k];
    if(editions.includes(row.edition)){
      tagged[k]+=row[k];
      byEdition[row.edition][k]+=row[k];
    }
  }
  const sourceSince=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_order_clicks_since'").get()?.value;
  let orderClicks=null;
  if(sourceSince && sourceSince<=end){
    orderClicks={since:sourceSince,...Object.fromEntries(['all',...editions].map(k=>[k,{orders:0,paid:0}]))};
    const links=db.prepare(`SELECT e.edition,COUNT(*) orders,
        COUNT(CASE WHEN o.paid_at BETWEEN o.created_at AND ? THEN 1 END) paid
      FROM family_order_clicks c JOIN family_web_orders o ON o.id=c.order_id
      JOIN family_order_editions e ON e.order_id=o.id
      LEFT JOIN family_web_max_orders m ON m.order_id=o.id LEFT JOIN users u ON u.id=o.user_id
      WHERE c.basis=? AND c.campaign_id=? AND o.mode='live' AND o.created_at BETWEEN ? AND ?
        AND ((o.user_id IS NULL AND o.claimed_at IS NULL) OR (${analyticsUserCondition})
          OR (m.owner_hash IS NOT NULL AND m.internal=0)) GROUP BY e.edition`)
      .all(at,orderClickBasis,familySearchId,start,end,...analyticsExcludedIds);
    for(const row of links)if(editions.includes(row.edition))for(const k of ['orders','paid']){
      orderClicks.all[k]+=row[k];
      orderClicks[row.edition][k]+=row[k];
    }
  }
  const funnelSince=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_funnel_since'").get()?.value;
  let funnel=null;
  if(funnelSince && funnelSince<=end){
    const directSince=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_direct_starts_since'").get()?.value;
    const hasDirect=directSince&&directSince<=end;
    const summary=()=>({grants:0,ready:0,failed:0,clients:0,paid:0,...(hasDirect?{direct:0}:{})});
    funnel={since:funnelSince,...(hasDirect?{directSince}:{}),...Object.fromEntries(['site','all',...editions].map(k=>[k,summary()]))};
    const add=(r,keys)=>{
      for(const row of [funnel.site,...(editions.includes(r.edition)?[funnel.all,funnel[r.edition]]:[])])
        for(const k of keys)row[k]+=r[k];
    };
    for(const r of db.prepare(`SELECT edition,SUM(version=?) grants,SUM(version=?) direct,SUM(ready) ready,
      SUM(CASE WHEN failed=1 AND ready=0 THEN 1 ELSE 0 END) failed FROM family_funnel_grants
      WHERE created_at BETWEEN ? AND ? GROUP BY edition`).all(familyFunnelVersion,familyDirectVersion,start,end))add(r,['grants','ready','failed',...(funnel.directSince?['direct']:[])]);
    for(const r of db.prepare(`SELECT g.edition,COUNT(*) clients,
      COUNT(CASE WHEN o.paid_at BETWEEN o.created_at AND ? THEN 1 END) paid
      FROM family_order_clients c JOIN family_funnel_grants g ON c.removal_hash=g.removal_hash
      JOIN family_web_orders o ON c.order_id=o.id
      LEFT JOIN family_web_max_orders m ON m.order_id=o.id LEFT JOIN users u ON o.user_id=u.id
      WHERE o.mode='live' AND o.created_at BETWEEN ? AND ? AND o.browser_hash NOT LIKE 'bot:%'
      AND ((o.user_id IS NULL AND o.claimed_at IS NULL) OR (${analyticsUserCondition})
        OR (m.owner_hash IS NOT NULL AND m.internal=0)) GROUP BY g.edition`)
        .all(at,start,end,...analyticsExcludedIds))add(r,['clients','paid']);
  }
  return {from,to,min,max,at,since,site,tagged,byEdition,orderClicks,funnel,delivery:deliveryReport(db,start,end,from,to),
    payControls:payControlsReport(db,start,end,at),
    shopTest:familyShopReport(db,start,end,at),priceTest:familyPriceReport(db,start,end,at),
    paywallTest:familyPriceReport(db,start,end,at,true)};
}
