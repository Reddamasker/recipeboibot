import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildOffers,names} from '../scripts/build-offers.js';
Object.assign(process.env,{DATABASE_PATH:join(mkdtempSync(join(tmpdir(),'offers-')),'db.sqlite'),BOT_PLATFORM:'telegram',TELEGRAM_POLLING:'false',TEST_CONTOUR:'false',DASHBOARD_PREVIEW:'false',TELEGRAM_BOT_TOKEN:'test-only',OPENAI_API_KEY:'disabled'});
const {db,upsertTelegramUser}=await import('../src/db.js');
const {createServer}=await import('../src/server.js');
const {recordLandingView}=await import('../src/landing-funnel.js');
const {recordDirectLandingClick}=await import('../src/landing-direct-links.js');
const {recordTaggedStart}=await import('../src/tagged-bot-starts.js');
const {offers,offerReport,parseSpend,spendReader}=await import('../src/offer-comparison.js');
const at='2026-12-17T11:00:00.000Z',now='2026-12-20T11:00:00.000Z';
const filters={from:'2026-12-16',to:'2026-12-17',campaign:'ya-my-recipes-202612'};
const opts={now,origin:'https://recipeboibot-max.195-58-34-184.sslip.io',token:'a'.repeat(43),reader:()=>null};
const header='AdId\tImpressions\tClicks\tCost\n';
const tsv=header+offers[0].id+'\t150\t5\t8.46\n'+offers[2].id+'\t17\t2\t0.98\n1929960028882678109\t9\t3\t12.00\n';
test('exact Direct IDs, VAT, cache, failure and empty report',async()=>{
  assert.equal(new Set(offers.map(a=>a.id)).size,6);
  assert.throws(()=>parseSpend('not a report'));
  assert.throws(()=>parseSpend(tsv.replace('8.46','--')));
  assert.equal(parseSpend(header)[offers[0].id].impressions,0);
  let count=0;
  const read=spendReader({token:'x',login:'test',transport:async(_,init)=>{
    assert.equal(JSON.parse(init.body).params.IncludeVAT,'YES');
    count++;return new Response(tsv);
  }});
  const result=await read(filters.from,filters.to);
  assert.equal(result[offers[0].id].kopecks,846);assert.equal(result[offers[2].id].kopecks,98);
  assert.equal(result[offers[4].id].clicks,0);
  assert.equal(result[1929960028882678109n],undefined);
  await read(filters.from,filters.to);assert.equal(count,1);
  assert.equal(await spendReader({token:'a',login:'t',transport:async()=>new Response('',{status:202})})('a','b'),null);
});
const uuid=()=>randomUUID().replaceAll('-','');
function visit(i,yc,override={}){
  const a=offers[i],id=uuid();
  const query=new URLSearchParams({campaign:filters.campaign,campaign_id:'717607138',utm_source:'ya',utm_medium:'cpc',utm_campaign:'my_recipes_search_202612',utm_content:a.id,utm_term:'offer-'+a.name,adgroup_id:a.group,yclid:yc,...override}).toString();
  const answer=recordLandingView({query,visitId:id});
  recordLandingView({query,visitId:id});
  db.prepare('UPDATE landing_visits SET opened_at=? WHERE id=?').run(at,id);
  return {id,t:new URL(answer.links.telegram).searchParams.get('start').slice(-24),m:new URL(answer.links.max).searchParams.get('start').slice(-24)};
}
test('offer tags, both bots, lost beacon, same click on two platforms, internal, late and failed bridge',async()=>{
  const v=visit(0,'111'),c=visit(2,'222'),late=visit(5,'333'),internal=visit(0,'444');
  visit(1,'555',{utm_source:'other'});visit(1,'777',{utm_term:'offer-menu'});visit(4,'');
  for(let i=0;i<2;i++)recordDirectLandingClick({visitId:v.id,platform:'telegram',elapsedMs:1});
  db.prepare('UPDATE landing_visits SET telegram_clicked_at=? WHERE id=?').run(at,v.id);
  const u=upsertTelegramUser({id:9817001,first_name:'QA'});
  for(let i=0;i<2;i++)recordTaggedStart(u,'site-landing',v.t,new Date(at),'one');
  recordTaggedStart(upsertTelegramUser({id:9817002,first_name:'QA'}),'site-landing',late.t,new Date('2026-12-18T12:00:00Z'),'late');
  recordTaggedStart(upsertTelegramUser({id:'6971956699',first_name:'QA'}),'site-landing',internal.t,new Date(at),'internal');
  db.prepare('INSERT INTO recipes(id,user_id,status,title,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(uuid(),u.id,'ready','QA',now,now);
  const hit=t=>[v.m,c.m].includes(t);
  const transport=async(_,init)=>{
    const {visits,tokens}=JSON.parse(init.body);
    const rows=tokens?tokens.map(token=>({token,campaign:hit(token)?'site-landing':null,launches:hit(token)?1:0,newAt:hit(token)?at:null,returningAt:null,internalAt:null})):
      visits.map(({token})=>({token,stage:hit(token)?1:0,internal:false,paidAfterStart:false}));
    return Response.json({version:1,trackingSince:at,platform:'max',generatedAt:now,rows});
  };
  const report=await offerReport(filters,{...opts,transport});
  assert.deepEqual(report.unavailable,[]);
  assert.equal(report.from,'2026-12-17');assert.equal(report.complete24h,true);
  assert.equal(report.unmatched,1);
  assert.deepEqual(report.rows.map(r=>[r.visits,r.transitions,r.first,r.saves]),[[1,1,1,1],[0,0,0,0],[1,1,1,0],[0,0,0,0],[1,0,0,0],[1,1,0,0]]);
  assert.equal(report.rows[4].withoutYclid,1);
  assert.equal(JSON.stringify(report).includes(v.t),false);
  assert.equal(JSON.stringify(report).includes(c.m),false);
  assert.equal((await offerReport({...filters,to:'2026-12-16'},opts)).outside,true);
  const degraded=await offerReport(filters,{...opts,transport:async()=>Response.json({version:0})});
  assert.deepEqual(degraded.unavailable,['max']);assert.equal(degraded.rows[0].first,null);
  assert.equal(degraded.rows[0].kopecks,null);assert.equal(degraded.rows[0].saves,null);
});
test('public package isolates the three offers, dialogs, tracker, assets and maps',()=>{
  const files=buildOffers('114158743');
  for(const name of names){
    const html=files[name+'.html'];
    assert.ok(html.includes('id="landing"')&&html.includes('id="lp-messenger-picker"'));
    assert.equal(html.match(/offer-assets\/metrics.js/g).length,1);
    assert.ok(html.includes('data-offer="'+name+'"'));
    assert.equal(html.match(/data-landing-platform=/g).length,2);
    for(const [,path] of html.matchAll(/(?:src|href)="\/my-recipes\/offer-assets\/([^"]+)"/g))assert.ok(files[path],path);
    for(const k of ['metrics.js','landing-metrika.js','landing-metricool.js'])assert.ok(files[k].includes('/my-recipes/'+name+'/'));
  }
  assert.ok(!files['index.html']);
  assert.ok(!files['metrics.js'].includes('landing-heatmap'));
  assert.ok(files['landing-metrika.js'].includes('recipe_offer'));
  assert.throws(()=>buildOffers('invalid'));
});
test('comparison endpoint requires the owner session',async()=>{
  const app=createServer();await new Promise(r=>app.listen(0,'127.0.0.1',r));
  try{const r=await fetch('http://127.0.0.1:'+app.address().port+'/api/dashboard/offer-comparison');assert.equal(r.status,401);}
  finally{app.close();}
});
