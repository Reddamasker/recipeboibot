import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';
import { transaction } from './survey-delivery.js';

const endpoint = '/api/internal/interview-slots';
const origin = 'https://recipeboibot-max.89-223-123-75.sslip.io';
const tokenOk = () => /^[\w-]{43,128}$/.test(config.maxFunnelToken);
const operations = ['status','reserve','complete','release'];

// One coordinator for both bots. No account IDs, text, or remote control of the limit.
export function initSlots() {
  db.exec(`CREATE TABLE IF NOT EXISTS interview_limit(
    id INTEGER PRIMARY KEY CHECK(id=1), target INTEGER NOT NULL CHECK(target IN (0,5,20)));
    INSERT OR IGNORE INTO interview_limit VALUES(1,5);
    CREATE TABLE IF NOT EXISTS interview_slots(
      ref TEXT PRIMARY KEY, phase TEXT NOT NULL CHECK(phase IN ('held','done','released')), changed INTEGER NOT NULL);`);
}

export function quotaOperation(operation, ref='', at=Date.now()) {
  if (!operations.includes(operation) || !(operation==='status' ? ref==='' : /^[a-f0-9]{32}$/.test(ref))) throw Error('Invalid slot');
  return transaction(() => {
    const limit = db.prepare('SELECT target FROM interview_limit WHERE id=1').get().target;
    // Never reclaim a slot on time alone. Telegram may have committed the gift
    // and completion while its acknowledgement was unable to reach MAX.
    const count = phase => db.prepare('SELECT count(*) n FROM interview_slots WHERE phase=?').get(phase).n;
    const state = () => db.prepare('SELECT phase FROM interview_slots WHERE ref=?').get(ref)?.phase;
    if (operation==='reserve' && !state() && count('done')+count('held')<limit)
      db.prepare("INSERT INTO interview_slots VALUES(?,'held',?)").run(ref,at);
    if (operation==='complete' || operation==='release')
      db.prepare("UPDATE interview_slots SET phase=?,changed=? WHERE ref=? AND phase='held'").run(operation==='complete'?'done':'released',at,ref);
    const done=count('done'), held=count('held');
    return { version:1, limit, done, held, phase:state() || 'none' };
  });
}

function proof(op,ref,time) {
  return createHmac('sha256',config.maxFunnelToken).update(['interview-v1',op,ref,time].join('\n')).digest('hex');
}
export function receiveSlot(input, now = Date.now()) {
  if (!tokenOk() || !input || config.testContour || config.botPlatform!=='max') return null;
  const { operation, ref, time, signature } = input;
  if (!operations.includes(operation) || typeof ref!=='string' || !/^(?:[a-f0-9]{32})?$/.test(ref) ||
      (operation==='status') !== (ref==='') || !Number.isSafeInteger(time) || Math.abs(time-now)>30000 ||
      typeof signature!=='string' || !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(proof(operation,ref,time)),Buffer.from(signature))) return null;
  return quotaOperation(operation,ref,now);
}
export function validCapacity(value) {
  return value?.version===1 && [0,5,20].includes(value.limit) && Object.keys(value).length===5 &&
    [value.held,value.done].every(n=>Number.isSafeInteger(n) && n>=0) && value.done+value.held<=20 &&
    ['held','done','released','none'].includes(value.phase);
}
export async function pilotCapacity(operation='status',ref='') {
  if (config.testContour || !tokenOk()) throw Error('Interview disabled');
  if (config.botPlatform==='max') return quotaOperation(operation,ref);
  if (config.maxFunnelOrigin!==origin) throw Error('Interview bridge unavailable');
  const time=Date.now();
  const response=await fetch(origin+endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),
    headers:{'content-type':'application/json'},
    body:JSON.stringify({operation,ref,time,signature:proof(operation,ref,time)})});
  const data=response.ok && await response.json();
  if (!validCapacity(data)) throw Error('Interview bridge unavailable');
  return data;
}
