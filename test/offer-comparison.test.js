import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildOffers,names} from '../scripts/build-offers.js';
import {bundlePaths,requiredFiles} from '../scripts/release-bundle.js';
Object.assign(process.env,{DATABASE_PATH:join(mkdtempSync(join(tmpdir(),'offers-')),'db.sqlite'),BOT_PLATFORM:'telegram',TELEGRAM_POLLING:'false',TEST_CONTOUR:'false',DASHBOARD_PREVIEW:'false',TELEGRAM_BOT_TOKEN:'test-only',OPENAI_API_KEY:'disabled'});
const {db,upsertTelegramUser}=await import('../src/db.js');
const {createServer}=await import('../src/server.js');
const {recordLandingView}=await import('../src/landing-funnel.js');
const {recordDirectLandingClick}=await import('../src/landing-direct-links.js');
const {recordTaggedStart}=await import('../src/tagged-bot-starts.js');
const {offers,offerReport,parseSpend,spendReader}=await import('../src/offer-comparison.js');
const {familySpendReader}=await import('../src/family-dashboard.js');
const at='2026-12-17T11:00:00.000Z',now='2026-12-20T11:00:00.000Z';
const filters={from:'2026-12-16',to:'2026-12-17',campaign:'ya-my-recipes-202612'};
const opts={now,origin:'https://recipeboibot-max.89-223-123-75.sslip.io',token:'a'.repeat(43),reader:()=>null};
const header='AdId\tImpressions\tClicks\tCost\n';
const tsv=header+offers[0].id+'\t150\t5\t8.46\n'+offers[2].id+'\t17\t2\t0.98\n1929960028882678109\t9\t3\t12.00\n';
test('family campaign spend is isolated, includes VAT, and retains an unrecognised ad only in the total',async()=>{
  let calls=0;
  const read=familySpendReader({token:'fake',login:'test',transport:async(_,init)=>{
    const {params}=JSON.parse(init.body);
    assert.equal(params.IncludeVAT,'YES');
    assert.deepEqual(params.SelectionCriteria.Filter[0].Values,['717740041']);
    calls++;
    return new Response(header+'1930174373516323420\t296\t22\t110.52\n1930174373516323421\t107\t8\t49.61\n789\t2\t1\t1.20\n');
  }});
  const [a,b]=await Promise.all([read(filters.from,filters.to),read(filters.from,filters.to)]);
  assert.equal(calls,1);assert.deepEqual(a,b);
  assert.deepEqual(a.all,{impressions:405,clicks:31,kopecks:16133});
  assert.equal(a.budget.clicks,22);assert.equal(a.list.clicks,8);
  assert.equal(await familySpendReader({token:'fake',login:'test',transport:async()=>new Response('error')})('a','b'),null);
});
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
    const {visits}=JSON.parse(init.body);
    const rows=
      visits.map(({token})=>({token,firstAt:hit(token)?at:null,stage:hit(token)?1:0,internal:false,paidAfterStart:false}));
    return Response.json({version:2,trackingSince:at,platform:'max',generatedAt:now,rows});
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
  const cssUrls=[...files['page.css'].toString().matchAll(/url\(([^)]+)\)/g)].map(([,path])=>path);
  assert.equal(cssUrls.filter(path=>path.endsWith('.woff2')).length,5);
  for(const path of cssUrls)assert.ok(files[path], 'Missing published stylesheet asset: '+path);
  for(const name of names){
    const html=files[name+'.html'];
    assert.ok(html.includes('id="landing"')&&html.includes('id="lp-messenger-picker"'));
    assert.equal(html.match(/offer-assets\/metrics.js/g).length,1);
    assert.ok(html.includes('data-offer="'+name+'"'));
    assert.equal(html.match(/data-landing-platform=/g).length,2);
    assert.doesNotMatch(html, /(?:src|href|poster)="assets\//);
    if(name==='video')assert.match(html, /poster="\/my-recipes\/offer-assets\/it-lasagna-mince\.jpg"/);
    for(const [,path] of html.matchAll(/(?:src|href|poster)="\/my-recipes\/offer-assets\/([^"]+)"/g))assert.ok(files[path],path);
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

test('menu intent cohorts: attribution, one paid click, first effects, closed days and D7 on both platforms',async()=>{
  const {menuSnapshot,menuReport,validateMenu}=await import('../src/menu-intents.js');
  const {menuIntents}=await import('../src/offer-comparison.js');
  const {recordBotStart}=await import('../src/funnel.js');
  const {recordProduct}=await import('../src/product-analytics.js');
  const {createRecipeWorkspace}=await import('../src/recipe-workspace.js');
  const day=86400000, later=days=>new Date(Date.parse(at)+days*day).toISOString();
  db.prepare("UPDATE product_analytics_metadata SET value=? WHERE key='menu_intent_since'").run(later(-1));
  function arrive(i,yc,extras={}){
    const a=menuIntents[i];
    return visit(0,yc,{utm_content:a.id,adgroup_id:a.group,utm_term:a.term+'-search',...extras});
  }
  const v=arrive(0,'6001'),b=arrive(1,'6002'),copy=arrive(0,'6001'),internal=arrive(0,'6003'),ret=arrive(1,'6004');
  arrive(0,'6005',{adgroup_id:'5844159959'});arrive(1,'6006',{utm_medium:'other'});
  arrive(0,'6007',{utm_term:'menu-ready-context'});
  const u=upsertTelegramUser({id:9817041,first_name:'QA'});
  for(const [who,t] of [[u,v.t],[u,copy.t],[upsertTelegramUser({id:6971956699,first_name:'Owner'}),internal.t],
      [{...upsertTelegramUser({id:9817043,first_name:'QA'}),is_allowed:1},ret.t]])
    recordBotStart(who,'/start lp_'+t,new Date(later(.01)),t);
  const store=createRecipeWorkspace(db,{now:()=>later(.2)});
  const id=randomUUID();
  db.prepare("INSERT INTO recipes(id,user_id,status,title,servings,ingredients_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(id,u.id,'ready','Dinner',2,'[{"name":"Rice","quantity":100,"unit":"g"}]',at,at);
  for(const [v,action,milestone] of [[0,'plan.add','meal'],[1,'groceries.fromPlan','list'],[2,'plan.add','meal']]){
    const flowId=randomUUID();
    store.mutate(u.id,{action,operationId:flowId,expectedVersion:v,...(v===1?{}:{date:'2026-12-20',recipeId:id})});
    assert.ok(recordProduct(u.id,'workspace_saved',{flowId,durationMs:3,detail:{feature:v===1?'groceries':'meal_plan',action,milestone},at:later(.21)}));
  }
  recordProduct(u.id,'screen_view',{at:later(7.5)});
  const part=[{token:v.t,campaign:'site-landing',at}];
  const snapshot=menuSnapshot(part,later(12));
  assert.equal(snapshot.rows[0].meal,true);assert.equal(snapshot.rows[0].list,true);assert.equal(snapshot.rows[0].d7,true);
  assert.throws(()=>validateMenu({...snapshot,version:1},part,'telegram',later(12)));
  assert.throws(()=>menuSnapshot([...part,...part],now));
  const remote=async(_,init)=>{
    const {visits,now}=JSON.parse(init.body);
    const rows=visits.map(({token})=>({token,internal:false,start:[v.m,b.m].includes(token)?later(.03):null,meal:token===b.m,list:false,d7:false}));
    return Response.json({version:2,platform:'max',since:later(-1),now,rows});
  };
  const reader=()=>parseSpend(header+menuIntents[0].id+'\t40\t4\t65.02\n'+menuIntents[1].id+'\t20\t2\t30.10\n');
  const run=(n,transport=remote)=>menuReport(filters,{...opts,now:later(n),transport,reader});
  const early=await run(.5);assert.equal(early.rows[0].meals,null);assert.equal(early.rows[0].liveMeals,1);
  assert.equal(early.rows[0].cost,null);assert.equal(early.rows[0].base,null);
  const closed=await run(3);assert.equal(closed.rows[0].cost,6502);assert.equal(closed.rows[0].returns,null);
  const result=await run(12);
  assert.deepEqual(result.unavailable,[]);assert.equal(result.unmatched,1);
  assert.deepEqual(result.rows.map(r=>[r.visits,r.starts,r.meals,r.lists,r.base,r.returns]),[[2,1,1,1,1,1],[2,1,1,0,1,0]]);
  const nets=await menuReport(filters,{...opts,now:later(12),transport:remote,reader,placement:'context'});
  assert.deepEqual(nets.rows.map(r=>r.visits),[1,0]);
  assert.equal(nets.rows[0].starts,0);
  await assert.rejects(menuReport(filters,{...opts,placement:'untrusted'}));
  for (const network of ['SEARCH','AD_NETWORK']) {
    const read=spendReader({network,token:'dummy',login:'test',transport:async(_,init)=>{
      const filter=JSON.parse(init.body).params.SelectionCriteria.Filter;
      assert.deepEqual(filter[1],{Field:'AdNetworkType',Operator:'EQUALS',Values:[network]});
      return new Response(header);
    }});
    assert.ok(await read(filters.from,filters.to));
  }
  const error=await run(12,async()=>Response.json({}));assert.deepEqual(error.unavailable,['max']);assert.equal(error.rows[0].meals,null);
  assert.equal((await menuReport({...filters,campaign:'all'},opts)).outside,true);
  assert.ok(!JSON.stringify(result).includes(v.t));
  const week=buildOffers('114158743')['week.html'];
  assert.ok(week.includes('href="#price"') && week.includes('id="price"') && week.includes('id="groceries"'));
  assert.equal(week.match(/class="day"/g).length,7);assert.ok(week.indexOf('id="example"')<week.indexOf('id="how"'));
});

test('server test bundles supply both landing inputs read-only on Telegram test and MAX',()=>{
  for(const file of ['landing/offers/preview.mjs','landing/my-recipes/metrika-frame.js']){
    assert.ok(bundlePaths.includes(file.slice(0,file.lastIndexOf('/'))));
    assert.ok(requiredFiles.includes(file));
    assert.ok(readFileSync(file).length>0);
  }
  for(const name of ['test','max']){
    const wrapper=readFileSync('scripts/deploy-'+name+'.js','utf8');
    const remote=readFileSync('deploy/apply-'+name+'-release.sh','utf8');
    assert.ok(wrapper.includes('createBundle(revision, archive)'));
    assert.ok(remote.includes("--transform='s,^landing/,deploy/landing/,'"));
    for(const dir of ['offers','my-recipes'])assert.ok(remote.includes('$PWD/deploy/landing/'+dir+':/app/landing/'+dir+':ro'));
  }
});
