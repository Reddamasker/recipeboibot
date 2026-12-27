// Delivery evidence is separate from billing, entitlements and product analytics.
// A lost receipt may leave a case unconfirmed. It must never prevent access.
import {createHash,randomBytes} from 'node:crypto';
import {analyticsUserCondition,analyticsExcludedIds} from './analytics-exclusions.js';

const minute=60000, day=86400000;
export const fulfillmentKey=id=>createHash('sha256').update('family-report/order/'+id).digest('hex').slice(0,16);
const stamp=n=>new Date(n).toISOString();
const validTime=s=>typeof s==='string' && Number.isFinite(Date.parse(s)) && stamp(s)===s;
const hasStore=db=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='family_delivery_worker'").get();
const worker=db=>hasStore(db)?db.prepare('SELECT * FROM family_delivery_worker WHERE singleton=1').get():null;
const first=(a,b)=>a&&b?(a<b?a:b):a||b||null;
const safely=(fn,fallback=null)=>{try{return fn();}catch{return fallback;}};

export function setupFulfillment(db,primary,now=Date.now()){
  db.exec(`CREATE TABLE IF NOT EXISTS family_delivery_worker(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), is_primary INTEGER NOT NULL,
    since_at TEXT NOT NULL, success_at TEXT, incomplete INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS family_delivery_orders(
      key TEXT PRIMARY KEY, local_order TEXT UNIQUE, user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      platform TEXT NOT NULL, source TEXT NOT NULL, paid_at TEXT NOT NULL, claimed_at TEXT, expires_at TEXT NOT NULL,
      requested_at TEXT, visible_at TEXT, error_at TEXT, complaint_at TEXT, lost_at TEXT,
      remote_unknown INTEGER NOT NULL DEFAULT 0, checked_at TEXT, detected_at TEXT, manual_at TEXT);
    CREATE INDEX IF NOT EXISTS family_delivery_user ON family_delivery_orders(user_id,expires_at);
    CREATE INDEX IF NOT EXISTS family_delivery_payment ON family_delivery_orders(paid_at);
    CREATE TABLE IF NOT EXISTS family_delivery_steps(
      key TEXT PRIMARY KEY, issued_at TEXT, redirect_at TEXT, chat_at TEXT, chat_failed_at TEXT, restored_at TEXT);
    CREATE TABLE IF NOT EXISTS family_delivery_reads(
      key TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      marker TEXT UNIQUE NOT NULL, requested_at TEXT NOT NULL, expires_at TEXT NOT NULL, visible_at TEXT);
    CREATE TABLE IF NOT EXISTS family_delivery_site_issues(
      key TEXT PRIMARY KEY, happened_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS family_delivery_issues(
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, happened_at TEXT NOT NULL,
      PRIMARY KEY(user_id,kind));`);
  if(primary)db.exec('CREATE INDEX IF NOT EXISTS family_web_orders_paid ON family_web_orders(paid_at)');
  db.prepare('INSERT OR IGNORE INTO family_delivery_worker(singleton,is_primary,since_at) VALUES(1,?,?)').run(+primary,stamp(now));
}

// Only timestamps and the report pseudonym. The redirect is an intent, not a chat receipt.
const stageNames={issued:'issued_at',redirect:'redirect_at',chat:'chat_at',chatFailed:'chat_failed_at',restored:'restored_at'};
export function recordDeliveryStep(db,key,stage,at=new Date().toISOString()){
  if(!Object.hasOwn(stageNames,stage)||!/^[a-f0-9]{16}$/.test(key)||!validTime(at))return false;
  const col=stageNames[stage];
  return safely(()=>!!db.prepare(`INSERT INTO family_delivery_steps(key,${col}) VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET ${col}=excluded.${col} WHERE ${col} IS NULL`).run(key,at).changes,false);
}
export function recordFamilyChat(db,access,accepted,now=Date.now(),liveClaim=false){
  if(access?.id && (access.paidAt||liveClaim) && !access.ownerGrant)
    return recordDeliveryStep(db,fulfillmentKey(access.id),accepted?'chat':'chatFailed',stamp(now));
  return false;
}
function stages(db,key){
  return db.prepare('SELECT * FROM family_delivery_steps WHERE key=?').get(key)||{};
}

