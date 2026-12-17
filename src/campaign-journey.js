import { collectionAd, collectionVisit } from './my-recipes-campaign.js';
import { db } from './db.js';
import { config } from './config.js';
import { productEntryReader } from './product-entry.js';
import { taggedStartsSince } from './tagged-bot-starts.js';

const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const day = value => new Date(Date.parse(value) + 10800000).toISOString().slice(0, 10);
const fail = () => Object.assign(new Error('Неверные параметры воронки'), { status: 400 });
const validVisit = v => v && /^[A-Za-z0-9_-]{24}$/.test(v.token) && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(v.campaign) && iso(v.at);
const exists = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

// Only random transition tokens and aggregate outcomes cross the bridge.
// Every step must belong to the SAME account, in chronological order.
export function campaignJourneySnapshot(visits, now = new Date().toISOString()) {
  if (!Array.isArray(visits) || visits.length > 500 || visits.some(v => !validVisit(v)) || new Set(visits.map(v => v.token)).size !== visits.length || !iso(now)) throw fail();
  if (!exists('product_events') || !exists('payment_orders')) throw Error('Journey data unavailable');
  const entries = productEntryReader();
  const saved = db.prepare("SELECT MIN(created_at) AS at FROM recipes WHERE user_id=? AND status IN ('ready','archived') AND created_at>=? AND created_at<=?");
  const views = db.prepare("SELECT created_at FROM product_events WHERE user_id=? AND event IN ('screen_view','workspace_view') AND created_at>? AND created_at<=? ORDER BY created_at");
  const payments = db.prepare("SELECT paid_at FROM payment_orders WHERE user_id=? AND status='paid' AND is_test=0 AND paid_at>=? AND paid_at<=? ORDER BY paid_at");
  const readers = exists('recipe_engagement') ? db.prepare("SELECT created_at FROM recipe_engagement WHERE user_id=? AND event='recipe_opened' AND created_at>? AND created_at<=? ORDER BY created_at") : null;
  return { version: 2, platform: config.botPlatform, trackingSince: taggedStartsSince(), generatedAt: now, rows: visits.map(v => {
    const facts = entries(v,now);
    const row = { token:v.token, stage:0, firstAt:null, internal:false, paidAfterStart:false };
    const seen = new Set();
    for (const s of facts) {
      if (s.internal || seen.has(s.user_id)) continue;
      if (s.is_first && !row.firstAt) row.firstAt=s.started_at;
      seen.add(s.user_id);
      let stage = 1;
      const paid = payments.all(s.user_id,s.started_at,now);
      row.paidAfterStart ||= paid.length > 0;
      const save = saved.get(s.user_id,s.started_at,now).at;
      if (save) {
        stage = 2;
        const visible = [...views.all(s.user_id,save,now), ...(readers?.all(s.user_id,save,now) || [])];
        const returned = visible.map(e => e.created_at).filter(at => day(at) > day(save)).sort()[0];
        if (returned) { stage = 3; if (paid.some(p => p.paid_at >= returned)) stage = 4; }
      }
      row.stage = Math.max(row.stage, stage);
    }
    row.internal = facts.length > 0 && seen.size === 0;
    return row;
  }) };
}

export function validateCampaignJourney(data, visits, platform, now) {
  if (data?.version !== 2 || data.platform !== platform || !iso(data.trackingSince) || data.generatedAt !== now || !Array.isArray(data.rows) || data.rows.length !== visits.length) throw Error('Invalid journey snapshot');
  const tokens = new Map(visits.map(v => [v.token,v.at]));
  for (const r of data.rows) {
    if (r.firstAt!==null && (!r.stage || !iso(r.firstAt) || r.firstAt<tokens.get(r.token) || r.firstAt>now)) throw Error('Invalid first entry');
    if (!tokens.delete(r.token) || !Number.isInteger(r.stage) || r.stage < 0 || r.stage > 4 || typeof r.internal !== 'boolean' || typeof r.paidAfterStart !== 'boolean' || (r.internal && (r.stage || r.paidAfterStart)) || (r.paidAfterStart && !r.stage) || (r.stage === 4 && !r.paidAfterStart)) throw Error('Invalid journey row');
  }
  return data;
}

export function campaignJourneyFilters(params) {
  const campaign = params.get('campaign') || collectionAd.slug;
  const from = params.get('from') || (campaign===collectionAd.slug?collectionAd.since:'2026-11-10'), to = params.get('to') || day(new Date().toISOString());
  const validDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v;
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(campaign) || !validDay(from) || !validDay(to) || from > to) throw fail();
  return { campaign, from, to };
}

