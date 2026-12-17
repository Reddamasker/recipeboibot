import { db } from './db.js';
import { config } from './config.js';
import { collectionAd } from './my-recipes-campaign.js';
import { campaignJourneySnapshot, validateCampaignJourney } from './campaign-journey.js';
import { taggedStartSnapshot } from './tagged-bot-starts.js';
import { validateTaggedSnapshot } from './landing-start-outcomes.js';

// IDs exceed Number.MAX_SAFE_INTEGER. Never parse AdId as a number.
export const offers = [
  ['video','1930051997016212839','17816067903','5844159960'],
  ['collection','1930051997016212840','17816067904','5844159960'],
  ['menu','1930051997016212841','17816067905','5844159959']
].flatMap(([name,text,image,group])=>[{name,id:text,group,format:'responsive'},{name,id:image,group,format:'image'}]);
export const menuIntents=[
  {name:'ready',id:'1930059309196114823',group:'5845264392',term:'menu-ready'},
  {name:'planner',id:'1930059309196114824',group:'5845264468',term:'menu-planner'}
];
const spendAds=[...offers,...menuIntents];
const ids=new Map(spendAds.map(row=>[row.id,row]));
const since='2026-12-17';
const dayMs=86400000;
const day=t=>new Date(t+10800000).toISOString().slice(0,10);
const start=date=>Date.parse(date+'T00:00:00+03:00');
const directUrl='https://api.direct.yandex.com/json/v5/reports';

export function parseSpend(text) {
  const values=Object.fromEntries(spendAds.map(({id})=>[id,{impressions:0,clicks:0,kopecks:0}]));
  const [header,...lines]=text.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/);
  if(header!=='AdId\tImpressions\tClicks\tCost')throw Error('Incorrect columns');
  for(const line of lines){
    const fields=line.split('\t');
    const [id,impressions,clicks,cost]=fields;
    if(fields.length!==4 || !/^\d+$/.test(id))throw Error('Invalid report row');
    if(!ids.has(id))continue;
    if(![impressions,clicks].every(v=>/^\d+$/.test(v)&&Number.isSafeInteger(+v))||!/^\d+(?:\.\d{1,6})?$/.test(cost))throw Error('Invalid numbers');
    const row=values[id];
    row.impressions+=Number(impressions);
    row.clicks+=Number(clicks);
    row.kopecks+=Math.round(Number(cost)*100);
  }
  return values;
}

export function spendReader({network=null,transport=fetch,token=config.yandexDirectToken,login=config.yandexDirectLogin}={}){
  if(network!==null && !['SEARCH','AD_NETWORK'].includes(network))throw Error('Invalid placement');
  const pending=new Map();
  return function read(from,to){
    if(!token || !login)return null;
    const key=from+'_'+to;
    const old=pending.get(key);
    if(old && old.until>Date.now())return old.result;
    if(pending.size>=30)pending.delete(pending.keys().next().value);
    const result=(async()=>{
      const params={
        SelectionCriteria:{DateFrom:from,DateTo:to,Filter:[{Field:'CampaignId',Operator:'IN',Values:[String(collectionAd.id)]}]},
        FieldNames:['AdId','Impressions','Clicks','Cost'],ReportType:'CUSTOM_REPORT',DateRangeType:'CUSTOM_DATE',
        ReportName:'dishfinder-offers-'+(network?network+'-':'')+key,Format:'TSV',IncludeVAT:'YES'
      };
      if(network)params.SelectionCriteria.Filter.push({Field:'AdNetworkType',Operator:'EQUALS',Values:[network]});
      const response=await transport(directUrl,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10500),
        headers:{Authorization:'Bearer '+token,'Client-Login':login,'Accept-Language':'ru','Content-Type':'application/json',
          processingMode:'auto',skipReportHeader:'true',skipReportSummary:'true',returnMoneyInMicros:'false'},
        body:JSON.stringify({params})});
      if(response.status!==200)return null;
      return parseSpend(await response.text());
    })().catch(()=>null);
    pending.set(key,{result,until:Date.now()+60000});
    return result;
  };
}
export const spend=spendReader();

export function linkedVisits(from,to,now,menuOnly=false){
  // Read only approved campaign tags. Never send Yclid or any token to the browser.
  return db.prepare(`SELECT v.id, v.opened_at, COALESCE(v.campaign,'site-landing') AS source,
    json_extract(v.tags_json,'$.utm_content') AS ad,json_extract(v.tags_json,'$.utm_term') AS term,
    json_extract(v.tags_json,'$.adgroup_id') AS grp,json_extract(v.tags_json,'$.yclid') AS yc,
    v.telegram_clicked_at AS telegramAt, v.max_clicked_at AS maxAt,
    COALESCE(v.click_token,t.token) AS telegramToken, COALESCE(v.max_click_token,m.token) AS maxToken
    FROM landing_visits v
    LEFT JOIN landing_direct_links t ON t.visit_id=v.id AND t.platform='telegram'
    LEFT JOIN landing_direct_links m ON m.visit_id=v.id AND m.platform='max'
    WHERE v.opened_at>=? AND v.opened_at<? AND v.opened_at<=?
    AND json_extract(v.tags_json,'$.campaign_id')=? AND json_extract(v.tags_json,'$.campaign')=?
    AND json_extract(v.tags_json,'$.utm_source')='ya' AND json_extract(v.tags_json,'$.utm_medium')='cpc'
    AND json_extract(v.tags_json,'$.utm_campaign')='my_recipes_search_202612'
    AND json_extract(v.tags_json,'$.utm_term') IN (${menuOnly?"'menu-ready-search','menu-planner-search','menu-ready-context','menu-planner-context'":"'offer-video','offer-collection','offer-menu'"})
    ORDER BY v.opened_at,v.id`).all(new Date(start(from)).toISOString(),new Date(start(to)+dayMs).toISOString(),now,String(collectionAd.id),collectionAd.slug);
}