// Issue only on a successful, authorized GET of the paid calendar, not a status
// check, a payment callback, a claim or a background price lookup.
export function issueFulfillment(db,userId,access,now=Date.now()){
  if(!access?.id||access.ownerGrant||!validTime(access.paidAt)||!validTime(access.expiresAt)||
      Date.parse(access.expiresAt)<=now)return null;
  return safely(()=>{
    const key=fulfillmentKey(access.id);
    const user=db.prepare(`SELECT 1 FROM users u WHERE u.id=? AND ${analyticsUserCondition}`).get(userId,...analyticsExcludedIds);
    if(!user)return null;
    // The issuing server only sets paidAt on verified live orders. The
    // unguessable marker has no authorization or payment functionality.
    const row=db.prepare(`INSERT INTO family_delivery_reads(key,user_id,marker,requested_at,expires_at)
      VALUES(?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET expires_at=excluded.expires_at
      WHERE user_id=excluded.user_id RETURNING marker`).get(key,userId,randomBytes(24).toString('hex'),stamp(now),access.expiresAt);
    return row?.marker??null;
  });
}
export function recordFulfillmentWeek(db,userId,marker,at){
  if(!userId||typeof marker!=='string'||!/^[a-f0-9]{48}$/.test(marker)||!validTime(at))return false;
  return safely(()=>!!db.prepare(`UPDATE family_delivery_reads SET visible_at=?
    WHERE user_id=? AND marker=? AND requested_at<=? AND expires_at>?
    AND (visible_at IS NULL OR visible_at>?)`).run(at,userId,marker,at,at,at).changes,false);
}

const issues={complaint:'complaint_at',error:'error_at',lost:'lost_at'};
export function markFulfillmentIssue(db,userId,kind,now=Date.now()){
  if(!userId||!Object.hasOwn(issues,kind))return false;
  return safely(()=>{
    if(!hasStore(db))return false;
    const at=stamp(now);
    db.prepare(`INSERT INTO family_delivery_issues(user_id,kind,happened_at) VALUES(?,?,?)
      ON CONFLICT(user_id,kind) DO UPDATE SET happened_at=excluded.happened_at`).run(userId,kind,at);
    attachIssues(db,userId);
    return true;
  },false);
}
export function markFulfillmentComplaint(db,userId,now=Date.now(),orderKey){
  // Unbound complaints can precede the first scan. Once a ticket is tied to
  // a purchase, never fall back to another currently active order of this user.
  if(orderKey==null)return markFulfillmentIssue(db,userId,'complaint',now);
  if(!userId||!/^[a-f0-9]{16}$/.test(orderKey))return false;
  return safely(()=>{
    const at=stamp(now);
    return !!db.prepare(`UPDATE family_delivery_orders SET complaint_at=coalesce(complaint_at,?)
      WHERE key=? AND user_id=? AND claimed_at<=? AND expires_at>?`).run(at,orderKey,userId,at,at).changes;
  },false);
}

// The site caller has already authenticated this UUID with the separate
// checkout key. No unverified user-supplied ticket code is accepted here.
export function markFulfillmentSiteComplaint(db,orderRef,now=Date.now()){
  if(typeof orderRef!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(orderRef))return false;
  return safely(()=>{
    if(!worker(db)?.is_primary)return false;
    const key=fulfillmentKey(orderRef),at=stamp(now);
    db.prepare('INSERT OR IGNORE INTO family_delivery_site_issues VALUES(?,?)').run(key,at);
    db.prepare('UPDATE family_delivery_orders SET complaint_at=coalesce(complaint_at,?) WHERE local_order=?')
      .run(at,orderRef);
    return true;
  },false);
}

function attachIssues(db,userId){
  // Never infer an order from a name, chat time, or a previous paid order.
  for(const row of db.prepare('SELECT kind,happened_at FROM family_delivery_issues WHERE user_id=?').all(userId)){
    const col=issues[row.kind];
    if(!col)continue;
    const matches=db.prepare(`SELECT key FROM family_delivery_orders WHERE user_id=?
      AND claimed_at<=? AND expires_at>? LIMIT 2`).all(userId,row.happened_at,row.happened_at);
    if(matches.length!==1)continue;
    db.prepare(`UPDATE family_delivery_orders SET ${col}=coalesce(${col},?) WHERE key=?`).run(row.happened_at,matches[0].key);
    db.prepare('DELETE FROM family_delivery_issues WHERE user_id=? AND kind=?').run(userId,row.kind);
  }
}

