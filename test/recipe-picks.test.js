import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import release from '../src/recipe-picks.json' with {type:'json'};
import {dishKey} from '../src/dish-key.js';
import {weighted,selectThree,score,compile} from '../scripts/build-recipe-picks.mjs';


const dir=mkdtempSync(join(tmpdir(),'pick-search-'));
Object.assign(process.env,{TEST_CONTOUR:'true',BOT_PLATFORM:'telegram',TELEGRAM_POLLING:'false',DATABASE_PATH:join(dir,'test.sqlite'),TELEGRAM_BOT_TOKEN:'123:fixture',OPENAI_API_KEY:'',YANDEX_API_KEY:''});
const {analyze}=await import('../scripts/recipe-demand.mjs');
const {lookupPicks,pickDetail}=await import('../src/recipe-picks.js');
const {db,allowUser,upsertTelegramUser,listRecipes}=await import('../src/db.js');
const {createServer}=await import('../src/server.js');
const {makeTelegramInitData}=await import('../src/security.js');
const {saveCatalogRecipeForUser}=await import('../src/catalog-handoff.js');
const {acceptProductEvents,productReport,validProductReport}=await import('../src/product-analytics.js');
const {websiteSnapshot,shortlist}=await import('../scripts/recipe-sources.mjs');
const params=q=>new URLSearchParams({q});
const account=id=>{const u=upsertTelegramUser({id,first_name:'Test'});allowUser(u.id);return u;};
test.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});