// A card and a general button can both be used in the same visit. Use
// separate tokens for the bridge, then take the furthest complete chain per
// visit and platform. A prepared URL alone is never a click or a start.
function journeyVisits({campaign,from,to},now) {
  const ad=campaign===collectionAd.slug;
  const scope=ad ? 'AND '+collectionVisit : campaign==='all' ? '' :
    campaign==='site-landing' ? 'AND v.campaign IS NULL AND NOT '+collectionVisit : 'AND v.campaign=?';
  const args=[new Date(from+'T00:00:00+03:00').toISOString(),
    new Date(Date.parse(to+'T00:00:00+03:00')+86400000).toISOString(),
    ...(ad||campaign==='all'||campaign==='site-landing'?[]:[campaign])];
  const visits=db.prepare(`SELECT v.id,v.campaign,v.opened_at,v.click_token,v.max_click_token,
    CASE WHEN ${collectionVisit} THEN t.token END AS telegram_reserved,
    CASE WHEN ${collectionVisit} THEN m.token END AS max_reserved,
    v.telegram_clicked_at,v.max_clicked_at FROM landing_visits v
    LEFT JOIN landing_direct_links t ON t.visit_id=v.id AND t.platform='telegram'
    LEFT JOIN landing_direct_links m ON m.visit_id=v.id AND m.platform='max'
    WHERE v.opened_at>=? AND v.opened_at<? ${scope}`).all(...args);
  if(!ad && campaign!=='all')return visits;
  const byId=new Map(visits.map(v=>[v.id,v]));
  const cards=db.prepare(`WITH transfers AS (
    SELECT v.id, j.session_id,j.internal,CASE WHEN t.target='x' THEN 'max' ELSE 'telegram' END AS platform,
      t.campaign,t.click_token,MIN(t.created_at) AS issued
    FROM landing_visits v JOIN catalog_journey_visits j ON j.flow_id=v.id AND j.local_origin=1
    JOIN catalog_transfers t ON t.flow_id=j.flow_id AND t.session_id=j.session_id AND t.origin='m' AND t.target IN ('m','x')
    WHERE v.opened_at>=? AND v.opened_at<? AND ${collectionVisit} AND t.created_at>=v.opened_at AND t.created_at<=?
    GROUP BY v.id,t.target,t.campaign,t.click_token
  ) SELECT t.*,
    EXISTS(SELECT 1 FROM product_events e WHERE e.flow_id=t.id AND e.subject='v:'||t.session_id
      AND e.step='catalog' AND e.event='catalog_handoff_ready' AND json_extract(e.detail_json,'$.platform')=t.platform
      AND e.created_at>=t.issued AND e.created_at<=?) AS ready,
    MIN(CASE WHEN o.event='catalog_bot_started' THEN o.created_at END) AS started,
    MIN(CASE WHEN o.event='catalog_bot_started' AND o.is_returning=0 THEN o.created_at END) AS first_start,
    MIN(CASE WHEN o.event='catalog_recipe_saved' THEN o.created_at END) AS saved
  FROM transfers t LEFT JOIN catalog_journey_outcomes o ON o.flow_id=t.id AND o.platform=t.platform
    AND o.created_at>=t.issued AND o.created_at<=?
  GROUP BY t.id,t.platform,t.campaign,t.click_token`).all(...args,now,now,now);
  for(const card of cards) {
    const visit=byId.get(card.id);
    if(!visit)continue;
    if(card.internal)visit.internal=true;
    if(card.ready || card.started) (visit.cards??={})[card.platform]=card;
  }
  return visits.filter(v=>!v.internal);
}

function visitTransitions(visits,platform) {
  const clicks=[];
  for(const v of visits) {
    const telegram=platform==='telegram', at=telegram?v.telegram_clicked_at:v.max_clicked_at;
    const reserved=telegram?v.telegram_reserved:v.max_reserved;
    if(at || reserved) clicks.push({id:v.id,token:(telegram?v.click_token:v.max_click_token)||reserved,
      campaign:v.campaign||'site-landing',at:reserved?v.opened_at:at,reservedOnly:!at});
    const card=v.cards?.[platform];
    if(card) clicks.push({id:v.id,token:card.click_token,campaign:card.campaign,at:card.issued,firstCard:card.first_start,
      receipt:card.started ? (card.saved && card.saved>=card.started ? 2 : 1) : 0});
  }
  return clicks;
}

