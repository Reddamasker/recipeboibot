import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'catalog-generation-'));
process.env.DATABASE_PATH=path.join(dir,'recipes.sqlite');
process.env.TELEGRAM_BOT_TOKEN='123:fixture';
process.env.TELEGRAM_POLLING='false';
process.env.OPENAI_API_KEY='';
process.env.YANDEX_API_KEY='';
const {db,allowUser,upsertTelegramUser,listRecipes,recordProviderRequest}=await import('../src/db.js');
const {startTrial,grantSubscription,getPendingFirstRecipe}=await import('../src/subscriptions.js');
const {offerForMissingDish,generateMissingDish,generationView,saveGeneratedDish,generationEvent}=await import('../src/catalog-generation.js');
const {suggestForEmptySearch}=await import('../src/suggestions.js');
const {createCatalogHandoff,resolveCatalogHandoff}=await import('../src/catalog-handoff-transport.js');
const {productReport}=await import('../src/product-analytics.js');
const {validCatalogGenerationReport}=await import('../src/catalog-generation-report.js');
const {createServer}=await import('../src/server.js');
const {makeTelegramInitData}=await import('../src/security.js');
let serial=863001;
function newUser() {
  const account=upsertTelegramUser({id:++serial,first_name:'Test'});
  allowUser(account.id);
  return account;
}
const dish='Суп из лунного сыра';
const recipe={title:dish,servings:2,prepMinutes:10,cookMinutes:15,ingredients:[{name:'сыр',raw:'100 г сыра',quantity:100,unit:'г'}],steps:[{position:1,text:'Натри сыр.'}],tags:[],warnings:[]};
const generator = (before=()=>{}) => (u,q,o)=>suggestForEmptySearch(u,q,{...o,generate:async()=>{
  await before();
  recordProviderRequest({userId:u,operation:'recipe_generation',model:'fixture',inputUnits:17,outputUnits:29,status:'ok',usageComplete:true});
  return recipe;
}});
test.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});

test('one personal generation for repeated presses, explicit idempotent save and measured provider usage',async()=>{
  const user=newUser(), other=newUser();
  startTrial(user.id);
  const ref=offerForMissingDish(user.id,dish);
  generationEvent(user.id,ref,'offeredChat');
  assert.equal(offerForMissingDish(user.id,dish),ref);
  assert.throws(()=>generationView(other.id,ref),{status:404});
  let calls=0, release;
  const gate=new Promise(r=>release=r);
  const gen=generator(async()=>{calls++;await gate;});
  const requests=Array.from({length:11},()=>generateMissingDish(user.id,ref,0,gen));
  release();
  for(const view of await Promise.all(requests))assert.equal(view.state,'ready');
  assert.equal(calls,1);
  assert.equal(listRecipes(user.id).length,0);
  assert.throws(()=>saveGeneratedDish(other.id,ref),{status:404});
  const saved=saveGeneratedDish(user.id,ref);
  assert.deepEqual(saveGeneratedDish(user.id,ref),saved);
  assert.equal((await generateMissingDish(user.id,ref,0,assert.fail)).saved,true);
  assert.equal(listRecipes(user.id).length,1);
  const report=productReport([user]).catalogGeneration;
  assert.ok(validCatalogGenerationReport(report));
  for (const key of ['clicked','started','ready','saved','calls','offered'])assert.equal(report[key],1,key);
  assert.equal(report.input,17);assert.equal(report.output,29);
  assert.equal(productReport([other]).catalogGeneration.calls,0);
  assert.equal(validCatalogGenerationReport({...report,unmetered:2}),false);
  db.prepare("UPDATE search_offers SET created_at='2000-01-01' WHERE id=?").run(ref);
  await assert.rejects(generateMissingDish(user.id,ref),{status:404});
});

