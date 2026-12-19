import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { catalogSearch, catalogRecipe } from '../src/web-catalog.js';

const search = values => catalogSearch(new URLSearchParams(values));
test('Russian classics are discoverable by name, products and dish type with complete recipe cards', () => {
  for (const [q, id, meal, include] of [
    ['Оливье', 'ru-olivier', 'salad', 'горох'],
    ['Селёдка под шубой', 'ru-herring-fur-coat', 'salad', 'свёкла'],
    ['Мимоза', 'ru-mimosa-salad', 'salad', 'рыба'],
    ['Окрошка', 'ru-okroshka-kefir', 'soup', 'огурцы'],
    ['Блины', 'ru-kefir-blini', 'breakfast', 'яйца']
  ]) {
    assert.equal(search({q}).recipes[0]?.id, id, q);
    assert.ok(search({q, meal, include, cuisines:'russian'}).recipes.some(r => r.id === id), q);
    const card = catalogRecipe(id);
    assert.equal(card.image, '/assets/dinner/' + id + '.jpg');
    assert.ok(card.steps.length >= 4 && card.ingredients.every(i => i.quantity > 0 && i.unit), q);
    assert.equal(card.nutrition.basis, 'serving');
    assert.equal(card.nutrition.servings, card.servings);
    const { calories, protein, fat, carbs } = card.nutrition;
    assert.ok(calories > 0 && Math.abs(4 * (protein + carbs) + 9 * fat - calories) < calories * .15, q);
  }
  assert.equal(search({q:'СЕЛЕДКА под шубой'}).recipes[0]?.id, 'ru-herring-fur-coat');
  assert.equal(search({q:'Салат оливье', include:'горох', diet:'vegetarian'}).total, 0);
  assert.equal(search({q:'Окрошка', diet:'dairy_free'}).total, 0);
  assert.equal(search({q:'Мимоза', exclude:'рыба'}).total, 0);
  assert.equal(search({q:'Блины', method:'pan', diet:'vegetarian'}).recipes[0]?.id, 'ru-kefir-blini');
});
test('public catalog paginates every house recipe once without returning full instructions in lists',()=>{
  const ids=[];
  for(let page=1;page<=search({}).pages;page++) for(const r of search({page}).recipes) {
    ids.push(r.id); assert.ok(!r.steps && !r.ingredients); assert.ok(catalogRecipe(r.id).steps.length);
  }
  assert.equal(ids.length,792); assert.equal(new Set(ids).size,792);
  assert.equal(search({page:-1}).page,1); assert.equal(search({page:999}).page,33);
});
test('cuisine, category and time compose and unknown values never silently widen results',()=>{
  const result=search({cuisine:'italian',category:'pasta',time:'30'});
  assert.ok(result.total>=3); assert.ok(result.recipes.every(r=>r.minutes<=30&&r.categories.includes('italian')&&r.categories.includes('pasta')));
  assert.equal(search({cuisine:'unknown'}).total,0);
  assert.ok(search({cuisine:'everyday'}).total>100);
  assert.ok(search({cuisine:'georgian'}).recipes.some(r=>r.id==='lobio'));
});
test('ingredients use food aliases, all included products and exclusions together',()=>{
  const result=search({include:'курица, рис',exclude:'молоко'});
  assert.ok(result.recipes.some(r=>r.id==='chicken-rice'));
  assert.ok(!search({q:'сливочном',exclude:'молоко'}).recipes.some(r=>r.id==='chicken-creamy'));
  assert.equal(search({include:'курица',exclude:'курица'}).total,0);
  assert.ok(search({q:'ТУШЕНОЙ КАПУСТОЙ'}).recipes.some(r=>r.id==='pork-cabbage'));
});
test('favorites are limited to explicit catalog IDs and fast sorting is monotonic',()=>{
  assert.equal(search({saved:''}).total,0);
  assert.deepEqual(search({saved:'pasta-tomato,private-recipe'}).recipes.map(r=>r.id),['pasta-tomato']);
  assert.equal(catalogRecipe('private-recipe'),null);
  const times=search({sort:'fast'}).recipes.map(r=>r.minutes);
  assert.deepEqual(times,[...times].sort((a,b)=>a-b));
});