export function upsertFulfillment(db,order,userId,localOrder=null){
  const {key,platform,source,paidAt,claimedAt,expiresAt}=order;
  return !!db.prepare(`INSERT INTO family_delivery_orders
    (key,local_order,user_id,platform,source,paid_at,claimed_at,expires_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET user_id=excluded.user_id,claimed_at=excluded.claimed_at,
      expires_at=excluded.expires_at
    WHERE local_order IS excluded.local_order AND paid_at=excluded.paid_at
      AND platform=excluded.platform AND source=excluded.source
      AND (user_id IS NULL OR user_id=excluded.user_id OR excluded.user_id IS NULL)`)
    .run(key,localOrder,userId,platform,source,paidAt,claimedAt,expiresAt).changes;
}

export function syncLocalFulfillment(db,at){
  // Read only a receipt minted for this order, platform and verified account.
  db.prepare(`UPDATE family_delivery_orders AS o SET
      (requested_at,visible_at,checked_at)=(SELECT r.requested_at,r.visible_at,?
        FROM family_delivery_reads r WHERE r.key=o.key AND r.user_id=o.user_id)
    WHERE EXISTS(SELECT 1 FROM family_delivery_reads r WHERE r.key=o.key AND r.user_id=o.user_id
      AND r.requested_at>=o.claimed_at AND r.requested_at<o.expires_at
      AND (o.requested_at IS NULL OR o.visible_at IS NOT r.visible_at))`).run(at);
  for(const row of db.prepare('SELECT DISTINCT user_id FROM family_delivery_issues').all())attachIssues(db,row.user_id);
  const cutoff=stamp(Date.parse(at)-2*day);
  db.prepare('DELETE FROM family_delivery_issues WHERE happened_at<?').run(cutoff);
  db.prepare('DELETE FROM family_delivery_reads WHERE expires_at<?').run(cutoff);
}

