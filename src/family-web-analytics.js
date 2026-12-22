// Separate from public catalog visits, bot accounts and personal subscriptions.
import {recordPriceSignal} from './family-price-experiment.js';
import { db } from './db.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { familyCheckoutMode } from './family-checkout.js';
import { recordFamilyConsent } from './family-web/attribution.mjs';
import { countFamilyLink, editions } from './family-link-stats.js';
import { setupFamilyDetails } from './family-details.js';
import {setupFamilyWidget,familyWidgetReport} from './family-widget.js';

const diagnostics=['notice_shown','notice_declined','notice_saved','notice_failed','prices_error','menu_conflict','menu_error','unpriced','store_error','checkout_error','status_error'];
const actions=['view','quiz','calculated','checkout','waiting','redirect','cancel','error',...diagnostics];
const validId=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const mode=familyCheckoutMode();
if(mode==='live')actions.push('price_assignment_error','paywall_assignment_error');
export const familyWebReportEnabled=()=>!!mode;
const counters={writeFailures:0};
if(mode) {
  db.exec(`CREATE TABLE IF NOT EXISTS family_web_events (
    mode TEXT NOT NULL, visit TEXT NOT NULL, action TEXT NOT NULL, duration_ms INTEGER,
    attempt INTEGER NOT NULL, dropped INTEGER NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(mode,visit,action));
    CREATE TABLE IF NOT EXISTS product_analytics_metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)')
    .run('family_web_since_'+mode,new Date().toISOString());
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)')
    .run('family_site_diagnostics_since_'+mode,new Date().toISOString());
  if(mode==='live')setupFamilyDetails(db);
  if(mode==='test'||mode==='live')setupFamilyWidget(db,mode);
}
export function setFamilyAdvertisingConsent(data) {
  if(mode!=='live' || familyCheckoutMode()!=='live')return false;
  try { return recordFamilyConsent(db,data); }
  catch { counters.writeFailures++; throw Object.assign(Error('Временно не удалось записать выбор'),{status:503}); }
}
export function recordFamilyWebEvent(event) {
  const ago=event?.ago===undefined?0:event.ago;
  if(!Number.isSafeInteger(ago)||ago<0||ago>600000||(ago>0&&!(event.attempt>1)))return false;
  const now=Date.now()-ago;
  if(mode==='live' && mode===familyCheckoutMode() && ['price_seen','price_intent'].includes(event?.action)){
    try {return recordPriceSignal(db,event,now);}
    catch { counters.writeFailures++; throw Object.assign(Error('Временно не удалось записать показ'),{status:503}); }
  }
  if(!mode || mode!==familyCheckoutMode() || !event || typeof event!=='object' ||
     Object.keys(event).some(k=>!['visit','action','duration','attempt','dropped','edition','ago'].includes(k)) ||
     (event.edition!==undefined && (mode!=='live' || !editions.includes(event.edition))))return false;
  const {visit,action,duration,attempt,dropped}=event;
  if(typeof visit!=='string' || !validId.test(visit) || !actions.includes(action) ||
     !Number.isSafeInteger(attempt) || attempt<1 || attempt>18 ||
     !Number.isSafeInteger(dropped) || dropped<0 || dropped>8 ||
     !(duration===null || (action==='calculated' && Number.isSafeInteger(duration) && duration>=0 && duration<=86400000)))return false;
  try {
    db.exec('SAVEPOINT family_event');
    try {
      const {changes}=db.prepare('INSERT OR IGNORE INTO family_web_events VALUES(?,?,?,?,?,?,?)')
        .run(mode,visit,action,duration,attempt,dropped,new Date(now).toISOString());
      if(changes && event.edition)countFamilyLink(db,event.edition,action,now,attempt);
      db.exec('RELEASE family_event');
    } catch (error) {
      db.exec('ROLLBACK TO family_event; RELEASE family_event');
      throw error;
    }
    return true; // An acknowledged retry must not be sent again.
  } catch {
    counters.writeFailures++;
    throw Object.assign(Error('Временно не удалось записать событие'),{status:503});
  }
}

function timing(values) {
  values.sort((a,b)=>a-b);
  const percentile=p=>values[Math.ceil(values.length*p)-1]??null;
  return {samples:values.length,p50:percentile(.5),p95:percentile(.95)};
}
export function familyWebReport(at=new Date().toISOString()) {
  if(!mode || mode!==familyCheckoutMode())return null;
  const trackingSince=db.prepare('SELECT value FROM product_analytics_metadata WHERE key=?').get('family_web_since_'+mode)?.value;
  if(!trackingSince || at<trackingSince)return null;
  const since=db.prepare('SELECT value FROM product_analytics_metadata WHERE key=?').get('family_site_diagnostics_since_'+mode)?.value;
  const diagnosticsSince=since && since<=at ? since : null;
  const events=db.prepare(`SELECT visit,action,duration_ms,attempt,dropped,created_at FROM family_web_events
    WHERE mode=? AND created_at BETWEEN ? AND ?`).all(mode,trackingSince,at);
  const visits=Object.fromEntries(actions.map(k=>[k,!diagnosticsSince && diagnostics.includes(k)?null:0])), losses=new Map(), calculation=[];
  let retries=0;
  for(const row of events){
    if(!actions.includes(row.action))continue;
    if(diagnostics.includes(row.action) && (!diagnosticsSince || row.created_at<diagnosticsSince))continue;
    visits[row.action]++;
    if(row.attempt>1)retries++;
    losses.set(row.visit,Math.max(losses.get(row.visit)||0,row.dropped));
    if(row.action==='calculated' && row.duration_ms!==null)calculation.push(row.duration_ms);
  }
  // These are order counts, independent of client telemetry. No browser key or
  // account identity is read into the web event store, even after redemption.
  const orders=db.prepare(`SELECT o.created_at,o.paid_at,o.claimed_at,m.order_id IS NOT NULL AS in_max FROM family_web_orders o
    LEFT JOIN family_web_max_orders m ON m.order_id=o.id
    LEFT JOIN users u ON o.user_id=u.id WHERE o.mode=? AND o.created_at BETWEEN ? AND ? AND o.browser_hash NOT LIKE 'bot:%'
    AND ((o.user_id IS NULL AND o.claimed_at IS NULL) OR (${analyticsUserCondition})
      OR (m.owner_hash IS NOT NULL AND m.internal=0))`)
    .all(mode,trackingSince,at,...analyticsExcludedIds);
  const paid=orders.filter(o=>o.paid_at && o.paid_at>=o.created_at && o.paid_at<=at);
  const claimed=paid.filter(o=>o.claimed_at && o.claimed_at>=o.paid_at && o.claimed_at<=at);
  const byPlatform=inMax=>({created:orders.filter(o=>o.in_max===inMax).length,
    paid:paid.filter(o=>o.in_max===inMax).length,claimed:claimed.filter(o=>o.in_max===inMax).length});
  const botSince=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_bot_estimate_since'").get()?.value;
  let botOrders;
  if(botSince&&botSince<=at){
    const rows=db.prepare(`SELECT m.order_id IS NOT NULL AS in_max, o.paid_at, o.claimed_at
      FROM family_web_orders o LEFT JOIN family_web_max_orders m ON m.order_id=o.id
      LEFT JOIN users u ON u.id=o.user_id
      WHERE o.mode=? AND o.browser_hash LIKE 'bot:%' AND o.created_at BETWEEN ? AND ?
      AND ((${analyticsUserCondition}) OR (m.owner_hash IS NOT NULL AND m.internal=0))`)
      .all(mode,botSince,at,...analyticsExcludedIds);
    const count=platform=>{
      const created=rows.filter(o=>o.in_max===platform);
      const paid=created.filter(o=>o.paid_at&&o.paid_at<=at);
      return {created:created.length,paid:paid.length,claimed:paid.filter(o=>o.claimed_at&&o.claimed_at<=at).length};
    };
    botOrders={since:botSince,telegram:count(0),...(mode==='live'?{max:count(1)}:{})};
  }
  return {trackingSince,diagnosticsSince,...(botOrders?{botOrders}:{}),preview:mode==='preview'?1:0,...(mode==='live'?{live:1}:{}),visits,calculation:timing(calculation),
    created:orders.length,paid:paid.length,claimed:claimed.length,telegram:byPlatform(0),max:byPlatform(1),
    ...(mode==='test'||mode==='live'?{widget:familyWidgetReport(db,at,mode)}:{}),
    confirmation:timing(paid.map(o=>Date.parse(o.paid_at)-Date.parse(o.created_at))),
    retries,dropped:[...losses.values()].reduce((a,b)=>a+b,0),writeFailures:counters.writeFailures};
}
