// The site selects paid orders, never a browser-provided account. MAX resolves
// the same opaque owner as the live entitlement bridge, inside its own database.
import {createHash} from 'node:crypto';
import {analyticsUserCondition,analyticsExcludedIds} from './analytics-exclusions.js';
import {familyPeriod,moscowDay} from './family-link-stats.js';
import {dishName,menuFields} from './menu-activity.js';
import {workspaceInteractionOutcomes,workspaceActions} from './workspace-analytics.js';
import {config} from './config.js';
import {addFulfillmentReport} from './family-fulfillment.js';

const pageSize=5, windowSize=80, maxScan=5000;
const hash=value=>createHash('sha256').update(value).digest('hex');
const alias=id=>hash('family-report/order/'+id).slice(0,16);
const stamp=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const shape=(o,names)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===names.split(' ').sort().join(',');
const fail=()=>{throw Object.assign(Error('Проверьте параметры отчёта'),{status:400});};
const totals=['sessions','days','recipes','shopping','swaps','checks','writes','errors','dropped'];
const actions=Object.values(workspaceActions).flat();
const features=Object.keys(workspaceActions);
const kinds=Object.keys(workspaceInteractionOutcomes).filter(k=>k.startsWith('family_')||k.startsWith('groceries_'));
const signals=['menu_observation','menu_saved','workspace_interaction','workspace_view','workspace_action','workspace_saved','client_error','telemetry_health'];
const validatePoint=p=>{
  if(!shape(p,'at kind result menu ms')||!stamp(p.at)||!(p.ms===null||integer(p.ms)&&p.ms<=86400000))return false;
  const {kind,result,menu}=p;
  if(kind==='menu_observation')return menu!==null&&result==='visible'&&!!menuFields({menu,event:kind,step:'other'});
  if(kinds.includes(kind))return workspaceInteractionOutcomes[kind].includes(result)&&
    (menu===null||!!menuFields({menu,event:'workspace_interaction',kind,step:'other'}));
  if(menu!==null)return kind==='collections.saveCatalog'&&['started','success'].includes(result)&&
    !!menuFields({menu,event:'workspace_action',step:'collection',action:kind,outcome:'started'});
  return (kind==='menu_saved'&&result==='success')||(kind==='client_error'&&result==='error')||
    (features.includes(kind)&&result==='visible')||(actions.includes(kind)&&['started','error','success','cancelled'].includes(result));
};
function point(row,d){
  const {event,created_at:at,duration_ms:ms}=row;
  const kind=event==='workspace_interaction'?d.kind:event==='workspace_view'?d.feature:
    event==='workspace_action'||event==='workspace_saved'?d.action:event;
  const result=event==='menu_observation'||event==='workspace_view'?'visible':
    event==='workspace_saved'||event==='menu_saved'?'success':event==='client_error'?'error':d.outcome;
  const p={at,kind,result,menu:d.menu??null,ms};
  try{return validatePoint(p)?p:null;}catch{return null;}
}
function usage(db,uid,item){
  const {after,before,key,offset}=item;
  const since=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='menu_activity_since'").get()?.value;
  if(!stamp(since))return null;
  const rows=db.prepare(`SELECT event,detail_json,created_at,duration_ms,flow_id FROM product_events
    WHERE user_id=? AND created_at>=? AND created_at<? AND event IN (${signals.map(()=>'?').join(',')})
    ORDER BY created_at DESC,rowid DESC LIMIT ?`).all(uid,after,before,...signals,maxScan+1);
  const clipped=rows.length>maxScan;
  if(clipped)rows.pop();
  const counts=Object.fromEntries(totals.map(k=>[k,0])),days=new Set(),points=[];
  let previous=null;
  const saves=new Map(),seen=new Set();
  for(const row of rows){
    let d;try{d=JSON.parse(row.detail_json);}catch{continue;}
    if(row.event==='telemetry_health'){
      if(integer(d?.dropped))counts.dropped=Math.max(counts.dropped,d.dropped);
      continue;
    }
    // A client success and a server commit describe one workspace operation.
    if(!d||row.event==='workspace_action'&&d.outcome==='success')continue;
    const p=point(row,d);if(!p)continue;
    if(row.flow_id){
      const fingerprint=[row.flow_id,p.kind,p.result].join('/');
      if(seen.has(fingerprint))continue;
      seen.add(fingerprint);
    }
    if(p.kind==='collections.saveCatalog'&&row.flow_id){
      const pair=saves.get(row.flow_id)||{};
      if(p.result==='success')pair.saved=p;
      if(p.result==='started')pair.menu=p.menu;
      if(pair.menu&&pair.saved)pair.saved.menu=pair.menu;
      saves.set(row.flow_id,pair);
    }
    const t=Date.parse(p.at);
    if(previous===null||previous-t>=1800000)counts.sessions++;
    previous=t;days.add(moscowDay(t));
    if(p.result==='visible'){
      if(p.kind==='family_recipe')counts.recipes++;
      if(p.kind==='family_groceries')counts.shopping++;
      if(p.kind==='family_swap')counts.swaps++;
      if(p.kind==='family_check')counts.checks++;
    }
    if(p.kind==='menu_saved')counts.writes++;
    if(p.result==='error')counts.errors++;
    points.push(p);
  }
  counts.days=days.size;
  // Read only persisted versions and checkmark counts. Never return the plan.
  const edits=db.prepare(`SELECT scope,version,json_array_length(data_json,'$.checked') checked
    FROM menu_week_edits WHERE user_id=?`).all(uid).filter(r=>alias(r.scope)===key);
  return {key,since,counts,clipped,total:points.length,offset,events:points.slice(offset,offset+windowSize),
    revisions:edits.reduce((n,r)=>n+r.version,0),checked:edits.reduce((n,r)=>n+(r.checked||0),0)};
}
export function maxUsage(db,input){
  if(!shape(input,'version items')||input.version!==1||!Array.isArray(input.items)||!input.items.length||input.items.length>pageSize)return fail();
  for(const i of input.items)if(!shape(i,'key owner after before offset')||!/^([a-f0-9]{64})$/.test(i.owner)||
    !/^[a-f0-9]{16}$/.test(i.key)||!stamp(i.after)||!stamp(i.before)||i.after>=i.before||
    Date.parse(i.before)-Date.parse(i.after)>38*86400000||!integer(i.offset)||i.offset>=maxScan)return fail();
  const owners=new Map(db.prepare(`SELECT u.id FROM family_live_max_access a JOIN users u ON a.user_id=u.id
    WHERE ${analyticsUserCondition}`).all(...analyticsExcludedIds).map(r=>[hash('family-live-owner-v1:'+r.id),r.id]));
  return {version:1,items:input.items.map(i=>owners.has(i.owner)?usage(db,owners.get(i.owner),i):null)};
}
export function validMaxUsage(body,requests){
  try{
    return shape(body,'version items')&&body.version===1&&Array.isArray(body.items)&&body.items.length===requests.length&&
      body.items.every((r,i)=>{
        if(r===null)return true;
        const q=requests[i];
        return shape(r,'key since counts clipped total offset events revisions checked')&&r.key===q.key&&stamp(r.since)&&
          shape(r.counts,totals.join(' '))&&totals.every(k=>integer(r.counts[k])&&r.counts[k]<=(k==='dropped'?86400000:r.total))&&
          integer(r.revisions)&&integer(r.checked)&&typeof r.clipped==='boolean'&&integer(r.total)&&r.total<=maxScan&&
          r.offset===q.offset&&Array.isArray(r.events)&&r.events.length===Math.min(windowSize,Math.max(0,r.total-r.offset))&&
          r.events.every((p,j)=>validatePoint(p)&&p.at>=q.after&&p.at<q.before&&(!j||p.at<=r.events[j-1].at));
      });
  }catch{return false;}
}
async function remoteUsage(items,{transport=fetch,origin=config.maxFunnelOrigin,token=config.maxFunnelToken}){
  if(origin!=='https://recipeboibot-max.89-223-123-75.sslip.io'||!/^[A-Za-z0-9_-]{43,128}$/.test(token))throw Error('configuration');
  const response=await transport(origin+'/api/internal/family-usage',{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({version:1,items})});
  if(!response.ok)throw Error('unavailable');
  const chunks=[];let size=0;
  for await(const part of response.body){
    size+=part.byteLength;if(size>256000)throw Error('size');chunks.push(part);
  }
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!validMaxUsage(body,items))throw Error('schema');
  return body.items;
}
export async function familyUsage(db,params,options={}){
  const now=options.now??Date.now(),{start,end,from,to}=familyPeriod(params,now);
  const source=params.get('source')||'all',platform=params.get('platform')||'all';
  const page=Number(params.get('page')||0),offset=Number(params.get('offset')||0),selected=params.get('key');
  if(!['all','site','bot','budget','list','tagged'].includes(source)||!['all','telegram','max'].includes(platform)||
    !integer(page)||page>100000||!integer(offset)||offset>=maxScan||offset%windowSize||
    (selected!==null&&!/^[a-f0-9]{16}$/.test(selected))||offset&&!selected)return fail();
  const where=`FROM family_web_orders o LEFT JOIN users u ON u.id=o.user_id
    LEFT JOIN family_web_max_orders m ON m.order_id=o.id LEFT JOIN family_order_editions e ON e.order_id=o.id
    WHERE o.mode='live' AND o.created_at BETWEEN ? AND ? AND o.paid_at BETWEEN o.created_at AND ?
    AND ((o.user_id IS NULL AND o.claimed_at IS NULL) OR (${analyticsUserCondition}) OR m.internal=0)
    ${source==='bot'?"AND o.browser_hash LIKE 'bot:%'":source==='site'?"AND o.browser_hash NOT LIKE 'bot:%'":source==='tagged'?'AND e.edition IS NOT NULL':['budget','list'].includes(source)?'AND e.edition=?':''}
    ${platform==='all'?'':platform==='max'?'AND m.order_id IS NOT NULL':'AND m.order_id IS NULL'}`;
  const at=new Date(now).toISOString();
  const args=[start,end,at,...analyticsExcludedIds,...(['budget','list'].includes(source)?[source]:[])];
  const total=db.prepare('SELECT count(*) n '+where).get(...args).n;
  const rows=db.prepare(`SELECT o.id,o.user_id,m.owner_hash,m.order_id IS NOT NULL is_max,o.paid_at,o.claimed_at,o.expires_at,o.amount_kopeks,
    o.browser_hash LIKE 'bot:%' inbot,e.edition,
    (SELECT MIN(n.claimed_at) FROM family_web_orders n LEFT JOIN family_web_max_orders nm ON nm.order_id=n.id
      WHERE n.mode='live' AND (n.user_id=o.user_id OR nm.owner_hash=m.owner_hash)
      AND n.paid_at>o.paid_at AND n.claimed_at IS NOT NULL) next_claim
    ${where} ORDER BY o.paid_at DESC,o.id LIMIT ? OFFSET ?`).all(...args,pageSize,page*pageSize);
  const remote=[],items=[];
  for(const r of rows){
    const key=alias(r.id),max=!!r.is_max;
    const row={key,platform:max?'max':'telegram',source:r.inbot?'bot':r.edition||'site',
      paid:r.paid_at,claimed:r.claimed_at,amount:r.amount_kopeks,usage:null};
    items.push(row);
    if(!row.claimed)continue;
    const before=[r.expires_at,r.next_claim,new Date(now+1).toISOString()].filter(Boolean).sort()[0];
    if(before<=row.claimed)continue;
    const q={key,after:row.claimed,before,offset:selected===key?offset:0};
    if(max&&r.owner_hash)remote.push({...q,owner:r.owner_hash});
    else if(r.user_id)row.usage=usage(db,r.user_id,q);
  }
  if(remote.length){
    try{
      const answer=await remoteUsage(remote,options);
      for(const row of items)if(row.platform==='max')row.usage=answer.find(r=>r?.key===row.key)??null;
    }catch{/* The paid order remains visible even if the MAX report is unavailable. */}
  }
  for(const row of items)for(const p of row.usage?.events||[]){
    if(p.menu?.dish!==undefined)p.title=dishName(p.menu.dish);
  }
  return addFulfillmentReport(db,{from,to,at,source,platform,page,total,pageSize,windowSize,items},params,{start,end,now});
}