function collectOrders(db,since,at){
  const remote=[];
  // Scan by true settlement time, incl. orders created long before the callback.
  // Refresh late claims and extensions even after an interruption or restart.
  const issued=db.prepare("SELECT 1 FROM pragma_table_info('family_web_orders') WHERE name='issued_at'").get();
  const orders=db.prepare(`SELECT o.id,o.user_id,${issued?'o.issued_at':'NULL'} AS issued_at,o.paid_at,o.claimed_at,o.expires_at,
      o.browser_hash LIKE 'bot:%' inbot,m.order_id IS NOT NULL is_max,m.owner_hash,
      CASE WHEN m.order_id IS NOT NULL THEN m.internal=0
        WHEN o.user_id IS NULL THEN o.claimed_at IS NULL
        ELSE (${analyticsUserCondition}) END eligible
    FROM family_web_orders o LEFT JOIN users u ON u.id=o.user_id
    LEFT JOIN family_web_max_orders m ON m.order_id=o.id
    WHERE o.mode='live' AND o.paid_at IS NOT NULL AND o.paid_at<=? AND o.confirmation_hash IS NOT NULL
      AND (o.paid_at>=? OR o.expires_at>?)`).all(...analyticsExcludedIds,at,since,at);
  for(const row of orders){
    const key=fulfillmentKey(row.id);
    // A site payment may only become identifiable as internal at claim time.
    if(!row.eligible){
      db.prepare('DELETE FROM family_delivery_orders WHERE local_order=?').run(row.id);
      continue;
    }
    if(row.issued_at)recordDeliveryStep(db,key,'issued',row.issued_at);
    const order={key,platform:row.is_max?'max':'telegram',source:row.inbot?'bot':'site',
      paidAt:row.paid_at,claimedAt:row.claimed_at,expiresAt:row.expires_at};
    if(!upsertFulfillment(db,order,row.user_id,row.id))throw Error('delivery_order_conflict');
    if(row.is_max&&row.claimed_at&&row.owner_hash){
      const last=db.prepare('SELECT checked_at,remote_unknown FROM family_delivery_orders WHERE key=?').get(key);
      if(!last.checked_at||last.remote_unknown||last.checked_at<stamp(Date.parse(row.expires_at)+day))
        remote.push({...order,owner:row.owner_hash});
    }
  }
  db.exec(`UPDATE family_delivery_orders AS o SET complaint_at=(
    SELECT i.happened_at FROM family_delivery_site_issues i WHERE i.key=o.key)
    WHERE complaint_at IS NULL AND key IN (SELECT key FROM family_delivery_site_issues)`);
  db.prepare('DELETE FROM family_delivery_site_issues WHERE happened_at<?').run(stamp(Date.parse(at)-2*day));
  syncLocalFulfillment(db,at);
  return remote;
}
export async function reconcileFulfillment(db,{now=Date.now(),exchange,finished=()=>now}={}){
  const w=worker(db);
  if(!w?.is_primary)return;
  const at=stamp(now),remote=collectOrders(db,w.since_at,at);
  let incomplete=false;
  for(let i=0;i<remote.length;i+=32){
    const batch=remote.slice(i,i+32);
    let response;
    try{response=await exchange(batch,now);}catch{/* Keep the last confirmed state. */}
    for(const [j,item] of batch.entries()){
      const r=response?.[j];
      if(!r||r.key!==item.key){
        incomplete=true;
        db.prepare('UPDATE family_delivery_orders SET remote_unknown=1 WHERE key=?').run(item.key);
        continue;
      }
      if(r.chatAt)recordDeliveryStep(db,item.key,'chat',r.chatAt);
      if(r.chatFailedAt)recordDeliveryStep(db,item.key,'chatFailed',r.chatFailedAt);
      db.prepare(`UPDATE family_delivery_orders SET remote_unknown=0,checked_at=?,
        requested_at=coalesce(requested_at,?),visible_at=coalesce(visible_at,?),
        error_at=coalesce(error_at,?),complaint_at=coalesce(complaint_at,?),lost_at=coalesce(lost_at,?)
        WHERE key=?`).run(at,r.requestedAt,r.visibleAt,r.errorAt,r.complaintAt,r.lostAt,item.key);
    }
  }
  db.exec(`UPDATE family_delivery_orders AS o SET error_at=(SELECT chat_failed_at FROM family_delivery_steps s WHERE s.key=o.key)
    WHERE error_at IS NULL AND visible_at IS NULL AND EXISTS (SELECT 1 FROM family_delivery_steps s WHERE s.key=o.key AND s.chat_failed_at IS NOT NULL AND s.chat_at IS NULL)`);
  // A missed threshold is not proof we noticed it before a complaint.
  // Persist the actual scan, never invent a detection in a period of downtime.
  const detected=stamp(finished());
  db.prepare(`UPDATE family_delivery_orders SET detected_at=?
    WHERE detected_at IS NULL AND visible_at IS NULL AND (claimed_at IS NULL OR claimed_at>=? OR complaint_at IS NOT NULL OR error_at IS NOT NULL) AND expires_at>?
    AND (error_at IS NOT NULL OR complaint_at IS NOT NULL OR
      (remote_unknown=0 AND lost_at IS NULL AND coalesce(claimed_at,paid_at)<=?))`)
    .run(detected,w.since_at,at,stamp(now-10*minute));
  db.prepare(`UPDATE family_delivery_orders SET manual_at=?
    WHERE manual_at IS NULL AND visible_at IS NULL AND (claimed_at IS NULL OR claimed_at>=? OR complaint_at IS NOT NULL OR error_at IS NOT NULL) AND expires_at>?
    AND (error_at<=? OR complaint_at<=? OR coalesce(claimed_at,paid_at)<=?)`)
    .run(detected,w.since_at,at,stamp(now-30*minute),stamp(now-30*minute),stamp(now-40*minute));
  db.prepare('UPDATE family_delivery_worker SET success_at=?,incomplete=? WHERE singleton=1').run(at,+incomplete);
  return fulfillmentSummary(db,now);
}

