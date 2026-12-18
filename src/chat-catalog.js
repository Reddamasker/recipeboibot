import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { catalogIntent, isRefinement } from './catalog-intent.js';
import { offerForMissingDish, generationEvent, generationView, generationAccessText, generateMissingDish, saveGeneratedDish } from './catalog-generation.js';
import { createSearchOffer, getPendingIntent, resolvePrivateTelegramUser, setPendingIntent } from './db.js';
import { catalogSearch } from './web-catalog.js';
import { identifyProductStep, identifyProductUser, recordProduct } from './product-analytics.js';
import { assertMaxDeliveryAvailable } from './max-api-error.js';

// Keep media, forwards, commands, actual recipes and existing dialogues on
// their original paths. A short chat message alone is not an import request.
export const forwardedRecipe = m => Boolean(m.forward_origin || m.forward_from || m.forward_from_chat || m.forward_date || m.maxLinkedContent);
const header=/(?:ингредиенты|приготовление|состав|способ приготовления|шаг\s*\d+)\s*[:\n]/iu;
const quantities=/(?:^|[^\p{L}\d])\d+(?:[.,/]\d+)?\s*(?:к?г|гр|мл|л|шт|ст\.?\s*л|ч\.?\s*л|минут\p{L}*|мин|стакан\p{L}*|лож\p{L}*)(?=$|[^\p{L}])/giu;
const actions=/(?:^|[\s.,])(?:нареж|пореж|нарез|вылож|всып|перемеш|смеша|смешив|смешай|взби|взбей|взболта|взять|добавля|добавит|обжар|разогре|запека|варим|варить|отвар|обвари|залей|влей|выпека|тушим|посоли|жарим|жарить|пожар|вылить|готовим|запечь|разомни|нашинк|натереть|натира|перелож|тушить|перелить|соедин|отправляем)\p{L}*/giu;
const ask = /^(?:(?:подскажи|покажи|пришли|посоветуй|найди|дай|подбери)(?:\s+мне)?[,\s]+|(?:я\s+)?хочу\s+(?:приготовить\s+|сделать\s+)?|как\s+(?:приготовить|сготовить|готовить|сделать|делать|сварить|испечь|пожарить)\s+|рецепт(?:\s+блюда)?[\s:]+)/iu;
const smallTalk = /^(?:привет\p{L}*|здравствуй\p{L}*|добры[йе]\s+(?:день|утро|вечер)|доброе утро|спасибо|хорошо|пожалуйста|да|нет|ладно|ок|помоги|помощь|алло|тест|ку|ничего|ага|не знаю|не могу|не работает|не получилось|что|как|где|почему|зачем|когда|сколько|ты|я|это|мне|можно|давай|супер|круто|ясно|отмена|рецепт|хочу|найти|старт|бот|проверка|случайная реплика|добрый вечер|пока|спс|понятно)(?:\s|$|[,.!?])/iu;
export function dishInput(text) {
  const clean = text.normalize('NFKC').trim();
  const manual = /^(?:сохрани(?:ть)?|добавь|добавить|запиши)(?:\s+рецепт)?[\s:]+/iu;
  const title = clean.replace(manual,'').replace(ask,'').replace(/^рецепт[\s:]+/iu,'')
    .replace(/^[«"“\s]+|[»"”?!.,\s]+$/gu,'').replace(/\s+/g,' ').trim();
  const requesting = ask.test(clean);
  if(header.test(clean))return {kind:'recipe'};
  if(!requesting){
    const steps=clean.match(actions)?.length||0,amounts=clean.match(quantities)?.length||0;
    if(steps>=2 || amounts>=2 || (steps||amounts)&&/[,;:\n•]|[.!]\s/.test(clean)
      || (steps&&amounts) || (clean.includes('\n')&&/[\d,•–]/u.test(clean))
      || (clean.length>100&&(steps||amounts||/\n|продукты|приготовить|приготовьте/iu.test(clean))))return {kind:'recipe'};
  }
  if((title.length<3 && !/^щи$/iu.test(title)) || title.length>100 || !/^[\p{L}][\p{L}\d +'-]*$/u.test(title)
    || smallTalk.test(title) || title.split(' ').length>12 || /^(\p{L})\1+$/iu.test(title))return {kind:'help'};
  return {kind:'title',query:title,manual:manual.test(clean)};
}

// Ephemeral private-chat context. No raw messages in analytics or new DB tables.
const recent = new Map();
const ttl = 10*60*1000;
export function clearDishContext(userId){
  clearTimeout(recent.get(userId)?.timer);
  recent.delete(userId);
}
function rememberDish(userId,query){
  const now=Date.now();
  clearDishContext(userId);
  if(recent.size>=1000)clearDishContext(recent.keys().next().value);
  if(query.length<=100){
    const timer=setTimeout(()=>recent.delete(userId),ttl);
    timer.unref();
    recent.set(userId,{query,until:now+ttl,timer});
  }
}
function track(userId, phase, flowId, started, fields={}) {
  recordProduct(userId,'chat_catalog',{step:'other',flowId,detail:{phase,...fields},
    durationMs:started==null?null:Math.max(0,Date.now()-started)});
}
export function cancelDishChoice(userId,pending) {
  if(pending?.dishChoice)track(userId,'cancel',pending.dishChoice.id);
}
const help = 'Чтобы найти рецепт, напиши название блюда, например «Оливье». Чтобы сохранить свой, пришли ссылку, фото или текст с ингредиентами и шагами.';
const addOwn = 'Пришли ссылку, фото или текст рецепта с ингредиентами и шагами. Можно переслать сообщение или продиктовать рецепт. Для отмены — /cancel.';
const link = (text,url) => ({text,web_app:{url}});
async function deliver(userId,chatId,transport,phase,flowId,started,text,buttons) {
  try {
    await transport.send(chatId,text,buttons?.length?{reply_markup:{inline_keyboard:buttons}}:{});
    assertMaxDeliveryAvailable();
    track(userId,phase,flowId,started);
  } catch(error) {
    track(userId,'error',flowId,started);
    throw error;
  }
}
export async function sendDishResults(userId,chatId,query,transport,refined=false) {
  const started=Date.now();
  const result=catalogSearch(new URLSearchParams({q:query}));
  const found=result.recipes.slice(0,3);
  const alternative=result.alternative;
  const nearby=alternative?catalogSearch(new URLSearchParams({q:alternative.query})).recipes.slice(0,3):[];
  rememberDish(userId,query);
  const ref=found.length?randomUUID():createSearchOffer(userId,query);
  const offerRef=found.length?null:offerForMissingDish(userId,query);
  track(userId,'search',ref,undefined,{refined,interpreted:!!result.interpretation,alternative:!!nearby.length});
  const url=dish=>transport.webAppUrl({view:'discover',chatRef:ref,dish});
  const rows=found.length?found.map(r=>[link(r.title.slice(0,64),url(r.id))]):[[link('Уточнить поиск',url())],[{text:'Создать рецепт с ИИ',callback_data:'dish:ai:0:'+offerRef}]];
  let text=found.length?(found.length===1?'Нашёл рецепт. Открой карточку, чтобы посмотреть ингредиенты и шаги.':'Нашёл несколько рецептов. Выбери, какой открыть.')
    :'Такого блюда пока нет в каталоге. '+generationAccessText(userId);
  if(found.length && result.interpretation)text=result.interpretation.join(' · ')+'. '+text;
  if(nearby.length){
    text='Точного совпадения нет. Вот другие '+alternative.label+'. По исходному запросу можно создать рецепт с ИИ. '+generationAccessText(userId);
    rows.unshift(...nearby.map(r=>[link(r.title.slice(0,64),url(r.id))]));
  }
  const available=rows.every(row=>row[0].callback_data || row[0].web_app.url);
  await deliver(userId,chatId,transport,available?(found.length?'matched':'missing'):'error',ref,started,
    available?text:'Не удалось открыть «Подобрать». Попробуй ещё раз позже.',available?rows:[]);
  if(available && !found.length) generationEvent(userId,offerRef,'offeredChat');
}

export async function handleDishText(message,user,text,pending,transport) {
  if(config.legacyRecipeFlowsEnabled || !user.is_allowed || !text || text.startsWith('/') || message.photo?.length
    || message.audio || message.voice || message.document || message.video || message.sticker || forwardedRecipe(message)
    || /https?:\/\//i.test(text) || pending && pending.kind!=='recipe-save')return false;
  const previous=recent.get(user.id);
  clearDishContext(user.id);
  // A standalone portion count with no active search or current onboarding
  // may belong to a retired planner. Leave its persisted state untouched.
  const active=previous && previous.until>Date.now();
  if(!pending && !active && /^на (?:двоих|троих|четверых|\d+)$/iu.test(text))return false;
  const follow=isRefinement(text);
  if(follow && !pending?.ownRecipe && !pending?.explicitSave && (!pending||pending.collectionOnboarding)){
    const query=active?previous.query+' '+text.trim().replace(/^(?:а|давай|хочу)\s+/iu,''):null;
    if(!query || query.length>100){
      await deliver(user.id,message.chat.id,transport,'help',randomUUID(),Date.now(),'Какое блюдо ты хочешь приготовить? Например, «Простая пицца» или «Ужин на шестерых».');
    }else await sendDishResults(user.id,message.chat.id,query,transport,true);
    return true;
  }
  const input=dishInput(text);
  if(input.kind==='help' && /^что (?:можно )?(?:приготовить|сготовить) /iu.test(text) &&
    text.length<=100 && !/[\n\r]/u.test(text) && catalogIntent(text)){
    input.kind='title';input.query=text.replace(/[?!.,]+$/u,'');
  }
  if(input.kind==='recipe')return false;
  const id=randomUUID(),started=Date.now(),chatId=message.chat.id;
  identifyProductStep('other');
  cancelDishChoice(user.id,pending);
  if(pending?.dishChoice)setPendingIntent(user.id,{...pending,dishChoice:undefined});
  if(input.kind==='help'){
    await deliver(user.id,chatId,transport,'help',id,started,pending?.ownRecipe?addOwn:help);
  }else if(pending?.ownRecipe){
    await deliver(user.id,chatId,transport,'help',id,started,addOwn);
  }else if(input.manual || pending?.kind==='recipe-save' && (pending.explicitSave || !pending.collectionOnboarding)){
    setPendingIntent(user.id,{...pending,kind:'recipe-save',explicitSave:true,dishChoice:{id,query:input.query}});
    await deliver(user.id,chatId,transport,'choice',id,started,'Найти готовый рецепт или добавить свой?',[
      [{text:'Найти рецепт',callback_data:'dish:find:'+id}],[{text:'Добавить свой',callback_data:'dish:add:'+id}]
    ]);
  }else await sendDishResults(user.id,chatId,input.query,transport);
  return true;
}

export async function handleDishCallback(cb,transport) {
  const ai = /^dish:(ai|save):(\d{1,5}):([a-f0-9-]{36})$/.exec(cb.data || '');
  if (ai) {
    if (cb.message?.chat?.type!=='private' || !cb.from || String(cb.from.id)!==String(cb.message.chat.id)) return true;
    const user = resolvePrivateTelegramUser(cb.from), chatId = cb.message.chat.id;
    if (!user.is_allowed) return true;
    identifyProductUser(user.id); identifyProductStep('request');
    const [,action,attempt,ref] = ai;
    const url = transport.webAppUrl({view:'discover',chatRef:ref});
    const rows = [[link('Уточнить поиск',url)]];
    let message, ready = false;
    try {
      const prior = generationView(user.id,ref);
      await transport.answer(cb.id,action==='ai' && prior.state==='offered'?'Составляю рецепт…':null).catch(()=>{});
      if (action==='save') {
        saveGeneratedDish(user.id,ref);
        message = 'Рецепт сохранён в твоей коллекции.';
        rows[0] = [link('Мои рецепты',transport.webAppUrl({view:'collection'}))];
      } else {
        const view = await generateMissingDish(user.id,ref,Number(attempt));
        if (view.state==='ready') {
          ready = true;
          message = 'Создано с ИИ · '+view.recipe.title.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
          rows[0] = [link('Открыть рецепт',transport.webAppUrl({view:'discover',chatRef:ref,generated:'1'}))];
          if (!view.saved) rows.push([{text:'Сохранить',callback_data:'dish:save:0:'+ref}]);
          rows.push([link('Уточнить поиск',url)]);
        } else if (view.state==='locked') {
          message = 'Первый рецепт готов. Ингредиенты и шаги откроются с пробным периодом или подпиской.';
          rows.unshift([link('Открыть рецепт',transport.webAppUrl({view:'benefits'}))]);
        } else {
          message = view.message || 'Рецепт готовится. Открой поиск, чтобы проверить результат.';
          if (view.state==='failed') rows.unshift([{text:'Повторить создание',callback_data:'dish:ai:'+view.attempt+':'+ref}]);
        }
      }
    } catch (error) {
      message = error.status===404 ? 'Срок предложения истёк. Напиши название ещё раз.' : error.status===402 ? generationAccessText(user.id) : 'Не удалось выполнить действие. Повтори поиск.';
      if (error.status===404) rows.length=0;
      if (error.status===402) rows.unshift([link('Условия доступа',transport.webAppUrl({view:'offer'}))]);
    }
    await transport.update(chatId,cb.message.message_id,message,{inline_keyboard:rows});
    assertMaxDeliveryAvailable();
    if (ready) generationEvent(user.id,ref,'delivered');
    return true;
  }
  const match=String(cb.data||'').match(/^dish:(find|add):([a-f0-9-]{36})$/);
  if(!match)return false;
  if(cb.message?.chat?.type!=='private'||!cb.from||String(cb.from.id)!==String(cb.message.chat.id))return true;
  const user=resolvePrivateTelegramUser(cb.from),pending=getPendingIntent(user.id);
  identifyProductUser(user.id);identifyProductStep('other');
  const [,action,id]=match,choice=pending?.dishChoice;
  const valid=!config.legacyRecipeFlowsEnabled && user.is_allowed && pending?.kind==='recipe-save' && choice?.id===id;
  // Claim the choice synchronously before the first network call.
  if(valid){
    setPendingIntent(user.id,{...pending,collectionOnboarding:action==='find'||pending.collectionOnboarding,
      explicitSave:action==='add',ownRecipe:action==='add',dishChoice:undefined});
    track(user.id,action,id);
  }
  // A delayed callback acknowledgement can expire even though the message is deliverable.
  await transport.answer(cb.id,valid?null:'Выбор уже закрыт. Напиши название ещё раз.').catch(()=>{});
  if(!valid)return true;
  if(action==='find')await sendDishResults(user.id,cb.message.chat.id,choice.query,transport);
  else await deliver(user.id,cb.message.chat.id,transport,'prompt',id,Date.now(),addOwn);
  return true;
}