test('first result stays private and unsaved until access is activated and the owner saves',async()=>{
  const {id}=newUser(), ref=offerForMissingDish(id,dish);
  const view=await generateMissingDish(id,ref,0,generator());
  assert.equal(view.state,'locked');assert.ok(!view.recipe);
  assert.equal(getPendingFirstRecipe(id).recipeId,'search:'+ref);
  assert.equal(listRecipes(id).length,0);
  assert.throws(()=>saveGeneratedDish(id,ref),{status:402});
  startTrial(id);
  assert.equal(generationView(id,ref).recipe.title,dish);
  assert.equal(listRecipes(id).length,0);
  saveGeneratedDish(id,ref);
  db.prepare("UPDATE user_trials SET expires_at='2000-01-01' WHERE user_id=?").run(id);
  assert.equal(generationView(id,ref).state,'locked');
  const second=offerForMissingDish(id,'Северная похлёбка');
  await assert.rejects(generateMissingDish(id,second,0,assert.fail),{status:402});
  for(const plan of ['subscription','premium']){
    grantSubscription(id,plan,new Date(Date.now()+86400000));
    assert.equal(generationView(id,ref).state,'ready');
  }
});

test('confirmed failure requires a new attempt number, refusal cannot be replayed and positive results do not generate',async()=>{
  const {id}=newUser();startTrial(id);
  const ref=offerForMissingDish(id,dish), fail=()=>{throw Error('fixture');};
  assert.equal((await generateMissingDish(id,ref,0,fail)).state,'failed');
  assert.equal((await generateMissingDish(id,ref,0,assert.fail)).state,'failed');
  assert.equal((await generateMissingDish(id,ref,1,()=>{throw Object.assign(Error('Уточни запрос'),{code:'RECIPE_SAFETY_REFUSAL'});})).state,'refused');
  assert.equal((await generateMissingDish(id,ref,2,assert.fail)).state,'refused');
  await assert.rejects(generateMissingDish(id,offerForMissingDish(id,'Оливье'),0,assert.fail),{status:409});
});

test('different offers share the server AI rate limit, while retries of a ready card remain free',async()=>{
  const {id}=newUser();startTrial(id);
  const ref=offerForMissingDish(id,dish);
  await generateMissingDish(id,ref,0,generator());
  for(let n=0;n<7;n++){
    const another=offerForMissingDish(id,'Северная похлёбка '+n);
    await generateMissingDish(id,another,0,()=>{throw Error('fixture');});
  }
  await assert.rejects(generateMissingDish(id,offerForMissingDish(id,'Лунное соте'),0,assert.fail),{status:429});
  assert.equal((await generateMissingDish(id,ref,0,assert.fail)).state,'ready');
});
test('public search handoff keeps the original query and becomes bound to the first bot account',async()=>{
  const a=newUser(),b=newUser(),input={platform:'telegram',flowId:randomUUID(),sessionId:randomUUID(),searchQuery:dish};
  const link=createCatalogHandoff(input);
  const token=new URL(link.url).searchParams.get('start');
  assert.ok(!link.url.includes(dish));
  assert.equal((await resolveCatalogHandoff(token,{userId:a.id})).searchQuery,dish);
  await assert.rejects(resolveCatalogHandoff(token,{userId:b.id}),{status:403});
  assert.equal(listRecipes(a.id).length,0);
  assert.throws(()=>createCatalogHandoff({...input,searchQuery:'Оливье'}));
});

test('authenticated name search, free positive results and immutable offer query over HTTP',async()=>{
  const user=newUser(), other=newUser();
  const server=createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const url='http://127.0.0.1:'+server.address().port;
  const headers=u=>({authorization:'tma '+makeTelegramInitData({id:Number(u.telegram_id),first_name:'Test'},process.env.TELEGRAM_BOT_TOKEN),'content-type':'application/json'});
  const search=async q=>(await fetch(url+'/api/catalog-name-search?q='+encodeURIComponent(q),{headers:headers(user)})).json();
  try{
    assert.ok(!(await search('Оливье')).generation);
    const {generation:g}=await search(dish);
    assert.equal(g.state,'offered');
    const path=url+'/api/catalog-generation/'+g.ref+'/create';
    assert.equal((await fetch(path,{headers:headers(user)})).status,405);
    assert.equal((await fetch(path,{method:'POST',headers:headers(other),body:'{}'})).status,404);
    assert.equal((await fetch(path,{method:'POST',body:'{}'})).status,401);
    assert.equal(db.prepare('SELECT count(*) n FROM provider_requests WHERE user_id=?').get(user.id).n,0);
  }finally{await new Promise(r=>server.close(r));}
});

