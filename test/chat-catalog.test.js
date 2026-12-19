import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function chatFixture() {
  const assert=(await import('node:assert/strict')).default;
  const {config}=await import('./src/config.js'),max=config.botPlatform==='max';
  const {db,getPendingIntent,resolvePrivateTelegramUser,createRecipe,allowUser}=await import('./src/db.js');
  const {normalizeMaxUpdate}=await import('./src/max-events.js');
  const {handleChatUpdate}=await import('./src/telegram.js');
  const {dishInput}=await import('./src/chat-catalog.js');
  for(const name of ['Щи','Как приготовить оливье?','Хочу оливье','Блины на 1 литр молока','Оладьи за 15 минут'])assert.equal(dishInput(name).kind,'title',name);
  for(const text of ['И','Спасибо','Как дела?','Не могу войти','Сколько варить гречку?'])assert.equal(dishInput(text).kind,'help',text);
  for(const text of ['Лук, яйца. Нарежьте лук и обжарьте.','Ингредиенты: творог и яйцо. Перемешать.','Суп\nКартофель 2 шт\nЗалить водой'])assert.equal(dishInput(text).kind,'recipe',text);
  const {getPendingFirstRecipe,requireDinnerEntry,stageFirstRecipe,assertFirstRecipeReadable}=await import('./src/subscriptions.js');
  const {createServer}=await import('./src/server.js');
  const {makeTelegramInitData}=await import('./src/security.js');
  const real=globalThis.fetch,delivered=[],id=937112,actor={user_id:id,first_name:'Test'},from={id:max?'max:'+id:id,first_name:'Test'},chat={id:from.id,type:'private'};
  let seq=0,net=0,fail=false;
  globalThis.fetch=async (input,options={})=>{
    const url=new URL(input),body=JSON.parse(options.body||'{}');
    if(!['api.telegram.org','platform-api2.max.ru'].includes(url.hostname)){net++;throw Error('Network disabled');}
    if(!/answerCallbackQuery|\/answers/.test(url.pathname)) {
      if(fail)throw Error('delivery fixture');
      delivered.push(body);
    }
    return Response.json({ok:true,result:{message_id:delivered.length},success:true,message:{body:{mid:'chat-'+delivered.length,text:body.text},recipient:{chat_id:id,chat_type:'dialog'}}});
  };
  const msg=async(text,extra={})=>{
    const mid=String(++seq);
    const update=max&&!Object.keys(extra).length?normalizeMaxUpdate(text==='/start'?{update_type:'bot_started',user:actor,chat_id:id,timestamp:seq}:{update_type:'message_created',timestamp:seq,message:{sender:actor,recipient:{chat_type:'dialog',chat_id:id},body:{mid,text}}}):{message:{from,chat,message_id:mid,text,...extra}};
    await handleChatUpdate(update);return delivered.at(-1);
  };
  const buttons=r=>max?r.attachments[0].payload.buttons.flat():r.reply_markup.inline_keyboard.flat();
  const route=button=>max?JSON.parse(Buffer.from(button.payload,'base64url')):Object.fromEntries(new URL(button.web_app.url).searchParams);
  const click=async button=>{
    const cb='cb-'+(++seq),data=button.callback_data||button.payload;
    const update=max?normalizeMaxUpdate({update_type:'message_callback',callback:{callback_id:cb,user:actor,payload:data},message:{sender:{is_bot:true,user_id:77},recipient:{chat_type:'dialog',chat_id:id},body:{mid:'chat-'+delivered.length}}}):{callback_query:{id:cb,from,message:{chat},data}};
    assert.ok(update);await handleChatUpdate(update);return delivered.at(-1);
  };
  const count=t=>db.prepare('SELECT count(*) n FROM '+t).get().n;
  await msg('/start');
  const user=resolvePrivateTelegramUser(from);
  assert.equal(getPendingIntent(user.id).explicitSave,false);
  for(const q of ['Картошка с рёбрами','Из картошки и свиных ребер','С картошкой и ребрами']){
    const ribs=buttons(await msg(q));
    assert.ok(ribs.length && ribs.every(b=>/р[её]бр/iu.test(b.text)),q);
  }
  const chicken=await msg('Что можно сготовить из куриного филе быстро и вкусно?');
  assert.match(chicken.text,/До 30 мин/);
  assert.ok(buttons(chicken).every(b=>route(b).dish));
  assert.ok(buttons(await msg('Что можно сготовить из куриного филе?')).some(b=>/филе/iu.test(b.text)));
  for(const [q,offerTitle] of [['Зимний салат',/варианты оливье/iu],['как делать салат зимний рецепт',/варианты оливье/iu],['Что приготовить на Новый год на горячее?',/блюда в духовке/iu]]){
    const related=await msg(q);
    assert.match(related.text,/Точного совпадения нет/);
    assert.match(related.text,offerTitle);
    const suggested=buttons(related);
    assert.ok(suggested.some(b=>b.text==='Создать рецепт с ИИ'));
    assert.ok(route(suggested[0]).dish);
    const flags=JSON.parse(db.prepare("SELECT detail_json FROM product_events WHERE user_id=? AND event='chat_catalog' AND json_extract(detail_json,'$.phase')='search' ORDER BY rowid DESC LIMIT 1").get(user.id).detail_json);
    assert.equal(flags.alternative,true);
    assert.equal(JSON.stringify(flags).includes(q),false);
  }
  const pizzas=buttons(await msg('рецепты пиццы на доставку что то новое'));
  assert.ok(pizzas.length && pizzas.every(b=>/пицц/i.test(b.text)&&!/тесто для/i.test(b.text)));
  for(const follow of ['Простое','А попроще']){
    const found=buttons(await msg(follow));assert.ok(found.length&&found.every(b=>/пицц/i.test(b.text)));
  }
  await msg('/start');
  assert.match((await msg('Простое')).text,/Какое блюдо/);
  const offer=await msg('пицца с морепродуктами');
  assert.match(offer.text,/Точного совпадения нет/);
  assert.ok(buttons(offer).some(b=>/пицц/i.test(b.text)));
  assert.ok(buttons(offer).some(b=>/Создать рецепт с ИИ/.test(b.text)));
  const refined=await msg('Простое');
  assert.match(refined.text,/Точного совпадения нет/);
  assert.ok(db.prepare("SELECT 1 FROM search_offers WHERE user_id=? AND query=?").get(user.id,'пицца с морепродуктами Простое'));
  await msg('Оливье');
  assert.ok(buttons(await msg('Попроще')).every(b=>/оливье/i.test(b.text)));
  await msg('/cancel');
  await msg('Пицца');
  const servings=await msg('на троих');
  assert.match(servings.text,/От 3 порций/);
  assert.ok(buttons(servings).some(b=>/пицц/i.test(b.text)));
  await msg('/cancel');
  assert.match((await msg('Побыстрее')).text,/Какое блюдо/);
  await msg('/start');
  for(const name of ['Оливье','Хочу оливье','Как приготовить оливье?','оливе','найди рецепт оливье']){
    const b=buttons(await msg(name))[0],p=route(b);
    assert.equal(p.dish,'ru-olivier',name);assert.equal(p.view,'discover');assert.ok(p.chatRef);
    assert.match(b.text,/оливье/i);assert.ok(!p.recipe&&!p.q);
  }
  await msg('/start');
  assert.deepEqual(buttons(await msg('Оливье')).map(b=>route(b).dish),
    ['ru-olivier','ru-olivier-chicken','ru-olivier-beef']);
  assert.equal(route(buttons(await msg('Рыба запеченная'))[0]).dish,'fish-potato');
  assert.equal(route(buttons(await msg('Курзе с творогом'))[0]).dish,'dag-kurze-curd');
  assert.equal(buttons(await msg('Суп')).length,3);
  for(const t of ['И','Привет','Спасибо большое','?'])assert.match((await msg(t)).text,/Чтобы найти/);
  const noMatches=buttons(await msg('Как приготовить суп из лунного сыра?')),absent=noMatches[0],ref=route(absent).chatRef;
  assert.equal(noMatches[1].text,'Создать рецепт с ИИ');
  assert.match(noMatches[1].callback_data||noMatches[1].payload,/^dish:ai:0:/);
  assert.equal(absent.text,'Уточнить поиск');assert.ok(!JSON.stringify(route(absent)).includes('сыр'));
  const server=createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const address='http://127.0.0.1:'+server.address().port+'/api/chat-catalog?ref='+ref;
  const query=(uid,method='GET')=>real(address,{method,headers:uid?{authorization:(max?'mxa ':'tma ')+makeTelegramInitData({id:uid,first_name:'Test'},max?config.maxToken:config.telegramToken)}:{}});
  try{
    assert.equal((await query()).status,401);
    const response=await query(id);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
    const data=await response.json();assert.equal(data.query,'суп из лунного сыра');assert.equal(data.result.total,0);
    allowUser(resolvePrivateTelegramUser({id:max?'max:'+(id+1):id+1,first_name:'Other'}).id);
    assert.equal((await query(id+1)).status,404);
    assert.equal((await query(id,'POST')).status,405);
    db.prepare("UPDATE search_offers SET created_at='2020-01-01' WHERE id=?").run(ref);
    assert.equal((await query(id)).status,404);
    const offerRef=(noMatches[1].callback_data||noMatches[1].payload).split(':').at(-1);
    db.prepare("UPDATE search_offers SET created_at='2020-01-01' WHERE id=?").run(offerRef);
    assert.match((await click(noMatches[1])).text,/Срок предложения истёк/);
  }finally{await new Promise(r=>server.close(r));}
  await msg('/save');
  let choice=buttons(await msg('Оливье'));
  assert.deepEqual(choice.map(b=>b.text),['Найти рецепт','Добавить свой']);
  assert.equal(route(buttons(await click(choice[0]))[0]).dish,'ru-olivier');
  const n=delivered.length;
  await click(choice[1]);assert.equal(delivered.length,n);
  await msg('/start collection_save');
  choice=buttons(await msg('Оливье'));
  assert.match((await click(choice[1])).text,/ингредиентами/);
  assert.equal(getPendingIntent(user.id).ownRecipe,true);
  await msg('/cancel');assert.equal(getPendingIntent(user.id),null);
  await msg('Сохранить');choice=buttons(await msg('Оливье'));await msg('/cancel');
  await click(choice[0]);assert.equal(getPendingIntent(user.id),null);
  await msg('/feedback');assert.equal(getPendingIntent(user.id).kind,'feedback');
  await msg('/cancel');assert.equal(getPendingIntent(user.id),null);
  await msg('/start');
  await msg('Оливье',{photo:[{file_id:'fixture-file',file_unique_id:'fixture-unique'}]});
  assert.equal(count('photo_import_drafts'),1);await msg('/cancel');assert.equal(count('photo_import_drafts'),0);
  await msg('/start');await msg('Яйцо',{forward_origin:{type:'user'}});
  assert.ok(!delivered.some(b=>/Извлекаю/.test(b.text)));
  assert.equal(count('import_jobs'),0);assert.equal(count('provider_requests'),0);assert.equal(net,0);
  requireDinnerEntry(user.id);
  const locked=createRecipe(user.id,{title:'Private',status:'ready',ingredients:[{name:'Private'}],steps:[{text:'Private'}]});
  stageFirstRecipe(user.id,{recipe:locked,recipeId:locked.id,source:'request'});
  const before=getPendingFirstRecipe(user.id);
  assert.equal(route(buttons(await msg('Оливье'))[0]).dish,'ru-olivier');
  assert.throws(()=>assertFirstRecipeReadable(user.id,{recipeId:locked.id}),{status:402});
  assert.deepEqual(getPendingFirstRecipe(user.id),before);
  fail=true;await assert.rejects(msg('Оливье'));fail=false;
  const rows=db.prepare("SELECT detail_json FROM product_events WHERE event='chat_catalog'").all();
  assert.ok(rows.some(r=>JSON.parse(r.detail_json).phase==='error'));
  assert.doesNotMatch(JSON.stringify(rows),/олив|лунного|https:|ингредиент/i);
  assert.equal(count('provider_requests'),0);assert.equal(net,0);
  db.close();
}

for(const platform of ['telegram','max'])test(platform+' private chat finds dishes before import, guards callbacks, search ownership and trial access',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dish-query-'));
  try{
    const child=spawnSync(process.execPath,['--import', './scripts/fixtures/max-virtual-time.mjs', '--input-type=module','-e','await ('+chatFixture.toString()+')()'],{encoding:'utf8',timeout:60000,
      env:{...process.env,DATABASE_PATH:path.join(dir,'bot.sqlite'),BOT_PLATFORM:platform,TELEGRAM_BOT_TOKEN:'123:fixture',MAX_BOT_TOKEN:'max-fixture',MAX_BOT_USERNAME:'test_bot',TELEGRAM_POLLING:'false',TEST_CONTOUR:'false',LEGACY_RECIPE_FLOWS_ENABLED:'false',APP_URL:'https://recipes.example.test',DINNER_LLM_ENABLED:'false',DINNER_IMAGES_ENABLED:'false',OPENAI_API_KEY:'unused'}});
    assert.equal(child.status,0,child.stderr||child.error?.message);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
