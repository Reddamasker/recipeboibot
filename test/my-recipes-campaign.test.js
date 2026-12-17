import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir=mkdtempSync(path.join(tmpdir(),'collection-ad-'));
Object.assign(process.env,{DATABASE_PATH:path.join(dir,'test.sqlite'),BOT_PLATFORM:'telegram',TELEGRAM_POLLING:'false',
  TEST_CONTOUR:'false',DASHBOARD_PREVIEW:'false',OPENAI_API_KEY:'disabled',TELEGRAM_BOT_TOKEN:'local-only',YANDEX_DIRECT_TOKEN:''});
const {createServer}=await import('../src/server.js');
const {db}=await import('../src/db.js');
const {recordLandingView,landingRedirect}=await import('../src/landing-funnel.js');
const {createCampaign}=await import('../src/funnel.js');
const {acceptProductEvents}=await import('../src/product-analytics.js');
const {registerCatalogAcquisitionVisit}=await import('../src/catalog-handoff-transport.js');
const {registerCatalogJourneyHandoff,recordCatalogJourneyServer}=await import('../src/catalog-journey-analytics.js');
const {campaignJourneyFilters,campaignJourneyReport}=await import('../src/campaign-journey.js');
const {collectionAd,collectionStatsReader}=await import('../src/my-recipes-campaign.js');
const {createDashboardPassword,openDashboardSession}=await import('../src/funnel-auth.js');
const campaign='ya-my-recipes-202612', tags='campaign='+campaign+'&campaign_id=717607138';
const filters={campaign,from:'2026-12-16',to:'2026-12-16'},now='2026-12-17T10:00:00.000Z';
const at='2026-12-16T13:00:00.000Z';
test.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});

