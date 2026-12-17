import { db } from './db.js';
import { config } from './config.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { collectionAd } from './my-recipes-campaign.js';
import { linkedVisits, menuIntents, spendReader } from './offer-comparison.js';

const readers={search:spendReader({network:'SEARCH'}),context:spendReader({network:'AD_NETWORK'})};
const DAY=86400000;
const day=t=>new Date(t+10800000).toISOString().slice(0,10);
const iso=x=>typeof x==='string' && Number.isFinite(Date.parse(x)) && new Date(x).toISOString()===x;
const plus=(at,n)=>new Date(Date.parse(at)+DAY*n).toISOString();
const min=(a,b)=>a<b?a:b;
const fail=()=>{throw Object.assign(Error('Invalid menu cohort'),{status:400});};
const originMax='https://recipeboibot-max.89-223-123-75.sslip.io';

// Only an immutable new-account acquisition can earn credit. The MAX bridge receives
// random visit tokens and times, never Yclid, ad IDs or account identifiers.
export function menuSnapshot(visits,now) {
  if(!iso(now)||!Array.isArray(visits)||visits.length>450 ||
    visits.some(v=>!v||!iso(v.at)||v.at>now||!['site-landing',collectionAd.slug].includes(v.campaign)||
      typeof v.token!=='string'||!/^[A-Za-z0-9_-]{24}$/.test(v.token))||
    new Set(visits.map(v=>v.token)).size!==visits.length)fail();
  const since=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='menu_intent_since'").get()?.value;
  if(!iso(since))throw Error('Missing menu tracking');
  const first=db.prepare(`SELECT a.user_id,a.started_at FROM acquisition_starts a JOIN users u ON u.id=a.user_id
    WHERE a.click_token=? AND a.campaign=? AND a.is_returning=0 AND a.started_at BETWEEN ? AND ?
    AND ${analyticsUserCondition} ORDER BY a.started_at,a.user_id LIMIT 1`);
  const internal=db.prepare(`SELECT MIN(CASE WHEN ${analyticsUserCondition} THEN 0 ELSE 1 END) AS flag
    FROM tagged_bot_starts t JOIN users u ON u.id=t.user_id
    WHERE t.click_token=? AND t.campaign=? AND t.started_at BETWEEN ? AND ?`);
  const saved=db.prepare(`SELECT MIN(o.created_at) AS at FROM product_events e
    JOIN recipe_workspace_operations o ON o.user_id=e.user_id AND o.operation_id=e.flow_id
    WHERE e.user_id=? AND e.event='workspace_saved' AND e.created_at<=?
    AND json_extract(e.detail_json,'$.milestone')=? AND json_extract(o.result_json,'$.changed')=1
    AND json_extract(o.result_json,'$.count')>0`);
  const viewed=db.prepare(`SELECT 1 FROM product_events WHERE user_id=:uid AND event IN ('screen_view','workspace_view')
    AND created_at>=:lo AND created_at<:hi AND created_at<=:now
    UNION ALL SELECT 1 FROM recipe_engagement WHERE user_id=:uid AND event='recipe_opened'
    AND created_at>=:lo AND created_at<:hi AND created_at<=:now LIMIT 1`);
  return {version:1,platform:config.botPlatform,since,now,rows:visits.map(v=>{
    const end=min(now,plus(v.at,1));
    const a=first.get(v.token,v.campaign,v.at,end,...analyticsExcludedIds);
    const row={token:v.token,internal:false,start:null,meal:false,list:false,d7:false};
    if(!a){
      row.internal=Boolean(internal.get(...analyticsExcludedIds,v.token,v.campaign,v.at,now).flag);
      return row;
    }
    row.start=a.started_at;
    const meal=saved.get(a.user_id,end,'meal').at;
    const list=saved.get(a.user_id,end,'list').at;
    row.meal=Boolean(meal && meal>=row.start && meal<=end);
    row.list=Boolean(row.meal && list && list>=meal && list<=end);
    const lo=plus(row.start,7),hi=plus(row.start,8);
    if(now>=hi)row.d7=!!viewed.get({uid:a.user_id,lo,hi,now});
    return row;
  })};
}

export function validateMenu(data,visits,platform,now) {
  if(data?.version!==1||data.platform!==platform||!iso(data.since)||data.now!==now||
    !Array.isArray(data.rows)||data.rows.length!==visits.length)fail();
  const pending=new Map(visits.map(v=>[v.token,v.at]));
  for(const row of data.rows){
    const at=pending.get(row?.token);
    if(!at||!pending.delete(row.token)||at<data.since||
      !['internal','meal','list','d7'].every(key=>typeof row[key]==='boolean')||
      (row.start!==null&&(!iso(row.start)||row.start<at||row.start>min(now,plus(at,1))||row.internal))||
      ((row.meal||row.list||row.d7)&&!row.start)||(row.list&&!row.meal)||(row.d7&&plus(row.start,8)>now))fail();
  }
}

