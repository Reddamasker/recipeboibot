// Isolated test checkout -> authenticated MAX. Dedicated key, no production
// payment credentials. Read-only probe deliberately imports no database.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

const key = process.env.FAMILY_MAX_BRIDGE_KEY || '';
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const familyBridgeConfigured = () => hex(key);
export const familyMaxBot = 'id500912857935_bot';
export const familyMaxClient = () => familyBridgeConfigured() && config.botPlatform === 'max' &&
  config.maxBotUsername === familyMaxBot && !config.testContour && !config.robokassaTest;
export const familyBridgePath = '/api/internal/family-max';
const endpoint = 'https://recipeboibot-test.89-223-123-75.sslip.io' + familyBridgePath;
const ttl = 30000;
const consumed = new Map();
const sha = value => createHash('sha256').update(value).digest('hex');
const mac = (side, data) => createHmac('sha256',Buffer.from(key,'hex'))
  .update('family-test-max-v1/'+side+'\n'+JSON.stringify(data)).digest('hex');
const same = (value, expected) => hex(value) && timingSafeEqual(Buffer.from(value), Buffer.from(expected));
const fail = (status=503) => Object.assign(Error('Семейное меню временно недоступно'),{status});

// Keep the bearer out of the persistent MAX inbox, even while delivery retries.
// A digest is accepted only from the signed server bridge, never as a public link.
export function sanitizeFamilyMaxEvent(event) {
  if (event.update_type!=='bot_started') return event;
  const { _familyMaxClaim, ...clean } = event;
  if (typeof event.payload!=='string' || !/^fm_/i.test(event.payload)) return clean;
  const match=event.payload.match(/^fm_([A-Za-z0-9_-]{43})$/);
  return {...clean,payload:'fm_claim',...(match?{_familyMaxClaim:sha(match[1])}:{})};
}

export async function receiveFamilyBridge(input,{claim,access,prices},now=Date.now()) {
  if (!familyBridgeConfigured() || !input || typeof input!=='object' || Array.isArray(input)) return null;
  const {op,owner,internal,digest,time,nonce,signature} = input;
  if (Object.keys(input).length!==7 || !['probe','claim','access'].includes(op) ||
      (op==='probe'?owner!==''||internal!==false:!hex(owner)) || typeof internal!=='boolean' ||
      (op==='claim'?!hex(digest):digest!=='') ||
      !Number.isSafeInteger(time) || Math.abs(time-now)>ttl || !hex(nonce) ||
      !same(signature,mac('request',{op,owner,internal,digest,time,nonce}))) return null;
  for (const [id,until] of consumed) if (until<now) consumed.delete(id);
  if (consumed.has(nonce) || consumed.size>=4096) return null;
  consumed.set(nonce,time+ttl);
  let result;
  try {
    if (op==='probe') {
      const feed=await prices();
      result={ok:true,prices:!!feed,stores:feed?.stores?.length||0};
    } else {
      const order=op==='claim'?claim(owner,digest,internal,new Date(now)):access(owner,new Date(now));
      if (!order) throw fail(404);
      // A claim needs only a receipt. The Mini App fetches the actual plan later.
      result=op==='claim'?{id:order.id,expiresAt:order.expiresAt}:{access:order,prices:await prices()};
    }
  } catch (error) {
    result={error:[404,409,410].includes(error.status)?error.status:503};
  }
  return {result,signature:mac('response',[signature,result])};
}

async function exchange(op,owner='',internal=false,digest='',transport=fetch) {
  if (!familyMaxClient()) throw fail(404);
  const fields={op,owner,internal,digest,time:Date.now(),nonce:randomBytes(32).toString('hex')};
  const signature=mac('request',fields);
  let result;
  try {
    const response=await transport(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5500),
      headers:{'content-type':'application/json'},body:JSON.stringify({...fields,signature})});
    if (!response.ok) throw fail();
    const reply=await response.json();
    if (!same(reply?.signature,mac('response',[signature,reply?.result]))) throw fail();
    result=reply.result;
  } catch { throw fail(); }
  if (!result || typeof result!=='object') throw fail();
  if (result.error) throw fail([404,409,410].includes(result.error)?result.error:503);
  return result;
}

export async function probeFamilyMaxBridge() {
  const result=await exchange('probe');
  if (result.ok!==true || !Number.isInteger(result.stores)) throw fail();
  return {ok:true,prices:result.prices===true,stores:result.stores};
}

export async function queryFamilyMax(userId,internal,digest='',transport=fetch) {
  // The local UUID is random. Never transmit MAX identity, chat ID or profile.
  if (!/^[0-9a-f-]{36}$/.test(userId) || typeof internal!=='boolean' || (digest!==''&&!hex(digest))) throw fail(404);
  const result=await exchange(digest?'claim':'access',sha('family-max-owner-v1:'+userId),internal,digest,transport);
  const receipt=digest?result:result.access;
  if (!receipt || !/^[0-9a-f-]{36}$/.test(receipt.id) || !Number.isFinite(Date.parse(receipt.expiresAt))) throw fail();
  if (Date.parse(receipt.expiresAt)<=Date.now()) throw fail(410);
  return result;
}