test('dish queries preserve explicit constraints and have distinct authors or regional variants',()=>{
  const broad=lookupPicks(params('Как приготовить хачапури?'));
  assert.equal(new Set(broad.items.map(r=>release.cards[r.id].variant)).size,3);
  const specific=lookupPicks(params('Рецепт хачапури по-аджарски с фото'));
  assert.deepEqual(specific,lookupPicks(params('Аджарские хачапури')));
  assert.equal(new Set(specific.items.map(r=>r.author)).size,3);
  assert.ok(specific.items.every(r=>release.cards[r.id].variant==='аджарские'));
  for(const q of ['','хачапури без сыра','хачапури по-мегрельски','шарлотка с капустой','что приготовить на ужин','блины без молока'])assert.equal(lookupPicks(params(q)),null);
  for(const extra of ['include=сыр','q=драники','exclude=яйца','time=40','category=baking'])assert.equal(lookupPicks(new URLSearchParams('q=хачапури&'+extra)),null);
  const copy=structuredClone(release);delete copy.cards[broad.items[1].id];
  assert.equal(lookupPicks(params('хачапури'),copy),null);
  for(const [key,a] of Object.entries(release.answers)){
    const answer=lookupPicks(params(key));assert.equal(answer.items.length,3,key);assert.ok(a.reason);
    for(const id of a.items){assert.ok(pickDetail(id).steps.length>=3);assert.ok(pickDetail(id).ingredients.length>1);}
  }
});
test('weights, hidden versus reported zero, sparse samples and social smoothing',()=>{
  assert.equal(weighted({reaction:90,reach:80,quality:100}).score,89);
  assert.equal(weighted({reaction:null,reach:80,quality:100}).score,88);
  assert.equal(weighted({reaction:0,reach:80,quality:100}).score,44);
  assert.equal(weighted({quality:100}),null);
  const recipe={items:[['Творог',100]],steps:['Смешать','Разделить','Печь 20 минут']};
  const pool=Array.from({length:20},(_,i)=>({url:'https://food.ru/recipes/'+i,rating:i===0?5:4+i/20,votes:i===0?1:120}));
  assert.ok(score(pool[0],recipe,pool).parts.reaction<score(pool.at(-1),recipe,pool).parts.reaction);
  assert.equal(score(pool[0],recipe,pool.slice(0,2)),null);
  assert.equal(compile({recipes:[],groups:[{ids:[],queries:['сырники']}]},[]).answers.сырники,undefined);
});
test('diversity may only move a close third place, keeps first, cannot fill with repeats',()=>{
  const rows=[96,94,92,91].map((score,i)=>({id:String(i),url:'url'+i,author:'author'+i,score,platform:i===3?'site':'video'}));
  assert.deepEqual(selectThree(rows).map(r=>r.score),[96,94,91]);
  rows[3].score=88;
  assert.deepEqual(selectThree(rows).map(r=>r.score),[96,94,92]);
  rows[2].author=rows[0].author;
  assert.equal(selectThree(rows.slice(0,3)).length,0);
});
test('public structured ratings must belong to one recipe and have votes',()=>{
  const html=n=>'<script type="application/ld+json">'+JSON.stringify({'@type':'Recipe',name:'test',author:{name:'A'},recipeIngredient:['сыр'],aggregateRating:{ratingCount:n,ratingValue:4.7}})+'</script>';
  assert.equal(websiteSnapshot(html(4),'https://food.ru').votes,4);
  assert.throws(()=>websiteSnapshot(html(3)+html(2),'https://food.ru'));
  assert.throws(()=>websiteSnapshot(html(0),'https://food.ru'));
});
test('first two per platform and remaining candidates stay separate and deduplicated',()=>{
  const pool=Array.from({length:6},(_,i)=>({url:'https://food.ru/recipes/'+i,rating:3+0.3*i,votes:100}));
  const urls=pool.map(r=>r.url),out=shortlist({dish:[...urls,urls[5]]},pool).dish['food.ru'];
  assert.deepEqual(out.first.map(r=>r.url),[urls[5],urls[4]]);
  assert.equal(out.reserve.length,4);
});
test('Direct coverage counts impressions, includes missing answers and excludes broad ideas',()=>{
  const raw='CampaignId\tQuery\tImpressions\tClicks\n1\tшарлотка\t90\t1\n1\tрецепт шарлотки\t5\t0\n1\tборщ\t5\t2\n1\tчто приготовить на ужин\t200\t0';
  const totals='CampaignId\tAdNetworkType\tImpressions\tClicks\n1\tSEARCH\t300\t3';
  const {report}=analyze(raw,totals,key=>key===dishKey('шарлотка'));
  assert.equal(report.coverage,.95);assert.equal(report.required,1);assert.equal(report.summary.dish.clicks,3);
  assert.throws(()=>analyze(raw+'\n1\tборщ\t5\t2',totals));
});
test('private test search, normal public catalogue, three full cards and idempotent save',async()=>{
  const u=account(872611),other=account(872612);
  const server=createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  const auth='tma '+makeTelegramInitData({id:872611,first_name:'Test'},process.env.TELEGRAM_BOT_TOKEN);
  const flowId=randomUUID();
  const get=async(path,headers={})=>{const r=await fetch(base+path,{headers:{authorization:auth,...headers}});assert.equal(r.status,200);return r.json();};
  try{
    const q=encodeURIComponent('хачапури по-аджарски');
    const result=await get('/api/catalog-name-search?q='+q,{'x-recipe-flow':flowId});
    assert.ok(!result.generation);assert.equal(result.picks.items.length,3);
    assert.ok(!('picks' in await get('/api/catalog?q='+q)));
    assert.ok(!(await get('/api/catalog-name-search?q='+q+'&time=1')).picks);
    const id=result.picks.items[0].id;
    const preview=await get('/api/recipe-pick/'+id);
    assert.ok(preview.locked && preview.trial.eligible && !preview.ingredients && !preview.steps);
    (await import('../src/subscriptions.js')).startTrial(u.id);
    const card=await get('/api/recipe-pick/'+id);assert.equal(card.title,result.picks.items[0].title);
    assert.ok([401,403].includes((await fetch(base+'/api/recipe-pick/'+id)).status));
    assert.equal(listRecipes(u.id).length,0);
    const saved=saveCatalogRecipeForUser(u.id,id).recipe;
    assert.equal(saved.id,saveCatalogRecipeForUser(u.id,id).recipe.id);
    assert.equal(saved.sourceUrl,card.sourceUrl);assert.equal(saved.steps.length,card.steps.length);
    assert.equal(listRecipes(other.id).length,0);
    const event=phase=>({event:'pick_action',step:'other',flowId,id:randomUUID(),phase,...(phase==='visible'?{durationMs:37}:{})});
    const events=['start','visible','more','open1','save1'].map(event);
    acceptProductEvents(u.id,{events});acceptProductEvents(u.id,{events});acceptProductEvents(u.id,{events:[event('visible')]});
    for(const bad of [{phase:'prepared'},{query:'хачапури'},{url:'url'}])assert.throws(()=>acceptProductEvents(u.id,{events:[{...event('start'),...bad}]}));
    const report=productReport([u]),a=report.recipePicks;
    assert.equal(a.visible,1);assert.equal(a.p95,37);assert.equal(a.prepared,1);assert.equal(a.save1,1);
    assert.equal(productReport([other]).recipePicks.visible,0);
    assert.equal(productReport([{...u,started_at:new Date(Date.now()+5000).toISOString()}],true).recipePicks.visible,0);
    const {maxFunnelSnapshot}=await import('../src/max-funnel.js');
    const bridge=maxFunnelSnapshot().all.productAnalytics.platforms[0];
    assert.ok(validProductReport({...bridge,recipePicks:a}));
    assert.ok(!validProductReport({...bridge,recipePicks:{...a,visible:-1}}));
  }finally{await new Promise(r=>server.close(r));}
});