async function outcomes(platform,visits,now,{origin,token,transport}){
  const local=platform==='telegram';
  if(!local && (config.botPlatform!=='telegram'||config.testContour||origin!==originMax||
    !/^[A-Za-z0-9_-]{43,128}$/.test(token)))throw Error('Missing bridge');
  if(visits.length>10000)fail();
  const result=new Map(), signal=AbortSignal.timeout(10000);
  for(let i=0;i<visits.length||!i;i+=400){
    const part=visits.slice(i,i+400).map(v=>({token:v[platform+'Token'],at:v.opened_at,campaign:v.source}));
    let data;
    if(local)data=menuSnapshot(part,now);
    else {
      const response=await transport(origin+'/api/internal/menu-intents',{method:'POST',redirect:'error',signal,
        headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({visits:part,now})});
      if(!response.ok)throw Error('MAX unavailable');
      const body=await response.text();
      if(body.length>200000)fail();
      data=JSON.parse(body);
    }
    validateMenu(data,part,platform,now);
    for(const row of data.rows){
      if(result.has(row.token))fail();
      result.set(row.token,row);
    }
  }
  return result;
}

export async function menuReport(filters,{now=new Date().toISOString(),placement="search",reader=readers[placement],transport=fetch,
  origin=config.maxFunnelOrigin,token=config.maxFunnelToken}={}){
  if(!['search','context'].includes(placement))fail();
  const today=day(Date.parse(now));
  const from=filters.from<'2026-12-17'?'2026-12-17':filters.from,to=min(filters.to,today);
  if(filters.campaign!==collectionAd.slug || from>to)return {outside:true};
  // Complete MSK days only. A start can occur up to 24h after arrival.
  const closed=min(to,day(Date.parse(now)-2*DAY)),retained=min(to,day(Date.parse(now)-10*DAY));
  const all=linkedVisits(from,to,now,true).filter(v=>v.term.endsWith('-'+placement));
  const visits=all.filter(v=>menuIntents.some(a=>a.id===v.ad && a.group===v.grp && a.term+'-'+placement===v.term));
  const platforms=['telegram','max'];
  const [live,mature,...sources]=await Promise.all([reader(from,to),closed>=from&&closed!==to?reader(from,closed):null,
    ...platforms.map(p=>outcomes(p,visits,now,{origin,token,transport}).catch(()=>null))]);
  const ready=sources.every(Boolean);
  const rows=menuIntents.map(a=>{
    const stat=live?.[a.id],cost=(closed===to?live:mature)?.[a.id];
    const count=ready&&closed>=from?0:null,ret=ready&&retained>=from?0:null;
    return {name:a.name,id:a.id,impressions:stat?.impressions??null,clicks:stat?.clicks??null,kopecks:stat?.kopecks??null,
      visits:0,missing:0,liveStarts:ready?0:null,liveMeals:ready?0:null,liveLists:ready?0:null,
      cost:cost?.kopecks??null,starts:count,meals:count,lists:count,base:ret,returns:ret};
  });
  const attributed=new Map();
  for(const v of visits){
    const row=rows.find(r=>r.id===v.ad);
    const outcomes=platforms.map((p,i)=>sources[i]?.get(v[p+'Token']));
    const hit=outcomes.filter(x=>x?.start).sort((a,b)=>a.start.localeCompare(b.start))[0];
    if(!hit && outcomes.some(o=>o?.internal))continue;
    row.visits++;
    if(!/^[1-9]\d{0,127}$/.test(v.yc||'')){row.missing++;continue;}
    if(!ready||!hit)continue;
    if(!attributed.has(v.yc)||attributed.get(v.yc).hit.start>hit.start)
      attributed.set(v.yc,{row,hit,date:day(Date.parse(v.opened_at))});
  }
  for(const {row,hit,date} of attributed.values()){
    row.liveStarts++;row.liveMeals+=Number(hit.meal);row.liveLists+=Number(hit.list);
    if(date<=closed){row.starts++;row.meals+=Number(hit.meal);row.lists+=Number(hit.list);}
    if(date<=retained){row.base++;row.returns+=Number(hit.d7);}
  }
  return {from,to,placement,generatedAt:now,closed:closed>=from?closed:null,retained:retained>=from?retained:null,
    directReady:!!live && (closed<from||closed===to||!!mature),unmatched:all.length-visits.length,
    unavailable:platforms.filter((_,i)=>!sources[i]),rows};
}