const directory=fs.mkdtempSync(path.join(os.tmpdir(),'web-catalog-'));
Object.assign(process.env,{DATABASE_PATH:path.join(directory,'recipes.sqlite'),TELEGRAM_BOT_TOKEN:'123:catalog-test',TELEGRAM_POLLING:'false',DINNER_LLM_ENABLED:'false',DINNER_IMAGES_ENABLED:'false',OPENAI_API_KEY:'unused',BOT_PLATFORM:'telegram'});
// Register every case synchronously. An import between test registrations can
// let node:test finish the first batch before the HTTP fixtures are registered.
let server,base,db;
test.before(async()=>{
  const {createServer}=await import('../src/server.js');
  ({db}=await import('../src/db.js'));
  server=createServer();
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port;
});
test.after(async()=>{
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  db?.close();
  fs.rmSync(directory,{recursive:true,force:true});
});
test('anonymous browser gets the catalogue and a preview only, private API requires authentication',async()=>{
  const list=await fetch(base+'/api/catalog'); assert.equal(list.status,200);assert.equal((await list.json()).total,792);
  const recipe=await fetch(base+'/api/catalog/pasta-tomato');assert.equal(recipe.status,200);const preview=await recipe.json();
  assert.ok(preview.locked && preview.title && !preview.trialViewToken);
  for(const key of ['steps','ingredients','nutrition','sourceUrl','recipeViewToken'])assert.ok(!(key in preview),key);
  assert.equal((await fetch(base+'/api/catalog/pasta-tomato',{headers:{authorization:'tma forged'}})).status,401);
  assert.equal((await fetch(base+'/api/catalog/private-recipe')).status,404);
  assert.equal((await fetch(base+'/api/recipes')).status,401);
  assert.equal((await fetch(base+'/api/dinner/recipes/seed:pasta-tomato')).status,401);
  assert.equal((await fetch(base+'/api/catalog',{method:'POST'})).status,405);
});
test('filter preview is read-only, uncached and returns counts and a verified single change only',async()=>{
  for(const path of ['ingredients-v4/peas.webp','ingredients-v5/pollock.webp'])for(let i=0;i<96;i++){
    const image=await fetch(base+'/assets/filters/'+path);
    assert.equal(image.status,200);await image.arrayBuffer();
  }
  for(let i=0;i<94;i++){
    const bundle=await fetch(base+'/review/recime-20261109/discovery.js');
    assert.equal(bundle.status,200);await bundle.arrayBuffer();
  }
  const url=base+'/api/catalog/preview?cuisines=belarusian&method=pan&occasion=batch';
  const response=await fetch(url);
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{total:0,suggestion:{group:'occasion',id:'batch',label:'На несколько дней',total:7}});
  assert.equal((await fetch(url,{method:'POST'})).status,405);
  const plain=await fetch(base+'/api/catalog/preview?'+new URLSearchParams({q:'оливе',include:'горох'}));
  assert.deepEqual(await plain.json(),{total:3});
});
test('daily catalog API is uncached, read-only and resolves to an existing public recipe',async()=>{
  const response = await fetch(base+'/api/catalog/daily');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const value=await response.json();
  assert.equal(value.timeZone,'Europe/Moscow');
  assert.equal(value.recipe.title,catalogRecipe(value.recipe.id).title);
  assert.ok(Date.parse(value.nextChangeAt)>Date.parse(value.serverTime));
  assert.ok(Date.parse(value.nextChangeAt)-Date.parse(value.serverTime)<=86400000);
  const again=await (await fetch(base+'/api/catalog/daily?q=unknown&page=999')).json();
  if(again.date===value.date)assert.equal(again.recipe.id,value.recipe.id);
  assert.equal((await fetch(base+'/api/catalog/daily',{method:'POST'})).status,405);
});
test('catalog and direct recipe URLs work without messenger SDK and unknown recipes return 404',async()=>{
  for(const route of ['/recipes','/recipes/','/recipes/pasta-tomato']) {
    const response=await fetch(base+route),html=await response.text();assert.equal(response.status,200);assert.match(html,/catalog(?:-legacy)?\.js/);assert.doesNotMatch(html,/telegram-web-app|platform-bridge/);
  }
  assert.equal((await fetch(base+'/recipes/unknown')).status,404);
});

test('filter illustrations are served anonymously as WebP images',async()=>{
  for(const name of ['cuisine-everyday','ingredient-tomato']) {
    const response=await fetch(base+'/assets/filters/'+name+'.webp');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-type'),'image/webp');
    const bytes=Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0,4).toString(),'RIFF');
    assert.equal(bytes.subarray(8,12).toString(),'WEBP');
  }
});
