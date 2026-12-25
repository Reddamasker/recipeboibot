// This bridge stores *only* a signed support snapshot. It never writes access,
// checkout or payment tables. It cannot authorize opening a menu or sending a reply.
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {config} from './config.js';
import {analyticsUserCondition,analyticsExcludedIds} from './analytics-exclusions.js';
import {familyBridgeConfigured} from './family-max-bridge.js';
import {syncLocalFulfillment,upsertFulfillment} from './family-fulfillment.js';

const endpoint='https://recipeboibot-max.89-223-123-75.sslip.io';
const iso=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const shape=(o,names)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(' ')===names.split(' ').sort().join(' ');
const hex=(s,n)=>typeof s==='string'&&s.length===n&&/^[a-f0-9]+$/.test(s);
const reject=()=>{throw Object.assign(Error('Проверка выдачи недоступна'),{status:400});};
const sign=(secret,direction,fields)=>createHmac('sha256',Buffer.from(secret,'hex'))
  .update('family-fulfillment-v1/'+direction+'\n'+JSON.stringify(fields)).digest('hex');
const match=(a,b)=>hex(a,64)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const configured=()=>familyBridgeConfigured(true)?process.env.FAMILY_LIVE_MAX_BRIDGE_KEY:null;
const validOrder=o=>shape(o,'key platform source owner paidAt claimedAt expiresAt')&&hex(o.key,16)&&hex(o.owner,64)&&
  o.platform==='max'&&['bot','site'].includes(o.source)&&iso(o.paidAt)&&iso(o.claimedAt)&&iso(o.expiresAt)&&
  o.paidAt<=o.claimedAt&&o.claimedAt<o.expiresAt;

export function receiveFulfillment(db,body,{now=Date.now(),secret=configured()}={}){
  if(!hex(secret,64)||!shape(body,'version time nonce items signature')||body.version!==1||
    !Number.isSafeInteger(body.time)||Math.abs(body.time-now)>30000||!hex(body.nonce,32)||
    !Array.isArray(body.items)||!body.items.length||body.items.length>32||
    !body.items.every(validOrder)||new Set(body.items.map(i=>i.key)).size!==body.items.length||
    !match(body.signature,sign(secret,'request',[body.time,body.nonce,body.items])))return reject();
  const owners=new Map();
  // Include MAX purchases whose browser never returned to create a live marker.
  const addUser=u=>owners.set(createHash('sha256').update('family-live-owner-v1:'+u.id).digest('hex'),u.id);
  const known=db.prepare(`SELECT u.id FROM family_delivery_orders o JOIN users u ON u.id=o.user_id
    WHERE o.key=? AND u.telegram_id LIKE 'max:%' AND ${analyticsUserCondition}`);
  for(const item of body.items){
    const row=known.get(item.key,...analyticsExcludedIds);
    if(row)addUser(row);
  }
  if(body.items.some(o=>!owners.has(o.owner))){
    const missing=new Set(body.items.filter(o=>!owners.has(o.owner)).map(o=>o.owner));
    for(const u of db.prepare(`SELECT u.id FROM users u WHERE u.telegram_id LIKE 'max:%' AND ${analyticsUserCondition}`).iterate(...analyticsExcludedIds)){
      const owner=createHash('sha256').update('family-live-owner-v1:'+u.id).digest('hex');
      if(!missing.delete(owner))continue;
      owners.set(owner,u.id);
      if(!missing.size)break;
    }
  }
  const at=new Date(now).toISOString();
  const mapped=body.items.map(o=>{
    const id=owners.get(o.owner);
    if(!id)return null;
    const prev=db.prepare('SELECT checked_at FROM family_delivery_orders WHERE key=?').get(o.key);
    if(prev?.checked_at>new Date(body.time+30000).toISOString())return null;
    return upsertFulfillment(db,o,id)?id:null;
  });
  syncLocalFulfillment(db,at);
  const items=body.items.map(({key},i)=>{
    if(!mapped[i])return null;
    const sent=db.prepare('SELECT chat_at,chat_failed_at FROM family_delivery_steps WHERE key=?').get(key);
    const row=db.prepare(`UPDATE family_delivery_orders SET checked_at=? WHERE key=? AND user_id=?
      RETURNING key,requested_at requestedAt,visible_at visibleAt,error_at errorAt,
        complaint_at complaintAt,lost_at lostAt`).get(at,key,mapped[i]);
    return row?{...row,chatAt:sent?.chat_at??null,chatFailedAt:sent?.chat_failed_at??null}:null;
  });
  db.prepare('UPDATE family_delivery_worker SET success_at=? WHERE singleton=1').run(at);
  return {version:1,items,signature:sign(secret,'response',[body.signature,items])};
}

export async function exchangeFulfillment(items,_now,{secret=configured(),transport=fetch,
  origin=config.maxFunnelOrigin,token=config.maxFunnelToken}={}){
  if(origin!==endpoint||!hex(secret,64)||!/^[A-Za-z0-9_-]{43,128}$/.test(token))return reject();
  const time=Date.now(),nonce=randomBytes(16).toString('hex');
  const signature=sign(secret,'request',[time,nonce,items]);
  const response=await transport(endpoint+'/api/internal/family-fulfillment',{method:'POST',redirect:'error',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},signal:AbortSignal.timeout(5000),
    body:JSON.stringify({version:1,time,nonce,items,signature})});
  if(!response.ok)return reject();
  const chunks=[];let size=0;
  for await(const part of response.body){
    size+=part.byteLength;if(size>32768)return reject();chunks.push(part);
  }
  const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!shape(result,'version items signature')||result.version!==1||!Array.isArray(result.items)||
    result.items.length!==items.length||!match(result.signature,sign(secret,'response',[signature,result.items])))return reject();
  return result.items.map((r,j)=>{
    const order=items[j];
    const core='key requestedAt visibleAt errorAt complaintAt lostAt';
    if(!r||!(shape(r,core)||shape(r,core+' chatAt chatFailedAt'))||r.key!==order.key||
      ![r.requestedAt,r.visibleAt,r.errorAt,r.complaintAt,r.lostAt,r.chatAt??null,r.chatFailedAt??null].every(t=>t===null||
        iso(t)&&t>=order.claimedAt&&t<order.expiresAt&&Date.parse(t)<=Date.now()+30000)||
      r.visibleAt&&(!r.requestedAt||r.visibleAt<r.requestedAt))return null;
    return r;
  });
}
