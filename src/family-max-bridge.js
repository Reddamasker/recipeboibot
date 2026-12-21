// Each checkout has its own signing key, domain and owner namespace. A verifier
// selects the contour from its own configuration, never from an HTTP parameter.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

const key = live => (live ? process.env.FAMILY_LIVE_MAX_BRIDGE_KEY : process.env.FAMILY_MAX_BRIDGE_KEY) || '';
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const familyBridgeConfigured = (live=false) => hex(key(live)) && (!live || key(true)!==key(false));
export const familyMaxBot = 'id500912857935_bot';
export const familyMaxClient = () => (familyBridgeConfigured() || familyBridgeConfigured(true)) && config.botPlatform === 'max' &&
  config.maxBotUsername === familyMaxBot && !config.testContour && !config.robokassaTest;
export const familyBridgePath = '/api/internal/family-max';
const endpoint = live => (live?'https://recipeboibot.89-223-123-75.sslip.io':'https://recipeboibot-test.89-223-123-75.sslip.io') + familyBridgePath;
const ttl = 30000;
const consumed = new Map();
const sha = value => createHash('sha256').update(value).digest('hex');
const mac = (live, side, data) => createHmac('sha256',Buffer.from(key(live),'hex'))
  .update((live?'family-live-max-v1/':'family-test-max-v1/')+side+'\n'+JSON.stringify(data)).digest('hex');
const same = (value, expected) => hex(value) && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
const fail = (status=503) => Object.assign(Error('Семейное меню временно недоступно'),{status});

// Keep the bearer out of the persistent MAX inbox, even while delivery retries.
// A digest is accepted only from the signed server bridge, never as a public link.
export function sanitizeFamilyMaxEvent(event) {
  if (event.update_type!=='bot_started') return event;
  const { _familyMaxClaim, ...clean } = event;
  if (typeof event.payload!=='string' || !/^f[ml]_/i.test(event.payload)) return clean;
  const match=event.payload.match(/^(fm|fl)_([A-Za-z0-9_-]{43})$/);
  return {...clean,payload:event.payload.startsWith('fl_')?'fl_claim':'fm_claim',...(match?{_familyMaxClaim:sha(match[2])}:{})};
}

export async function receiveFamilyBridge(input,{claim,access,prices,checkout,live=false},now=Date.now()) {
  if (!familyBridgeConfigured(live) || !input || typeof input!=='object' || Array.isArray(input)) return null;
  const {op,owner,internal,digest,time,nonce,signature} = input;
  const purchase=op==='checkout';
  if (Object.keys(input).length!==(purchase?8:7) || !['probe','prices','claim','access','checkout'].includes(op) ||
      (purchase && (!live || !input.order || !checkout || digest!==sha(JSON.stringify(input.order)))) ||
      (op==='probe'||op==='prices'?owner!==''||internal!==false:!hex(owner)) || typeof internal!=='boolean' ||
      (op==='claim'||purchase?!hex(digest):digest!=='') ||
      !Number.isSafeInteger(time) || Math.abs(time-now)>ttl || !hex(nonce) ||
      !same(signature,mac(live,'request',{op,owner,internal,digest,time,nonce}))) return null;
  for (const [id,until] of consumed) if (until<now) consumed.delete(id);
  if (consumed.has(nonce) || consumed.size>=4096) return null;
  consumed.set(nonce,time+ttl);
  let result;
  try {
    if (purchase) {
      result=await checkout({id:owner,internal},input.order);
    } else if (op==='prices') {
      result={prices:await prices()};
    } else if (op==='probe') {
      const feed=await prices();
      result={ok:true,prices:!!feed,stores:feed?.stores?.length||0};
    } else {
      const order=op==='claim'?claim(owner,digest,internal,new Date(now)):access(owner,new Date(now));
      if (!order) throw fail(404);
      // A claim needs only a receipt. The Mini App fetches the actual plan later.
      result=op==='claim'?{id:order.id,expiresAt:order.expiresAt}:{access:order,prices:await prices()};
    }
  } catch (error) {
    result={error:[400,404,409,410,429].includes(error.status)?error.status:503};
  }
  return {result,signature:mac(live,'response',[signature,result])};
}

async function exchange(op,owner='',internal=false,digest='',transport=fetch,live=false,order) {
  if (!familyMaxClient() || !familyBridgeConfigured(live)) throw fail(404);
  const fields={op,owner,internal,digest,time:Date.now(),nonce:randomBytes(32).toString('hex')};
  const signature=mac(live,'request',fields);
  let result;
  try {
    const response=await transport(endpoint(live),{method:'POST',redirect:'error',signal:AbortSignal.timeout(5500),
      headers:{'content-type':'application/json'},body:JSON.stringify({...fields,signature,order})});
    if (!response.ok) throw fail();
    const reply=await response.json();
    if (!same(reply?.signature,mac(live,'response',[signature,reply?.result]))) throw fail();
    result=reply.result;
  } catch { throw fail(); }
  if (!result || typeof result!=='object') throw fail();
  if (result.error) throw fail([400,404,409,410,429].includes(result.error)?result.error:503);
  return result;
}

// A public price snapshot has no account, order or menu. Share the request
// across simultaneous calendar opens, never the result of an access request.
let snapshot, refreshAt=0;
export async function maxMenuPrices() {
  if (!familyMaxClient() || !familyBridgeConfigured(true)) return null;
  if (!snapshot || Date.now()>=refreshAt) {
    refreshAt=Date.now()+300000;
    snapshot=exchange('prices','',false,'',fetch,true).then(r=>r.prices).catch(()=>null);
  }
  const prices=await snapshot;
  if(!prices)refreshAt=Math.min(refreshAt,Date.now()+15000);
  return prices;
}

export async function probeFamilyMaxBridge(live=false) {
  const result=await exchange('probe','',false,'',fetch,live);
  if (result.ok!==true || !Number.isInteger(result.stores)) throw fail();
  return {ok:true,prices:result.prices===true,stores:result.stores};
}

export function purchaseFamilyMax(userId,internal,order,transport=fetch) {
  if(!/^[0-9a-f-]{36}$/.test(userId)||typeof internal!=='boolean'||!order)throw fail(400);
  return exchange('checkout',sha('family-live-owner-v1:'+userId),internal,sha(JSON.stringify(order)),transport,true,order);
}

export async function queryFamilyMax(userId,internal,digest='',transport=fetch,live=false) {
  // The local UUID is random. Never transmit MAX identity, chat ID or profile.
  if (!/^[0-9a-f-]{36}$/.test(userId) || typeof internal!=='boolean' || (digest!==''&&!hex(digest))) throw fail(404);
  const result=await exchange(digest?'claim':'access',sha((live?'family-live-owner-v1:':'family-max-owner-v1:')+userId),internal,digest,transport,live);
  const receipt=digest?result:result.access;
  if (!receipt || !/^[0-9a-f-]{36}$/.test(receipt.id) || !Number.isFinite(Date.parse(receipt.expiresAt))) throw fail();
  if (Date.parse(receipt.expiresAt)<=Date.now()) throw fail(410);
  return result;
}
