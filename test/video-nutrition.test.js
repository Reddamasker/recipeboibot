import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'video-nutrition-'));
Object.assign(process.env,{DATABASE_PATH:path.join(dir,'private.sqlite'),TELEGRAM_POLLING:'false',TELEGRAM_BOT_TOKEN:'123:qa-nutrition'});
const {db,allowUser,upsertTelegramUser,createRecipe,getRecipe,updateRecipe,createRecipeShare}=await import('../src/db.js');
const {startTrial}=await import('../src/subscriptions.js');
const {makeTelegramInitData}=await import('../src/security.js');
const {createServer}=await import('../src/server.js');
const {importUrl}=await import('../src/importer.js');
const {videoNutritionInput,runVideoNutrition,retryVideoNutrition}=await import('../src/video-nutrition.js');
const {productReport,validProductReport}=await import('../src/product-analytics.js');
const actor={id:710479,first_name:'QA'};
const user=upsertTelegramUser(actor);
allowUser(user.id);startTrial(user.id);
const source={title:'Рецепт',ingredients:[{name:'слива',raw:'слива — 80 г',quantity:80,unit:'г'},{name:'киноа',raw:'киноа',quantity:null,unit:null}],steps:[{text:'Смешать продукты.'}],warnings:[]};
const n={calories:120,protein:7,fat:4,carbs:15,basis:'serving',servings:2,source:'recipe'};
const url='https://www.instagram.com/reel/VideoQa/';
const adapters={extractSocial:async()=>({url,text:'подтверждённое описание рецепта '.repeat(5),warnings:[]}),normalize:async input=>{assert.equal(input.deferNutrition,true);return structuredClone(source);}};
const server=createServer();
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const headers={authorization:'tma '+makeTelegramInitData(actor,process.env.TELEGRAM_BOT_TOKEN)};
test.after(async()=>{await new Promise(r=>server.close(r));db.close();fs.rmSync(dir,{recursive:true,force:true});});

test('video is readable before nutrition, survives calculation failure, and bounds explicit retries',async()=>{
  const {recipe}=await importUrl(user.id,url,adapters);
  const api='/api/recipes/'+recipe.id;
  assert.equal((await importUrl(user.id,url,adapters)).state,'existing');
  async function read(route,method='GET'){
    const response=await fetch(base+route,{method,headers});assert.equal(response.status,200);return response.json();
  }
  assert.equal((await read(api)).nutritionState,'pending');
  assert.deepEqual((await read(api)).ingredients,source.ingredients);
  const token=createRecipeShare(user.id,recipe.id);
  assert.equal((await read('/api/shares/'+token)).nutritionState,'pending');
  const fail=()=>{throw Error('provider timeout');};
  for(let i=1;i<=3;i++){
    assert.ok(await runVideoNutrition(fail));
    assert.equal(await runVideoNutrition(fail),false);
    const failed=await read(api+'/nutrition');
    assert.equal(failed.nutritionState,'failed');assert.equal(failed.nutritionRetryAvailable,i<3);
    const retried=await read(api+'/nutrition','POST');await read(api+'/nutrition','POST');
    assert.equal(retried.nutritionState,i<3?'pending':'failed');
  }
  assert.deepEqual((await read(api)).steps,source.steps);
  const report=productReport([user]);assert.equal(report.videoNutrition.card.samples,1);
  assert.equal(report.videoNutrition.nutrition.samples,0);assert.equal(report.videoNutrition.failures,3);
  assert.equal(validProductReport({...report,platform:'max'}),true);
  assert.equal(validProductReport({...report,platform:'max',videoNutrition:{...report.videoNutrition,card:{samples:1,p50:null,p95:null}}}),false);
});

test('concurrent edit discards old calculation, preserves notes and only fills missing quantities',async()=>{
  const recipe=createRecipe(user.id,{...videoNutritionInput(source,{created_at:new Date().toISOString()}),status:'ready'});
  let release;
  const running=runVideoNutrition(async()=>{await new Promise(r=>release=r);return {...source,nutrition:n};});
  const edited=[{...source.ingredients[0],quantity:160},source.ingredients[1]];
  updateRecipe(user.id,recipe.id,{ingredients:edited});
  release();await running;
  assert.equal(getRecipe(user.id,recipe.id).nutritionState,'pending');
  assert.equal(getRecipe(user.id,recipe.id).nutrition,null);
  await runVideoNutrition(async(_,r)=>{
    updateRecipe(user.id,r.id,{notes:'Моя заметка',warnings:['Моя пометка']});
    return {...r,nutrition:n,servings:2,ingredients:[r.ingredients[0],{...r.ingredients[1],quantity:35,unit:'г',comment:'Примерное количество'}],warnings:['Число порций оценено приблизительно.']};
  });
  const result=getRecipe(user.id,recipe.id);
  assert.equal(result.nutritionState,'ready');assert.equal(result.nutrition.calories,120);assert.equal(result.notes,'Моя заметка');
  assert.deepEqual(result.ingredients[0],edited[0]);assert.match(result.ingredients[1].comment,/Примерное/);
  assert.deepEqual(result.warnings,['Моя пометка','Число порций оценено приблизительно.']);
  assert.deepEqual(result.steps,source.steps);assert.equal(await runVideoNutrition(),false);
  assert.equal(retryVideoNutrition(user.id,result.id).nutritionState,'ready');
});
test('source nutrition appears immediately and complete author quantities remain intact',async()=>{
  const complete={...source,nutrition:n,servings:2,ingredients:source.ingredients.slice(0,1)};
  const recipe=createRecipe(user.id,{...videoNutritionInput(complete,{created_at:new Date().toISOString()}),status:'ready'});
  assert.equal(recipe.nutritionState,'ready');assert.equal(recipe.nutrition.source,'recipe');assert.equal(await runVideoNutrition(),false);
});

test('the first card displays the source range and labels its numeric estimate',()=>{
  for (const quantity of [null,2.5]) {
    const item={name:'цедра апельсина',raw:'Цедра апельсина — 2–3 г',unit:'г',quantity};
    const result=videoNutritionInput({...source,ingredients:[item]}, {created_at:new Date().toISOString()});
    assert.equal(result.ingredients[0].quantity,2.5);
    assert.match(result.ingredients[0].comment,/2–3 г/);
    assert.match(result.ingredients[0].comment,/примерное/);
    assert.equal(result.ingredients[0].raw,item.raw);
  }
});