function visit(query=tags,opened=at) {
  const id=randomUUID().replaceAll('-','');
  const links=recordLandingView({visitId:id,query}).links;
  db.prepare('UPDATE landing_visits SET opened_at=? WHERE id=?').run(opened,id);
  return {id,links};
}
function card(flowId,platform,internal=false) {
  const sessionId=randomUUID(), target=platform==='max'?'x':'m';
  registerCatalogJourneyHandoff({flowId,sessionId,campaign:null,platform});
  db.prepare('INSERT INTO catalog_transfers VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(randomUUID(),'m',target,'dish',flowId,sessionId,null,null,at,now);
  const event={id:randomUUID(),event:'catalog_handoff_ready',journey:'recipe-first-v1',step:'catalog',session:sessionId,flowId,platform,version:'test',ageMs:0};
  acceptProductEvents(null,{visitor:sessionId,events:[event]});
  db.prepare('UPDATE product_events SET created_at=? WHERE flow_id=?').run(at,flowId);
  for(const name of ['catalog_bot_started','catalog_recipe_saved']) {
    assert.equal(recordCatalogJourneyServer(name,{flowId,sessionId,platform,isInternal:internal,occurredAt:at}),true);
  }
  db.prepare('UPDATE catalog_journey_outcomes SET created_at=? WHERE flow_id=?').run(at,flowId);
}
test('real Direct tags, Moscow dates, generic MAX starts, card receipts and deduplication by visit',async()=>{
  assert.equal(campaignJourneyFilters(new URLSearchParams()).campaign,campaign);
  assert.equal(campaignJourneyFilters(new URLSearchParams()).from,'2026-12-16');
  createCampaign('site-landing');
  const first=visit(), second=visit(), hidden=visit();
  assert.match(first.links.max,/start=lc_site-landing_/);
  visit(tags,'2026-12-15T20:59:59.999Z');visit(tags,'2026-12-16T21:00:00.000Z');
  visit('campaign='+campaign);visit('campaign_id=717607138');visit('campaign='+campaign+'&campaign_id=123');
  landingRedirect(first.id,{platform:'max'});
  db.prepare('UPDATE landing_visits SET max_clicked_at=? WHERE id=?').run(at,first.id);
  card(first.id,'max');card(second.id,'telegram');card(hidden.id,'max',true);
  const opts={now,origin:'https://recipeboibot-max.89-223-123-75.sslip.io',token:'a'.repeat(43),
    transport:async(url,request)=>{
      const {visits}=JSON.parse(request.body);
      assert.ok(visits.length>=2);assert.deepEqual(Object.keys(visits[0]).sort(),['at','campaign','token']);
      assert.equal(visits[0].campaign,'site-landing');
      return Response.json({version:2,platform:'max',trackingSince:at,generatedAt:now,
        rows:visits.map(({token})=>{
          const match=token===new URL(first.links.max).searchParams.get('start').slice(-24);
          return {token,stage:match?1:0,firstAt:match?at:null,internal:false,paidAfterStart:false};
        })});
    }};
  const result=await campaignJourneyReport(filters,opts);
  assert.equal(result.transitionVisits,2);
  assert.deepEqual(result.platforms.map(p=>p.firstEntries),[1,1]);
  assert.deepEqual(result.platforms.map(p=>p.counts),[[2,1,1,1,0,0],[2,1,1,1,0,0]]);
  assert.equal(result.platforms[1].unlinkedCardSaves,1);
  assert.equal((await campaignJourneyReport({...filters,campaign:'site-landing'},{now})).platforms[0].counts[0],3);
  assert.equal((await campaignJourneyReport({...filters,campaign:'all'},opts)).platforms[1].counts[0],5);
  assert.equal(db.prepare('SELECT count(*) n FROM acquisition_campaigns WHERE slug=?').get(campaign).n,0);
  const registered=registerCatalogAcquisitionVisit({flowId:visit().id,sessionId:randomUUID(),journey:'recipe-first-v1',visible:true,campaign});
  assert.equal(registered.campaign,'site-landing');assert.equal(registered.click_token.length,24);
});
test('a ready card without a start is a transition, a reservation in isolation is not',async()=>{
  const flowId=visit(tags,'2026-12-17T00:00:00.000Z').id,sessionId=randomUUID();
  const issued='2026-12-17T00:00:01.000Z';
  registerCatalogJourneyHandoff({flowId,sessionId,campaign:null,platform:'telegram'});
  db.prepare('INSERT INTO catalog_transfers VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(randomUUID(),'m','m','dish',flowId,sessionId,null,null,issued,now);
  const next={campaign,from:'2026-12-17',to:'2026-12-17'};
  assert.equal((await campaignJourneyReport(next,{now})).transitionVisits,0);
  const event={id:randomUUID(),event:'catalog_handoff_ready',journey:'recipe-first-v1',step:'catalog',session:sessionId,flowId,platform:'telegram',version:'test',ageMs:0};
  for(let i=0;i<2;i++)acceptProductEvents(null,{visitor:sessionId,events:[event]});
  db.prepare('UPDATE product_events SET created_at=? WHERE flow_id=?').run(issued,flowId);
  const result=await campaignJourneyReport(next,{now});
  assert.equal(result.transitionVisits,1);
  assert.deepEqual(result.platforms[0].counts.slice(1),[1,0,0,0,0]);
  assert.deepEqual(result.platforms[1].counts.slice(1),[0,null,null,null,null]);
});
test('a server-confirmed MAX app entry recovers a missing beacon and later save, with no phantom reservations',async()=>{
  const date='2026-12-18', now=date+'T09:00:00.000Z', at=date+'T07:30:00.000Z', firstAt=date+'T07:30:12.000Z';
  const v=visit(tags,at), marker=new URL(v.links.max).searchParams.get('start').slice(-24);
  visit(tags,at);
  const options={now,origin:'https://recipeboibot-max.89-223-123-75.sslip.io',token:'a'.repeat(43),
    transport:async(_,init)=>{
      const {visits}=JSON.parse(init.body);
      assert.equal(visits.filter(v=>v.token===marker).length,1);
      return Response.json({version:2,platform:'max',trackingSince:at,generatedAt:now,
        rows:visits.map(({token})=>({token,stage:token===marker?2:0,firstAt:token===marker?firstAt:null,internal:false,paidAfterStart:false}))});
    }};
  const q={campaign,from:date,to:date};
  const result=await campaignJourneyReport(q,options);
  assert.equal(result.platforms[1].firstEntries,1);
  assert.deepEqual(result.platforms[1].counts.slice(1),[1,1,1,0,0]);
  assert.equal(result.transitionVisits,1);
  assert.equal(JSON.stringify(result).includes(marker),false);
  const stale=await campaignJourneyReport(q,{...options,transport:async()=>Response.json({version:1})});
  assert.equal(stale.platforms[1].firstEntries,null);
  assert.equal(stale.platforms[1].counts[1],0);
});
test('authenticated default and explicit campaign select the same journey, without changing the bot registry',async()=>{
  const server=createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const base='http://127.0.0.1:'+server.address().port+'/api/dashboard/';
    const headers={cookie:'funnel_session='+openDashboardSession(createDashboardPassword())};
    for(const path of ['funnel?initial=1','funnel?campaign='+campaign,'collection-ad']) {
      assert.equal((await fetch(base+path)).status,401);
      const data=await (await fetch(base+path,{headers})).json();
      if(path==='collection-ad'){assert.equal(data.stats,null);continue;}
      assert.equal(data.campaign.slug,campaign);assert.equal(data.journeyOnly,true);
      assert.ok(data.campaigns.some(c=>c.slug==='site-landing'));
    }
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
test('read-only Direct totals are validated, cached across concurrent tabs, and never invented',async()=>{
  let calls=0;
  const stats=collectionStatsReader({token:'test',transport:async(url,req)=>{
    calls++;const body=JSON.parse(req.body);
    assert.equal(body.method,'get');assert.deepEqual(body.params.SelectionCriteria.Ids,[717607138]);
    return Response.json({result:{Campaigns:[{Id:collectionAd.id,Statistics:{Clicks:65,Impressions:1560}}]}});
  }});
  const [a,b]=await Promise.all([stats(),stats()]);assert.equal(a.clicks,65);assert.equal(b.impressions,1560);
  await stats();assert.equal(calls,1);
  for(const transport of [async()=>{throw Error('offline');},async()=>Response.json({result:{Campaigns:[{Id:1,Statistics:{Clicks:2,Impressions:4}}]}})]) {
    assert.equal(await collectionStatsReader({token:'test',transport})(),null);
  }
});