async function facts(visits,platform,now,{transport,origin,token}){
  const local=platform==='telegram';
  if(!local && (config.testContour || config.botPlatform!=='telegram' ||
      origin!=='https://recipeboibot-max.89-223-123-75.sslip.io'||!/^[A-Za-z0-9_-]{43,128}$/.test(token)))throw Error('Missing MAX');
  const batch=visits.filter(v=>v[platform+'Token']).map(v=>({token:v[platform+'Token'],at:v.opened_at,campaign:v.source}));
  if(batch.length>10000||batch.length!==visits.length)throw Error('Incomplete tracking');
  const signal=AbortSignal.timeout(8500);
  async function remote(path,body){
    const response=await transport(origin+'/api/internal/'+path,{method:'POST',redirect:'error',signal,
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Error('Bridge unavailable');
    const text=await response.text();
    if(text.length>256000)throw Error('Oversized bridge response');
    return JSON.parse(text);
  }
  const byToken=new Map();
  for(let i=0;i<batch.length||i===0;i+=450){
    const part=batch.slice(i,i+450);
    const tokens=part.map(c=>c.token);
    const [starts,journey]=local ? [taggedStartSnapshot(tokens),campaignJourneySnapshot(part,now)] :
      await Promise.all([remote('tagged-starts',{tokens}),remote('campaign-journey',{visits:part,now})]);
    validateTaggedSnapshot(starts,tokens,platform);
    validateCampaignJourney(journey,part,platform,now);
    const mapped=new Map(journey.rows.map(r=>[r.token,r]));
    const tagged=new Map(starts.rows.map(r=>[r.token,r]));
    for(const c of part){
      const f=mapped.get(c.token),s=tagged.get(c.token);
      if(!s||!f||(s.campaign&&s.campaign!==c.campaign))throw Error('Unmatched click token');
      const first=s.newAt && s.newAt>=c.at && s.newAt<=now ? s.newAt : null;
      if(first&&!f.stage)throw Error('Inconsistent snapshots');
      byToken.set(c.token,{first,stage:f.stage,internal:f.internal});
    }
  }
  return byToken;
}

export async function offerReport(filters,{now=new Date().toISOString(),reader=spend,transport=fetch,origin=config.maxFunnelOrigin,token=config.maxFunnelToken}={}){
  const today=day(Date.parse(now));
  const from=filters.from<since?since:filters.from,to=filters.to>today?today:filters.to;
  if(filters.campaign!==collectionAd.slug||from>to)return {outside:true};
  const source=linkedVisits(from,to,now);
  const visits=source.filter(v=>{const a=ids.get(v.ad);return a&&v.term==='offer-'+a.name&&v.grp===a.group});
  const platform=['telegram','max'];
  const [cost, ...signals]=await Promise.all([reader(from,to),...platform.map(p=>facts(visits,p,now,{transport,origin,token}).catch(()=>null))]);
  const ready=signals.every(Boolean);
  const rows=offers.map(o=>({...o,...(cost?.[o.id]??{clicks:null,impressions:null,kopecks:null}),
    visits:0,transitions:0,first:ready?0:null,saves:ready?0:null,starts:ready?0:null,withoutYclid:0}));
  const index=new Map(rows.map(r=>[r.id,r]));
  const launches=new Map();
  for(const v of visits){
    const row=index.get(v.ad);
    const hits=platform.map((p,i)=>signals[i]?.get(v[p+'Token']));
    if(hits.some(h=>h?.internal)&&!hits.some(h=>h?.stage))continue;
    const external=hits.filter(h=>h&&!h.internal);
    row.visits++;
    const valid=/^[1-9]\d{0,127}$/.test(v.yc||'');
    if(!valid)row.withoutYclid++;
    if(v.telegramAt || v.maxAt || external.some(h=>h.stage))row.transitions++;
    if(!ready)continue;
    if(external.some(h=>h.stage))row.starts++;
    if(external.some(h=>h.stage>=2))row.saves++;
    for(const hit of external){
      if(!valid||!hit.first||Date.parse(hit.first)-Date.parse(v.opened_at)>dayMs)continue;
      if(!launches.has(v.yc)||launches.get(v.yc).at>hit.first)launches.set(v.yc,{row,at:hit.first});
    }
  }
  for(const {row} of launches.values())row.first++;
  return {from,to,generatedAt:now,complete24h:start(to)+2*dayMs<=Date.parse(now),directReady:Boolean(cost),
    unavailable:platform.filter((_,i)=>!signals[i]),unmatched:source.length-visits.length,rows};
}
