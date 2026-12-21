// Landing diagnostics only. Neither provider messages nor journal entries can settle an invoice.
import {createHash} from 'node:crypto';
import {analyticsExcludedIds, analyticsUserCondition} from './analytics-exclusions.js';

const sdkHash='OnDj2Ak8m0n6Kp9hjryu4dlXoNpuOvwrPgtMOO7tFxEx5YXxsTTU1AO7y+GUzmbD';
const sdkURL='https://auth.robokassa.ru/Merchant/bundle/robokassa_iframe.js';
let sdk;
// The provider script has access to the page. Only serve the reviewed version, even if upstream changes.
export async function familyWidgetScript(transport=fetch) {
  if(!sdk) sdk=(async()=>{
    const r=await transport(sdkURL,{redirect:'error',signal:AbortSignal.timeout(6000)});
    if(!r.ok)throw Error('Widget unavailable');
    const bytes=Buffer.from(await r.arrayBuffer());
    if(createHash('sha384').update(bytes).digest('base64')!==sdkHash)throw Error('Widget changed');
    return bytes;
  })().catch(error=>{sdk=undefined;throw error;});
  return sdk;
}

const day=86400000;
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const values={
  launch:[''],window:[''],close:['started','not_started','unknown'],fail:[''],success:[''],
  error:['sdk','fields','frame'],leave:[''],fallback:[''],survey:[''],
  answer:['price','method','email','technical','later','other','skip']
};
function journal(mode){
  if(mode==='test')return 'family_test_widget';
  if(mode==='live')return 'family_live_widget';
  throw Error('Unsupported checkout mode');
}

export function setupFamilyWidget(db,mode){
  const table=journal(mode);
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
    order_id TEXT NOT NULL REFERENCES family_web_orders(id) ON DELETE CASCADE,
    run TEXT NOT NULL, action TEXT NOT NULL, value TEXT NOT NULL, elapsed INTEGER,
    attempt INTEGER NOT NULL, dropped INTEGER NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(order_id,run,action));
    CREATE INDEX IF NOT EXISTS ${table}_time ON ${table}(created_at)`);
  db.prepare(`INSERT OR IGNORE INTO product_analytics_metadata VALUES('${table}_since',?)`).run(new Date().toISOString());
  const clean=()=>db.prepare(`DELETE FROM ${table} WHERE created_at<?`).run(new Date(Date.now()-30*day).toISOString());
  clean();
  setInterval(()=>{try{clean();}catch{console.warn('family_widget_retention_failed');}},3600000).unref();
}
export function recordFamilyWidget(db,event,mode){
  const table=journal(mode);
  const {id,run,action,value,elapsed,attempt,dropped}=event;
  if(Object.keys(event).some(k=>!['id','checkoutKey','run','action','value','elapsed','attempt','dropped'].includes(k)) ||
      typeof run!=='string'||!idPattern.test(run)||typeof action!=='string'||!Object.hasOwn(values,action)||
      !values[action].includes(value)||!Number.isInteger(attempt)||attempt<1||attempt>3||
      !Number.isInteger(dropped)||dropped<0||dropped>12||
      (elapsed!==null&&(!Number.isInteger(elapsed)||elapsed<0||elapsed>day))||
      (['launch','survey','answer','fallback'].includes(action)&&elapsed!==null))return false;
  const now=new Date();
  db.prepare(`INSERT OR IGNORE INTO ${table}
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM family_web_orders WHERE mode=? AND id=? AND created_at>=?)
    AND (EXISTS(SELECT 1 FROM ${table} WHERE order_id=? AND run=?)
      OR (SELECT COUNT(DISTINCT run) FROM ${table} WHERE order_id=?)<20)`)
    .run(id,run,action,value,elapsed,attempt,dropped,now.toISOString(),mode,id,new Date(+now-2*day).toISOString(),id,run,id);
  return !!db.prepare(`SELECT 1 FROM ${table} WHERE order_id=? AND run=? AND action=? AND value=? AND elapsed IS ?`)
    .get(id,run,action,value,elapsed);
}

export function familyWidgetReport(db,at,mode,orderId=null){
  const table=journal(mode);
  const since=db.prepare(`SELECT value FROM product_analytics_metadata WHERE key='${table}_since'`).get()?.value;
  if(!since||since>at)return null;
  const from=new Date(Math.max(Date.parse(since),Date.parse(at)-30*day)).toISOString();
  const runs=new Map();
  for(const row of db.prepare(`SELECT w.*,o.created_at AS placed,o.paid_at, m.order_id IS NOT NULL AS in_max
    FROM ${table} w JOIN family_web_orders o ON o.id=w.order_id
    LEFT JOIN family_web_max_orders m ON m.order_id=o.id LEFT JOIN users u ON u.id=o.user_id
    WHERE o.mode=? AND w.created_at BETWEEN ? AND ? ${orderId?'AND w.order_id=?':''} AND
    ((o.user_id IS NULL AND o.claimed_at IS NULL) OR (${analyticsUserCondition}) OR (m.owner_hash IS NOT NULL AND m.internal=0))
    ORDER BY w.created_at,w.rowid`).iterate(mode,from,at,...(orderId?[orderId]:[]),...analyticsExcludedIds)){
    const key=row.order_id+row.run;
    if(!runs.has(key))runs.set(key,{at:row.created_at,placed:row.placed,platform:row.in_max?'MAX':'Telegram',
      paid:!!row.paid_at&&row.paid_at<=at,events:{},retries:0,dropped:0,ms:null});
    const r=runs.get(key);
    r.events[row.action]=row.value||true;
    if(row.attempt>1)r.retries++;
    r.dropped=Math.max(r.dropped,row.dropped);
    if(['close','fail','success','leave'].includes(row.action)&&row.elapsed!==null)r.ms=row.elapsed;
  }
  const rows=[...runs.values()].reverse();
  if(orderId)return rows.map(({at,events,ms})=>({at,events,ms}));
  const count=fn=>rows.filter(r=>fn(r.events)).length;
  const times=rows.map(r=>r.ms).filter(Number.isInteger).sort((a,b)=>a-b);
  return {since,from,total:rows.length,windows:count(e=>e.window),closed:count(e=>e.close),started:count(e=>e.close==='started'),
    failed:count(e=>e.fail),errors:count(e=>e.error),success:count(e=>e.success),fallback:count(e=>e.fallback),
    surveys:count(e=>e.survey),answers:count(e=>e.answer&&e.answer!=='skip'),
    retries:rows.reduce((n,r)=>n+r.retries,0),dropped:rows.reduce((n,r)=>n+r.dropped,0),
    median:times[Math.ceil(times.length/2)-1]??null,rows:rows.slice(0,40)};
}
