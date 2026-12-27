// The site may close before the payment callback. Persist eligibility while
// creating the order, and capture the address only from a trusted ResultURL.
// No historical backfill. The primary web application is the only sender.
import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {currentSettlement,mailSettings,message,payerAddress,sendWithResend} from './family-mail-provider.js';

const minute=60000,day=1440*minute;
export const mailDelay=3*minute;
const hash=value=>createHash('sha256').update(value).digest('hex');
const enabled=db=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='family_access_mail'").get();
export function setupFamilyMail(db){
  db.exec( `CREATE TABLE IF NOT EXISTS family_access_mail(
    order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
    job TEXT NOT NULL UNIQUE, state TEXT NOT NULL DEFAULT 'waiting', destination TEXT,
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER, paid_ms INTEGER,
    first_attempt INTEGER, code_hash TEXT UNIQUE, valid_until INTEGER,
    provider_id TEXT UNIQUE, accepted_at INTEGER, delivered_at INTEGER, failed_at INTEGER,
    redeemed_at INTEGER, reason TEXT, receipts INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS family_access_mail_due ON family_access_mail(state,next_at);
    CREATE TABLE IF NOT EXISTS family_mail_health(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
      last_check INTEGER NOT NULL,ready INTEGER NOT NULL,was_ready INTEGER NOT NULL);` );
}
export function enrollMail(db,id){
  db.prepare('INSERT INTO family_access_mail(order_id,job) VALUES(?,?)').run(id,randomUUID());
}