function card(db,row,now,stale=false){
  const step=stages(db,row.key);
  const {key,platform,source,paid_at:paidAt,claimed_at:claimedAt,requested_at:requestedAt,visible_at:visibleAt,
    error_at:errorAt,complaint_at:complaintAt,lost_at:lostAt,expires_at:expiresAt}=row;
  const threshold=stamp(Date.parse(claimedAt||paidAt)+10*minute);
  const unknown=!!(stale||row.remote_unknown||lostAt);
  const priority=first(complaintAt,errorAt);
  const state=visibleAt?'visible':priority?'error':unknown?'unavailable':
    stamp(now)<threshold?'waiting':!claimedAt?'unclaimed':'unconfirmed';
  const problemAt=visibleAt?null:first(priority,stamp(now)>=threshold?threshold:null);
  const dueAt=problemAt?stamp(Date.parse(problemAt)+30*minute):null;
  return {key,platform,source,paidAt,claimedAt,requestedAt,visibleAt,expiresAt,errorAt,complaintAt,state,dueAt,
    issuedAt:step.issued_at||null,redirectAt:step.redirect_at||null,chatAt:step.chat_at||null,
    chatFailedAt:step.chat_failed_at||null,restoredAt:step.restored_at||null,
    detectedAt:row.detected_at||null,manualAt:row.manual_at||null};
}
function stopped(w,now){
  return !w||now-Date.parse(w.success_at||w.since_at)>5*minute;
}
export function fulfillmentCustomer(db,userId,now=Date.now()){
  if(!userId||!hasStore(db))return null;
  const list=db.prepare(`SELECT * FROM family_delivery_orders WHERE user_id=? AND claimed_at<=? AND expires_at>?
    ORDER BY paid_at DESC LIMIT 2`).all(userId,stamp(now),stamp(now));
  if(list.length!==1)return null;
  const w=worker(db);
  return card(db,list[0],now,stopped(w,now));
}

function pendingCards(db,w,now){
  if(!w?.is_primary)return [];
  const stale=stopped(w,now);
  return db.prepare(`SELECT * FROM family_delivery_orders
    WHERE (claimed_at IS NULL OR claimed_at>=? OR complaint_at IS NOT NULL OR error_at IS NOT NULL) AND paid_at<=?
    AND visible_at IS NULL AND expires_at>? ORDER BY paid_at,key`).all(w.since_at,stamp(now),stamp(now))
    .map(r=>card(db,r,now,stale)).filter(c=>c.state!=='waiting')
    .sort((a,b)=>Number(b.state==='error')-Number(a.state==='error')||
      (a.dueAt||'~').localeCompare(b.dueAt||'~'));
}
export function fulfillmentCases(db,{now=Date.now(),limit=50,offset=0}={}){
  return pendingCards(db,worker(db),now).slice(offset,offset+Math.min(250,limit));
}
function hasMail(db){
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='family_access_mail'").get();
}
function mailEvidence(db,id){
  const row=db.prepare(`SELECT state,attempts,first_attempt,accepted_at,delivered_at,failed_at,redeemed_at,receipts
    FROM family_access_mail WHERE order_id=?`).get(id);
  if(!row)return null;
  const time=n=>n?stamp(n):null;
  return {state:row.state,attempts:row.attempts,receipts:!!row.receipts,firstAttempt:time(row.first_attempt),
    acceptedAt:time(row.accepted_at),deliveredAt:time(row.delivered_at),
    failedAt:time(row.failed_at),redeemedAt:time(row.redeemed_at)};
}
// Independent of the fulfillment scan. An unhealthy mail worker must be visible
// even if no browser returned to ask for a messenger link.
export function mailHealth(db,now=Date.now(),privateAlerts=false){
  if(!hasMail(db))return null;
  const worker=db.prepare('SELECT * FROM family_mail_health WHERE singleton=1').get();
  const unresolved=db.prepare(`SELECT j.order_id,j.state,j.receipts FROM family_access_mail j
    JOIN family_web_orders o ON o.id=j.order_id
    WHERE o.paid_at IS NOT NULL AND o.claimed_at IS NULL AND o.user_id IS NULL
      AND o.expires_at>? AND j.redeemed_at IS NULL AND j.state!='cancelled'
      AND (j.state='failed' OR (j.state='accepted' AND j.accepted_at<=?)
        OR (j.state IN ('waiting','sending') AND o.paid_at<=?))`)
    .all(stamp(now),now-10*minute,stamp(now-5*minute));
  const unclaimed=unresolved.filter(row=>row.state==='accepted'&&!row.receipts);
  const blocked=unresolved.filter(row=>row.state!=='accepted'||row.receipts);
  return {stale:!worker||now-worker.last_check>90000||worker.last_check>now+30000||
      Boolean(worker.was_ready&&!worker.ready),ready:!!worker?.ready,blocked:blocked.length,unclaimed:unclaimed.length,
    ...(privateAlerts?{keys:blocked.map(row=>fulfillmentKey(row.order_id)),
      unclaimedKeys:unclaimed.map(row=>fulfillmentKey(row.order_id))}:{})};
}