function mergeTransitions(clicks,byToken) {
  const visits=new Map();
  for(const click of clicks) {
    const fact=byToken.get(click.token);
    if(click.reservedOnly && !fact?.stage && !fact?.internal)continue;
    if(!visits.has(click.id))visits.set(click.id,{stage:0,internal:false,paidAfterStart:false,paidInChain:false,unlinkedSave:false});
    const row=visits.get(click.id);
    row.internal ||= Boolean(fact?.internal);
    row.first ||= Boolean(fact?.firstAt || (!fact?.stage && click.firstCard));
    row.stage=Math.max(row.stage,fact?.stage||0,click.receipt||0);
    row.paidAfterStart ||= Boolean(fact?.paidAfterStart);
    row.paidInChain ||= fact?.stage===4;
    row.unlinkedSave ||= click.receipt===2 && !(fact?.stage>=2);
  }
  return visits;
}

export async function campaignJourneyReport(filters, { transport=fetch, origin=config.maxFunnelOrigin, token=config.maxFunnelToken, now=new Date().toISOString() }={}) {
  const visits=journeyVisits(filters,now), transitions=new Set();
  const platforms=await Promise.all(['telegram','max'].map(async platform=>{
    const clicks=visitTransitions(visits,platform);
    const clicked=new Set(clicks.filter(c=>!c.reservedOnly).map(c=>c.id));
    const result={platform,status:'unavailable',counts:[visits.length,clicked.size,null,null,null,null],excludedInternal:null,historicalUnknown:null,missingToken:new Set(clicks.filter(v=>!v.token).map(v=>v.id)).size,paidAfterStart:null,paidOutsideChain:null,trackingSince:null};
    result.firstEntries=null;
    try {
      const tagged=clicks.filter(v=>v.token).map(({token,campaign,at})=>({token,campaign,at}));
      if(tagged.length>10000)throw Error('Too many visits');
      const local=platform===config.botPlatform;
      if(!local && (config.testContour || config.botPlatform!=='telegram' || origin!=='https://recipeboibot-max.89-223-123-75.sslip.io' || !/^[A-Za-z0-9_-]{43,128}$/.test(token)))throw Error('Bridge unavailable');
      const snapshots=[], signal=AbortSignal.timeout(5000);
      // Sequential bounded batches prevent an unbounded burst on MAX.
      for(let i=0;i<tagged.length || i===0;i+=500) {
        const batch=tagged.slice(i,i+500);
        if(local) snapshots.push(campaignJourneySnapshot(batch,now));
        else {
          const response=await transport(origin+'/api/internal/campaign-journey',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({visits:batch,now}),signal,redirect:'error'});
          if(!response.ok)throw Error('Bridge unavailable');
          const text=await response.text();if(text.length>256000)throw Error('Bridge too large');
          snapshots.push(validateCampaignJourney(JSON.parse(text),batch,platform,now));
        }
      }
      if(snapshots.some(s=>s.trackingSince!==snapshots[0].trackingSince))throw Error('Inconsistent tracking boundary');
      const byToken=new Map(snapshots.flatMap(s=>s.rows).map(r=>[r.token,r]));
      const merged=mergeTransitions(clicks,byToken);
      for(const [id,row] of merged)if(row.internal)clicked.delete(id);else clicked.add(id);
      const rows=[...merged.values()].filter(r=>!r.internal);
      result.status='ready';result.trackingSince=snapshots[0].trackingSince;
      result.firstEntries=rows.filter(r=>r.first).length;
      result.excludedInternal=merged.size-clicked.size;
      result.counts=[visits.length-result.excludedInternal,clicked.size,...[1,2,3,4].map(stage=>rows.filter(r=>r.stage>=stage).length)];
      result.historicalUnknown=new Set(clicks.filter(v=>!v.reservedOnly && v.token && clicked.has(v.id) && !merged.get(v.id).stage && v.at<result.trackingSince).map(v=>v.id)).size;
      result.unlinkedCardSaves=rows.filter(r=>r.unlinkedSave).length;
      result.paidAfterStart=rows.filter(r=>r.paidAfterStart).length;
      result.paidOutsideChain=rows.filter(r=>r.paidAfterStart && !r.paidInChain).length;
    } catch { /* Missing or incompatible data must never become zero. */ }
    for(const id of clicked)transitions.add(id);
    result.conversions=result.counts.map((n,i)=>i===0||n===null||result.counts[i-1]===null||!result.counts[i-1]?null:Number((100*n/result.counts[i-1]).toFixed(1)));
    result.fromSite=result.counts.map(n=>n===null||!result.counts[0]?null:Number((100*n/result.counts[0]).toFixed(1)));
    return result;
  }));
  return {version:1,...filters,generatedAt:now,platforms,transitionVisits:transitions.size};
}
