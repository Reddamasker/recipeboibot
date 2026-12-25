// Only bounded aggregates cross the MAX bridge. No case IDs, text or orders.
import {config} from './config.js';
import {familyPeriod} from './family-link-stats.js';
import {supportStats} from './support-events.js';

const allowedOrigin='https://recipeboibot-max.89-223-123-75.sslip.io';
const fields=['open','submit','saved','repeat','error','status','week_request','week_sent','week_denied','week_error','avgMs'];
const count=n=>Number.isSafeInteger(n)&&n>=0;
const exact=(obj,keys)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
export function validMaxSupport(data) {
  const c=data?.channels?.max;
  return exact(data,['since','channels']) && typeof data.since==='string' && data.since.length===24 &&
    Number.isFinite(Date.parse(data.since)) && new Date(data.since).toISOString()===data.since &&
    exact(data.channels,['max']) && exact(c,fields) &&
    fields.every(k=>k==='avgMs' ? (c[k]===null || (count(c[k])&&c[k]<=86400000)) : count(c[k]));
}

export function internalSupport(db,params,now=Date.now()) {
  const {start,end}=familyPeriod(params,now);
  return supportStats(db,start,Date.parse(end)+1);
}

export async function dashboardSupport(db,params,{origin=config.maxFunnelOrigin,token=config.maxFunnelToken,
  transport=fetch,now=Date.now(),readLocal=internalSupport}={}) {
  const platform=params.get('platform')||'all';
  const channel=(stats,key)=>stats?.channels?.[key]?{since:stats.since,...stats.channels[key]}:null;
  const answer={};
  if(platform!=='max'){
    const local=readLocal(db,params,now);
    answer.telegram=channel(local,'telegram');
    if(platform==='all')answer.site=channel(local,'site');
  }
  if(platform==='telegram')return answer;
  answer.max=null;
  if(origin!==allowedOrigin||!/^[A-Za-z0-9_-]{43,128}$/.test(token||''))return answer;
  try{
    const {from,to}=familyPeriod(params,now);
    const q=new URLSearchParams({period:'custom',from,to});
    const res=await transport(origin+'/api/internal/support-stats?'+q,{redirect:'error',signal:AbortSignal.timeout(3000),
      headers:{authorization:'Bearer '+token}});
    if(!res.ok)return answer;
    const body=await res.json();
    if(validMaxSupport(body))answer.max=channel(body,'max');
  }catch{ /* Absence remains explicit, without affecting order visibility. */ }
  return answer;
}
