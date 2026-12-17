import { randomBytes, createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { availableRecipient, transaction } from './survey-delivery.js';
import { grantSubscription, getSubscriptionAccess, unlockFirstRecipe } from './subscriptions.js';
import { initSlots } from './interview-quota.js';
import './survey-pilot.js';

export const day = 86400000;
export const minute = 60000;
export const max = config.botPlatform==='max';
export const targetFormat = max ? /^max:[1-9]\d*$/ : /^[1-9]\d*$/;
export const randomRef = () => randomBytes(16).toString('hex');

db.exec(`CREATE TABLE IF NOT EXISTS interview_rollout(
    platform TEXT PRIMARY KEY, since INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS dinner_interviews(
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    ref TEXT UNIQUE NOT NULL, started INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
    source TEXT, attempted INTEGER, sent INTEGER, consent INTEGER, finished INTEGER, expires TEXT,
    retry INTEGER, last_mid TEXT, question TEXT, turns TEXT, answers INTEGER NOT NULL DEFAULT 0,
    voices INTEGER NOT NULL DEFAULT 0, qualified INTEGER NOT NULL DEFAULT 0, sync TEXT,
    failures INTEGER NOT NULL DEFAULT 0, wait_ms INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0,
    last_answer TEXT, touched INTEGER NOT NULL, returned INTEGER);
  CREATE INDEX IF NOT EXISTS dinner_interviews_queue ON dinner_interviews(status,started);
  CREATE TABLE IF NOT EXISTS interview_orphans(ref TEXT PRIMARY KEY, sync TEXT NOT NULL);
  CREATE TRIGGER IF NOT EXISTS release_interview_on_delete AFTER DELETE ON dinner_interviews
  WHEN OLD.status IN ('active','reserving') OR OLD.sync IS NOT NULL
  BEGIN
    INSERT OR IGNORE INTO interview_orphans VALUES(OLD.ref,COALESCE(OLD.sync,'release'));
  END;`);
if (max && !config.testContour) initSlots();

export function since() {
  return db.prepare('SELECT since FROM interview_rollout WHERE platform=?').get(config.botPlatform)?.since;
}
export function activateResearch(now=Date.now()) {
  if (config.testContour || config.dashboardPreview) return;
  transaction(()=>{
    db.prepare('INSERT OR IGNORE INTO interview_rollout VALUES(?,?)').run(config.botPlatform,now);
    db.exec(`UPDATE survey_after_start SET status='skipped',cohort=COALESCE(cohort,
      CASE WHEN EXISTS (SELECT 1 FROM recipes r WHERE r.user_id=survey_after_start.user_id AND r.status IN ('ready','archived'))
        THEN 'saved' ELSE 'empty' END) WHERE status='queued';
      UPDATE survey_pilot SET status='skipped' WHERE status='queued';`);
  });
}

const noPrior = `NOT EXISTS (SELECT 1 FROM private_test_profiles t WHERE t.owner_user_id=u.id OR t.test_user_id=u.id)
  AND NOT EXISTS (SELECT 1 FROM survey_pilot p WHERE p.user_id=u.id)
  AND NOT EXISTS (SELECT 1 FROM survey_after_start p WHERE p.user_id=u.id)`;
export function eligible(userId) {
  return !config.testContour && db.prepare(`SELECT u.* FROM users u WHERE u.id=? AND ${availableRecipient} AND ${noPrior}`)
    .get(userId,...analyticsExcludedIds);
}
export function rowFor(id) {
  return db.prepare('SELECT * FROM dinner_interviews WHERE user_id=?').get(id);
}
export function createCandidate(id,at) {
  db.prepare('INSERT OR IGNORE INTO dinner_interviews(user_id,ref,started,touched) VALUES(?,?,?,?)').run(id,randomRef(),at,at);
}
export function registerResearchStart(user,message,now=Date.now()) {
  if (config.testContour || message.from?.is_bot || message.chat?.type!=='private' ||
      String(message.from?.id)!==user.telegram_id || String(message.chat.id)!==user.telegram_id || !targetFormat.test(user.telegram_id) ||
      !/^\/start(?:@[a-zA-Z0-9_]+)?(?:\s|$)/i.test(message.text?.trim()||'')) return;
  const launch=since();
  if (!launch) return;
  const eventTime=max && /^start:\d+$/.test(message.message_id) ? Number(message.message_id.slice(6)) : Number(message.date)*1000;
  if (eventTime>0 && eventTime<Math.floor(launch/1000)*1000) return;
  const at=eventTime>0 && eventTime<=now ? Math.max(eventTime,launch) : now;
  if (user.is_allowed) {
    db.prepare("UPDATE dinner_interviews SET returned=? WHERE user_id=? AND status='queued' AND returned IS NULL AND started<=?")
      .run(at,user.id,at-30*minute);
    return;
  }
  if (db.prepare(`SELECT 1 FROM users u WHERE u.id=? AND u.is_allowed=0 AND ${analyticsUserCondition} AND ${noPrior}
      AND NOT EXISTS(SELECT 1 FROM acquisition_starts a WHERE a.user_id=u.id)`).get(user.id,...analyticsExcludedIds))
    createCandidate(user.id,at);
}

const encryptionKey = () => {
  if (!config.maxFunnelToken) throw Error('Research key unavailable');
  return createHmac('sha256',config.maxFunnelToken).update('dinner-research-storage-v1/'+config.botPlatform).digest();
};
export function encryptTurns(row,turns) {
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',encryptionKey(),iv);
  cipher.setAAD(Buffer.from(row.ref));
  const body=Buffer.concat([cipher.update(JSON.stringify(turns),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64');
}
export function decryptTurns(row) {
  if (!row.turns) return [];
  const data=Buffer.from(row.turns,'base64');
  const cipher=createDecipheriv('aes-256-gcm',encryptionKey(),data.subarray(0,12));
  cipher.setAAD(Buffer.from(row.ref));
  cipher.setAuthTag(data.subarray(12,28));
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString());
}

export function endDraft(row,status,now) {
  db.prepare(`UPDATE dinner_interviews SET status=?,touched=?,turns=NULL,question=NULL,sync='release'
    WHERE ref=? AND status IN ('active','reserving')`).run(status,now,row.ref);
}
export function recordTurn(row,plan,voice,mid,now) {
  const { turns,next,qualified }=plan;
  return transaction(()=>{
    const fresh=rowFor(row.user_id);
    if (!fresh || fresh.status!=='active' || fresh.answers!==row.answers || fresh.last_answer===mid) return;
    if (now-fresh.consent>=30*minute) { endDraft(row,'expired',now); return; }
    const finish=!next, id=row.user_id, at=new Date(now);
    let expires=null;
    if (finish) {
      const current=getSubscriptionAccess(id,at);
      expires=new Date((current.active?Date.parse(current.expiresAt):now)+30*day).toISOString();
      grantSubscription(id,current.plan==='premium'?'premium':'subscription',expires,at);
      unlockFirstRecipe(id,at);
      db.prepare('UPDATE payment_recurring SET next_charge_at=?,updated_at=? WHERE user_id=? AND enabled=1 AND next_charge_at<?')
        .run(expires,at.toISOString(),id,expires);
    }
    db.prepare(`UPDATE dinner_interviews SET status=?,touched=?,turns=?,answers=?,voices=voices+?,last_answer=?,question=?,
      finished=?,expires=?,qualified=?,sync=? WHERE ref=?`)
      .run(finish?'completed':'active',now,finish&&!qualified?null:encryptTurns(row,turns),turns.length,Number(voice),mid,next,
        finish?now:null,expires,Number(qualified),finish?(qualified?'complete':'release'):null,row.ref);
    return rowFor(id);
  });
}