export function fulfillmentSummary(db,now=Date.now(),privateAlerts=false){
  const w=worker(db),enabled=!!w?.is_primary,items=pendingCards(db,w,now);
  const due=items.filter(c=>c.dueAt&&c.dueAt<=stamp(now));
  const missing=items.filter(c=>c.source==='site'&&!c.claimedAt&&!c.issuedAt&&now-Date.parse(c.paidAt)>=10*minute);
  // Only the private host probe needs stable keys to distinguish overlapping cases.
  const mail=enabled?mailHealth(db,now,privateAlerts):null;
  const alertKeys=privateAlerts?{dueKeys:due.map(c=>c.key),missingKeys:missing.map(c=>c.key)}:{};
  return {enabled,stale:enabled&&stopped(w,now),unavailable:enabled&&(!!w.incomplete||items.some(c=>c.state==='unavailable')),
    lastSuccessAt:w?.success_at||null,due:due.length,missingLink:missing.length,...alertKeys,...(mail?{mail}:{}),
    urgent:items.filter(c=>c.state==='error').length,open:items.length};
}


// Apply the same dashboard selectors, but use paid_at for the reconciliation
// cohort. Counts never shrink the denominator to the most recent five orders.
export function addFulfillmentReport(db,report,params,{start,end,now=Date.now()}){
  const w=worker(db);
  if(!w?.is_primary)return report;
  const source=params.get('source')||'all',platform=params.get('platform')||'all';
  const summary=fulfillmentSummary(db,now);
  const routes=new Map();
  for(const s of ['site','bot'])for(const p of ['telegram','max']){
    if(platform!=='all'&&platform!==p||source==='bot'&&s!=='bot'||!['all','bot'].includes(source)&&s==='bot')continue;
    routes.set(s+p,{source:s,platform:p,total:0,unknown:0,complaints:0,beforeComplaint:0,manual:0,ten:{mature:0,shown:0},day:{mature:0,shown:0}});
  }
  const cohort=[start,w.since_at].sort().at(-1);
  const rows=db.prepare(`SELECT d.*,e.edition FROM family_delivery_orders d
    LEFT JOIN family_order_editions e ON e.order_id=d.local_order
    WHERE d.paid_at BETWEEN ? AND ?`).all(cohort,end);
  for(const row of rows){
    if(source==='tagged'&&!row.edition||['budget','list'].includes(source)&&row.edition!==source)continue;
    const route=routes.get(row.source+row.platform);
    if(!route)continue;
    route.total++;
    const c=card(db,row,now,summary.stale);
    if(c.state==='unavailable')route.unknown++;
    if(c.complaintAt){
      route.complaints++;
      if(c.detectedAt&&c.detectedAt<c.complaintAt)route.beforeComplaint++;
    }
    if(c.manualAt)route.manual++;
    for(const [name,window] of [['ten',10*minute],['day',day]]){
      const deadline=Date.parse(row.paid_at)+window;
      if(deadline>now)continue;
      route[name].mature++;
      if(c.visibleAt&&Date.parse(c.visibleAt)<=deadline)route[name].shown++;
    }
  }
  for(const item of report.items){
    const row=db.prepare('SELECT * FROM family_delivery_orders WHERE key=?').get(item.key);
    if(row){
      item.delivery=card(db,row,now,summary.stale);
      if(row.source==='site'&&summary.mail){
        const mail=mailEvidence(db,row.local_order);
        if(mail)item.delivery.mail=mail;
      }
      if(row.claimed_at && row.claimed_at<w.since_at && !row.visible_at && !row.error_at && !row.complaint_at)
        Object.assign(item.delivery,{state:'historical',dueAt:null});
    }
  }
  report.delivery={since:w.since_at,...summary,routes:[...routes.values()]};
  return report;
}

export function startFulfillment(db,exchange,log){
  let stopped=false,inFlight;
  const run=()=>{
    if(stopped||inFlight)return;
    inFlight=reconcileFulfillment(db,{exchange,finished:Date.now})
      .catch(()=>log('warn','family_fulfillment_failed',{})).finally(()=>{inFlight=null;});
  };
  const timer=setInterval(run,2*minute);timer.unref();
  run();
  return ()=>{stopped=true;clearInterval(timer);return inFlight;};
}
