import { db } from './db.js';
import { config } from './config.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { since } from './interview-store.js';
import { pilotCapacity, validCapacity } from './interview-quota.js';

const states=['queued','sending','invited','failed','skipped','unknown','reserving','active',
  'completed','expired','later','no','never','full','stopped','error'];
const sources=['day','saved','opened','returned','menu'];
const fields=[...states,...sources,'sent','consent','answers','voices','qualified','gifts','failures','calls','waitMs','durationMs','pending','firstAnswer'];

export function interviewReport() {
  const started=since();
  if (config.testContour || !started) return null;
  const counts=Object.fromEntries(fields.map(k=>[k,0]));
  const rows=db.prepare(`SELECT i.status,i.source,i.sent,i.consent,i.answers,i.voices,i.qualified,i.expires,
    i.failures,i.calls,i.wait_ms,i.finished,i.sync FROM dinner_interviews i JOIN users u ON u.id=i.user_id
    WHERE ${analyticsUserCondition} AND NOT EXISTS(SELECT 1 FROM private_test_profiles p WHERE u.id IN (p.owner_user_id,p.test_user_id))`)
    .all(...analyticsExcludedIds);
  for (const r of rows) {
    if (states.includes(r.status)) counts[r.status]++;
    if (r.sent && sources.includes(r.source)) counts[r.source]++;
    counts.sent+=Number(!!r.sent);
    counts.consent+=Number(!!r.consent);
    counts.firstAnswer+=Number(r.answers>0);
    counts.gifts+=Number(!!r.expires);
    counts.pending+=Number(!!r.sync);
    counts.waitMs+=r.wait_ms;
    counts.durationMs+=r.finished?Math.max(0,r.finished-r.consent):0;
    for (const key of ['answers','voices','qualified','failures','calls']) counts[key]+=r[key];
  }
  return {version:1,platform:config.botPlatform,since:started,counts};
}
export function validMaxInterview(data) {
  const c=data?.counts;
  return data?.platform==='max' && data.version===1 && Object.keys(data).length===4 &&
    Number.isSafeInteger(data.since) && data.since>0 && c && Object.keys(c).length===fields.length &&
    fields.every(k=>Object.hasOwn(c,k) && Number.isSafeInteger(c[k]) && c[k]>=0) &&
    sources.reduce((n,k)=>n+c[k],0)===c.sent && c.sent>=c.consent && c.consent>=c.firstAnswer &&
    c.firstAnswer>=c.completed && c.completed===c.gifts && c.gifts>=c.qualified && c.answers>=c.voices && c.answers<=10*c.consent;
}

export async function researchDashboard(transport=fetch,capacity=pilotCapacity) {
  const telegram=interviewReport();
  if (!telegram || config.botPlatform!=='telegram') return null;
  const {maxFunnelOrigin:origin,maxFunnelToken:token}=config;
  let max=null,slots=null;
  if (origin==='https://recipeboibot-max.89-223-123-75.sslip.io' && /^[\w-]{43,128}$/.test(token)) {
    await Promise.all([
      (async()=>{
        const reply=await transport(origin+'/api/internal/dinner-interviews',{headers:{authorization:'Bearer '+token},
          redirect:'error',signal:AbortSignal.timeout(4500)});
        const result=reply.ok && await reply.json();
        if (validMaxInterview(result)) max=result;
      })().catch(()=>{}),
      capacity('status','').then(data=>{ if (validCapacity(data)) slots=data; }).catch(()=>{})
    ]);
  }
  return {telegram,max,slots};
}