function seal(settings,job,address){
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',settings.secret,iv);
  cipher.setAAD(Buffer.from('family-address:'+job));
  return Buffer.concat([iv,cipher.update(address,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64');
}
function open(settings,row){
  const data=Buffer.from(row.destination,'base64');
  const decipher=createDecipheriv('aes-256-gcm',settings.secret,data.subarray(0,12));
  decipher.setAAD(Buffer.from('family-address:'+row.job));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]).toString('utf8');
}
const codeFor=(settings,job)=>createHmac('sha256',settings.secret).update('family-restore:'+job).digest('base64url').slice(0,24);
const codeHash=code=>hash('recovery:'+code);

// The signed JWS can win the race with the ordinary callback. Completing the
// empty address slot must never postpone the timer or replace an earlier value.
export function recordMailPayment(db,invId,recipient,now,settings=mailSettings()){
  const row=db.prepare( `SELECT j.job,j.destination,o.paid_at FROM family_access_mail j
    JOIN family_web_orders o ON o.id=j.order_id WHERE o.inv_id=? AND j.state='waiting'
    AND o.mode='live' AND o.paid_at IS NOT NULL AND o.confirmation_hash IS NOT NULL
    AND o.claimed_at IS NULL AND o.user_id IS NULL AND o.browser_hash NOT LIKE 'bot:%'` ).get(invId);
  if(!row)return;
  const paid=Date.parse(row.paid_at);
  const address=payerAddress(recipient);
  const dest=!row.destination&&address&&settings&&now<paid+5*minute?seal(settings,row.job,address):null;
  db.prepare( `UPDATE family_access_mail SET paid_ms=?,next_at=coalesce(next_at,?),destination=coalesce(destination,?)
    WHERE job=? AND state='waiting'` ).run(paid,paid+mailDelay,dest,row.job);
}

const active=`o.mode='live' AND o.paid_at IS NOT NULL AND o.confirmation_hash IS NOT NULL
  AND o.browser_hash NOT LIKE 'bot:%' AND o.user_id IS NULL AND o.claimed_at IS NULL
  AND o.payload_json IS NOT NULL AND o.expires_at>?
  AND NOT EXISTS(SELECT 1 FROM family_recovery r WHERE r.order_id=o.id
    AND (r.requires_review=1 OR r.code_hash IS NOT NULL))`;
function fail(db,job,now,reason){
  db.prepare("UPDATE family_access_mail SET state='failed',reason=?,failed_at=?,destination=NULL,next_at=NULL WHERE job=? AND state IN ('waiting','sending')")
    .run(reason,now,job);
}
function advance(db,row,now,reason,retry=true){
  const delays=[30000,2*minute,5*minute];
  const delay=delays[row.attempts-1];
  if(!retry||!delay||now+delay>=row.paid_ms+60*minute)return fail(db,row.job,now,reason);
  db.prepare("UPDATE family_access_mail SET next_at=?,state='waiting',reason=? WHERE job=? AND state='sending' AND attempts=?")
    .run(now+delay,reason,row.job,row.attempts);
}
function applicable(db,job,now){
  return db.prepare("SELECT 1 FROM family_web_orders o JOIN family_access_mail j ON j.order_id=o.id WHERE j.job=? AND "+active)
    .get(job,new Date(now).toISOString());
}
function cancel(db,job){
  db.prepare("UPDATE family_access_mail SET state='cancelled',destination=NULL,next_at=NULL WHERE job=? AND state IN ('sending','waiting')").run(job);
}
export async function mailTick(db,{settings=mailSettings(),clock=Date.now,check=currentSettlement,send=sendWithResend}={}){
  const now=clock();
  // Never send from the watchdog or from a new configuration lacking the
  // previous decryption key. Running the worker twice shares the same lease.
  db.prepare( `UPDATE family_access_mail SET state='cancelled',destination=NULL,next_at=NULL
    WHERE state IN ('sending','waiting') AND NOT EXISTS(
      SELECT 1 FROM family_web_orders o WHERE o.id=family_access_mail.order_id AND o.mode='live'
        AND o.claimed_at IS NULL AND o.user_id IS NULL AND o.payload_json IS NOT NULL
        AND (o.expires_at IS NULL OR o.expires_at>?))` ).run(new Date(now).toISOString());
  db.prepare( `UPDATE family_access_mail SET state='failed',reason='callback',failed_at=?,destination=NULL
    WHERE paid_ms IS NULL AND state='waiting' AND EXISTS (SELECT 1 FROM family_web_orders o
      WHERE o.id=family_access_mail.order_id AND o.paid_at IS NOT NULL AND o.paid_at<=?)` ).run(now,new Date(now-5*minute).toISOString());
  db.prepare(`INSERT INTO family_mail_health(singleton,last_check,ready,was_ready) VALUES(1,?,?,?)
    ON CONFLICT(singleton) DO UPDATE SET last_check=excluded.last_check,ready=excluded.ready,
      was_ready=max(was_ready,excluded.ready)`).run(now,+!!settings,+!!settings);
  const candidates=db.prepare( `SELECT job FROM family_access_mail WHERE state IN ('waiting','sending') AND next_at<=? ORDER BY next_at LIMIT 8` ).all(now);
  for(const {job} of candidates){
    const t=clock();
    const row=db.prepare( `UPDATE family_access_mail SET state='sending',next_at=?,attempts=attempts+1
      WHERE job=? AND state IN ('waiting','sending') AND next_at<=? RETURNING *` ).get(t+minute,job,t);
    if(!row)continue;
    if(!applicable(db,job,t)){cancel(db,job);continue;}
    if(!settings||t-row.paid_ms>=60*minute||row.attempts>4){fail(db,job,t,settings?'timeout':'setup');continue;}
    if(!row.destination){advance(db,row,t,'missing_address');continue;}
    const order=db.prepare( `SELECT o.inv_id,o.expires_at,m.order_id IS NOT NULL AS is_max FROM family_web_orders o
      LEFT JOIN family_web_max_orders m ON m.order_id=o.id WHERE o.id=?` ).get(row.order_id);
    const settlement=await check(order.inv_id).catch(()=>'unknown');
    const before=clock();
    if(settlement!=='success'){
      if(settlement==='returned'){cancel(db,job);continue;}
      advance(db,row,before,'unconfirmed');continue;
    }
    if(!applicable(db,job,before)){cancel(db,job);continue;}
    let to;
    try{to=payerAddress(open(settings,row));}catch{}
    if(!to){fail(db,job,before,'address');continue;}
    const code=codeFor(settings,job);
    // Persist the hash before the network call. If the reply is lost, the
    // email already received still works. Every retry uses identical content.
    const until=Math.min(Date.parse(order.expires_at),before+day);
    const leased=db.prepare( `UPDATE family_access_mail SET first_attempt=coalesce(first_attempt,?),
      valid_until=coalesce(valid_until,?),code_hash=?,receipts=? WHERE job=? AND state='sending' AND attempts=? AND next_at>?` )
      .run(before,until,codeHash(code),+!!settings.hook,job,row.attempts,before);
    if(!leased.changes)continue;
    const resp=await send(settings,job,message(to,code,order.is_max?'max':'telegram')).catch(()=>({retry:true}));
    if(resp.id){
      db.prepare( `UPDATE family_access_mail SET state='accepted',provider_id=?,accepted_at=?,destination=NULL,
        next_at=NULL,reason=NULL WHERE job=? AND state='sending' AND attempts=?` ).run(resp.id,clock(),job,row.attempts);
    }else advance(db,row,clock(),'provider',resp.retry);
  }
}

export function startFamilyMail(db,log){
  let pending,closed=false;
  const run=()=>{
    if(closed||pending)return;
    pending=mailTick(db).catch(()=>log('warn','family_mail_worker_failed',{})).finally(()=>{pending=null;});
  };
  const timer=setInterval(run,10000);timer.unref();run();
  return ()=>{closed=true;clearInterval(timer);return pending;};
}
export function mailReady(db,now=Date.now(),settings=mailSettings()){
  if(!settings||!enabled(db))return false;
  const row=db.prepare('SELECT * FROM family_mail_health WHERE singleton=1').get();
  return !!row?.ready&&row.last_check<=now&&row.last_check>now-90000;
}

export function markMailEvent(db,event,now=Date.now()){
  if(event.ignore)return true;
  const {type,id}=event;
  // A signed provider event can arrive before the send response. A random
  // per-message tag also settles an ambiguous timeout without another send.
  if(event.job)db.prepare(`UPDATE family_access_mail SET provider_id=?,accepted_at=coalesce(accepted_at,?),
    state='accepted',destination=NULL,next_at=NULL,reason=NULL,failed_at=NULL
    WHERE job=? AND provider_id IS NULL AND first_attempt IS NOT NULL AND state IN ('sending','waiting','failed','redeemed')`)
    .run(id,now,event.job);
  const row=db.prepare('SELECT state FROM family_access_mail WHERE provider_id=?').get(id);
  if(!row)return true; // Other email on the domain is unrelated.
  if(type==='delivered'){
    db.prepare("UPDATE family_access_mail SET delivered_at=?,state='delivered' WHERE provider_id=? AND state='accepted'").run(now,id);
  }else if(['bounced','failed','suppressed','complained'].includes(type)){
    db.prepare("UPDATE family_access_mail SET failed_at=?,reason=?,state='failed',code_hash=NULL WHERE provider_id=? AND state IN ('accepted','delivered')").run(now,type,id);
  }
  return true;
}

export function mailJobForCode(db,code,now=Date.now()){
  if(typeof code!=='string'||!/^[A-Za-z0-9_-]{24}$/.test(code))return null;
  return db.prepare( `SELECT j.job,j.order_id,j.redeemed_at,o.inv_id,o.browser_hash FROM family_access_mail j
    JOIN family_web_orders o ON o.id=j.order_id WHERE j.code_hash=? AND j.valid_until>? AND j.state!='cancelled' AND `+active)
    .get(codeHash(code),now,new Date(now).toISOString())||null;
}
export function checkedMailRecovery(db,code,next,at){
  const row=mailJobForCode(db,code,+at);
  if(!row||row.redeemed_at&&row.browser_hash!==next)return null;
  if(!row.redeemed_at){
    db.prepare('UPDATE family_web_orders SET browser_hash=?,issued_at=NULL,claim_hash=NULL WHERE id=?').run(next,row.order_id);
    db.prepare(`UPDATE family_access_mail SET redeemed_at=?,destination=NULL,next_at=NULL,
      state=CASE WHEN provider_id IS NULL THEN 'redeemed' ELSE state END WHERE job=?`).run(+at,row.job);
  }
  return row.order_id;
}
