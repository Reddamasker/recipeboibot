// Local, offline review only. No campaign requests, metrics scripts or web server.
import { mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { SEED_RECIPES } from '../../src/dinner-seeds.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = resolve(process.argv[2] || join(root,'output/offer-review/pages'));
const source = resolve(root,'landing/offers');
const external = join(source,'assets');
mkdirSync(join(dir,'assets'),{recursive:true});
const copy = (from,name) => copyFileSync(resolve(root,from),join(dir,'assets',name || from.split('/').pop()));
for (const file of ['display.woff2','semibold.woff2','notes.woff2','fonts-OFL.txt']) copy('landing/my-recipes/'+file);
for (const file of ['inter.woff2','lobster.woff2','lobster-OFL.txt','inter-OFL.txt']) copy('public/assets/landing-20261109/'+file);
for (const file of ['brand/telegram.svg','brand/max-white.svg','assets/recipe-bot-avatar-v3.webp','assets/dinner/it-lasagna-mince.jpg']) copy('public/'+file);
for (const file of ['demo.mp4','saved.png']) copy(join(external,file),file);
for (const file of ['page.css','page.js','index.html']) copyFileSync(join(source,file),join(dir,file));
const book = ['baked-syrniki','pasta-tomato','jp-salmon-teriyaki','apple-charlotte-kefir','chicken-rice','cinnamon-rolls'];
const dinner = ['pasta-tomato','chicken-rice','jp-salmon-teriyaki','buckwheat-mushroom','beef-peppers','pork-cabbage','egg-salad'];
const dishes = Object.fromEntries([...new Set([...book,...dinner])].map(id=>{
  const r=SEED_RECIPES.find(x=>x.id==='seed:'+id);
  copy('public/assets/dinner/'+id+'.jpg');
  return [id,{id,title:r.title,minutes:r.prepMinutes+r.cookMinutes,portions:r.servings,
    ingredients:r.ingredients.map(i=>[i.name,i.quantity,i.unit]),
    steps:r.steps.map(s=>s.text.replace(/; ([а-я])/g,(_,letter)=>'. '+letter.toUpperCase()))}];
}));
const symbols = {
 arrow:'<path d="M4 12h16m-7-7 7 7-7 7"/>',
 play:'<path d="M6 4q0-2 2-1l13 8q2 1 0 2L8 21Q6 22 6 20z" stroke="none" fill="currentColor"/>',
 close:'<path d="M5 5l14 14m0-14L5 19"/>',
 heart:'<path d="M12 21C9 18 2 14 2 8a5.1 5.1 0 0 1 10-1 5.1 5.1 0 0 1 10 1c0 6-7 10-10 13Z"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
 people:'<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a7 5 0 0 1 14 0v1M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 4 5v1"/>',
 save:'<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/>',
 list:'<path d="m3 6 2 2 3-4m3 2h10M3 13l2 2 3-4m3 2h10M3 20l2 2 3-4m3 2h10"/>',
 search:'<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
 expand:'<path d="M4 12h16M12 4v16"/>',
 minus:'<path d="M4 12h16"/>',
 check:'<path d="m4 12 5 5L20 6"/>',
 film:'<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M3 9h18M7 3l4 6m3-6 4 6m-8 3v6l5-3z"/>',
 book:'<path d="M3 5q5-2 9 1 4-3 9-1v15q-5-2-9 1-4-3-9-1zM12 6v15"/>',
 cal:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4m-9 8 3 3 6-5"/>',
 basket:'<path d="m2 10 3 10h14l3-10zM6 10l4-7m8 7-4-7m-5 11v2m6-2v2"/>',
 link:'<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 1 0-7-7l-2 2m3 4a5 5 0 0 0-7 0l-3 3a5 5 0 1 0 7 7l2-2"/>'
};
const icon = name => '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24">'+symbols[name]+'</svg>';
const pic = (id,alt='') => '<img src="assets/'+id+'.jpg" alt="'+alt+'">';
const line = '<svg class="underline" aria-hidden="true" viewBox="0 0 320 18" preserveAspectRatio="none"><path d="M4 13Q117 -1 315 10Q187 5 53 16"/></svg>';
const rays = '<svg class="rays" aria-hidden="true" viewBox="0 0 60 52"><path d="M6 30 Q12 15 13 4 M20 36 42 13 M28 48q15-5 27-6"/></svg>';
const arrow = '<svg class="curl" aria-hidden="true" viewBox="0 0 120 76"><path d="M4 12c37 61 87 28 64 10C48 6 42 68 111 58M96 48l18 10-17 13"/></svg>';
const heart = '<svg class="doodle" aria-hidden="true" viewBox="0 0 68 68"><path d="M36 58C0 37 2 12 15 12c9-1 15 9 18 17C35 14 43 2 54 7c17 10-1 37-18 51-6 6-6 4-8 4"/></svg>';

const days=['Понедельник','Вторник','Среда','Четверг','Пятница','Суббота','Воскресенье'];
const lasagna=[['Говяжий фарш',500],['Листы лазаньи',200],['Лук',150],['Сыр',150],['Томатный соус',100],['Сливки',100],['Чеснок',10],['Зелень',20]];
const videoArt = `
 <div class="art video-art">
  <button class="reel" type="button" data-play aria-label="Смотреть видео о сохранении рецепта, 17 секунд">
    ${pic('it-lasagna-mince')}<span class="reel-time">${icon('film')} 0:17</span><span class="play">${icon('play')}</span>
    <span class="reel-title">Ленивая<br>лазанья</span><span class="timeline"></span>
  </button>
  <div class="recipe-paper paper">
   <div class="paper-icon">${icon('save')}</div><b>Ленивая<br>лазанья</b>
   <div class="info">${icon('people')}4 порции <i></i> 5 шагов</div>
   <div class="recipe-fragment"><strong>Ингредиенты</strong>${lasagna.slice(0,4).map(([name,n])=>'<div>'+name+'<span>≈ '+n+' г</span></div>').join('')}</div>
   <p class="step-fragment"><strong>Шаг 4</strong>Посыпь тёртым сыром и накрой крышкой.</p>
  </div>
  <div class="annotation">Рецепт под рукой${arrow}</div>${rays}
 </div>`;
const collectionArt=`
 <div class="art book-art">
  <div class="photo photo-a">${pic('baked-syrniki')}<span>Завтрак</span></div>
  <div class="photo photo-b">${pic('apple-charlotte-kefir')}<span>К чаю</span></div>
  <div class="phone"><img src="assets/saved.png" alt="Раздел «Рецепты» с поиском и сохранёнными блюдами в приложении"></div>
  ${heart}${rays}
 </div>`;
const menuArt=`
 <div class="art menu-art">
   <div class="week-paper paper">
    <b>Моё меню</b>
    <div class="week-dots">${['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d=>'<span>'+d+'</span>').join('')}</div>
    ${['Паста с томатами','Курица с рисом','Лосось терияки','Гречка с грибами'].map((t,i)=>'<div class="dish-line">'+pic(dinner[i])+'<div><small>'+days[i]+'</small>'+t+'</div></div>').join('')}
   </div>
   <div class="grocery paper"><i class="tape"></i><b>Купить</b>
    ${[['Томаты','300 г'],['Паста','180 г'],['Сыр','40 г'],['Рис','150 г'],['Лосось','350 г']].map(([n,q],i)=>'<div><i>'+(i<2?icon('check'):'')+'</i><span>'+n+'</span>'+q+'</div>').join('')}
   </div>
   <div class="annotation">На двоих${arrow}</div>${rays}
 </div>`;
const offers={
 video:{
  title:'Сохрани рецепт',accent:'из видео',text:'Отправь боту ссылку на ролик. Он соберёт ингредиенты и шаги приготовления в одну карточку.',
  cta:'Сохранить рецепт из видео',foot:'7 дней без карты',art:videoArt,anchor:'Пример рецепта',
  how:'Как сохранить рецепт из ролика',
  steps:[['link','Скопируй ссылку','Нажми «Поделиться» под видео и отправь ссылку боту в MAX или Telegram.'],['list','Проверь карточку','Бот выпишет продукты и шаги. Если точных пропорций в ролике нет, проверь примерные количества.'],['save','Сохрани рецепт','Когда соберёшься готовить, открой карточку в своей коллекции. Перематывать видео больше не придётся.']],
  example:`<div class="video-example">
   <div class="watch"><button data-play class="dish-film" aria-label="Посмотреть пример с лазаньей, 17 секунд">${pic('it-lasagna-mince')}<span class="play">${icon('play')}</span><span>Смотреть пример · 0:17</span></button></div>
   <div class="quantities"><span class="hand">Пример из ролика</span><h2>Ленивая лазанья на&nbsp;сковороде</h2>
   <p>Поменяй число порций и посмотри, сколько продуктов понадобится.</p>
   <div class="counter"><button type="button" data-adjust="-1" aria-label="Уменьшить число порций">${icon('minus')}</button><output id="portion">4 порции</output><button type="button" data-adjust="1" aria-label="Увеличить число порций">${icon('expand')}</button></div>
   <ul id="quantity-list">${lasagna.map(([n,v])=>'<li>'+n+'<span data-grams="'+v+'">'+v+' г</span></li>').join('')}</ul>
   <small>Количество продуктов примерное. Соль и перец добавь по вкусу.</small></div></div>`,
  faq:[['Подойдёт любое видео?','Боту нужен доступ к ролику и достаточно информации о приготовлении. Если ссылка не открывается, отправь описание или скриншоты рецепта.'],['Можно исправить ингредиенты?','Да. Открой карточку, нажми «Изменить» и поправь количество продуктов или шаги приготовления.']],
  end:'Есть ролик, по которому давно хочется приготовить?',prompt:'Запусти бота и отправь ему ссылку на видео.'
 },
 collection:{
  title:'Все твои рецепты',accent:'в одном месте',text:'Пришли боту фото, ссылку или текст. Сохрани рецепт в своей книге и найди его по названию.',
  cta:'Добавить свой рецепт',foot:'7 дней без карты',art:collectionArt,anchor:'Моя книга',
  how:'Как собрать свою книгу рецептов',
  steps:[['link','Пришли рецепт','Сфотографируй страницу из тетради, перешли сообщение или скопируй ссылку на ролик.'],['book','Разложи по подборкам','Создай подборки «Завтраки» и «К чаю» или придумай свои. Добавь в них любимые рецепты.'],['search','Найди по названию','Введи пару букв в поиске. Все подходящие рецепты из твоей коллекции будут перед глазами.']],
  example:`<div class="book-example ym-hide-content"><span class="hand">Попробуй поиск</span><h2>Что будем готовить?</h2>
    <p>Найди «сырники» в этой коллекции или открой любое блюдо.</p>
    <label class="search">${icon('search')}<input class="ym-hide-content ym-disable-keys" type="search" autocomplete="off" placeholder="Найти рецепт" aria-label="Поиск по названию рецепта"></label>
    <div class="shelf">${book.map(id=>'<button type="button" class="dish" data-recipe="'+id+'">'+pic(id)+'<strong>'+dishes[id].title+'</strong><span>'+icon('clock')+dishes[id].minutes+' мин</span></button>').join('')}</div>
    <p role="status" id="search-status"></p><button class="reset" type="button" hidden>Показать все рецепты</button></div>`,
  faq:[['Можно добавить рецепт из бумажной тетради?','Да. Сфотографируй страницу при хорошем освещении, пришли боту и проверь, верно ли он распознал текст. Карточку можно отредактировать.'],['Кто увидит мою коллекцию?','Коллекция доступна в твоём аккаунте. Если поделишься ссылкой на отдельный рецепт, по ней откроется только эта карточка. Для распознавания материалы передаются в Yandex Cloud.']],
  end:'С какого рецепта начнёшь свою книгу?',prompt:'Запусти бота и пришли фото, ссылку или текст рецепта.'
 },
 menu:{
  title:'Меню на неделю',accent:'и список покупок',text:'Выбери ужины на неделю. Бот составит общий список продуктов и посчитает, сколько нужно купить.',
  cta:'Составить меню на неделю',foot:'Условия доступа',art:menuArt,anchor:'Пример меню',
  how:'Как спланировать ужины',
  steps:[['cal','Выбери блюда','Добавь в меню рецепты из своей коллекции или каталога. Распредели их по дням недели.'],['people','Укажи порции','Задай, на сколько человек готовишь. Количество ингредиентов изменится вместе с числом порций.'],['basket','Открой покупки','Бот сложит количества одинаковых продуктов. Отметь то, что есть дома, и бери список с собой в магазин.']],
  example:`<div class="menu-example"><span class="hand">Попробуй собрать меню</span><h2>Семь ужинов на двоих</h2><p>Оставь только нужные блюда. Список покупок обновится сразу.</p>
   <div class="planner"><div class="day-picker"><div class="plan-row"><h3>Ужины</h3><button type="button" class="toggle-all">Убрать все</button></div>
    ${dinner.map((id,i)=>'<label class="day"><input type="checkbox" checked value="'+id+'">'+pic(id)+'<span><small>'+days[i]+'</small>'+dishes[id].title+'</span><i>'+icon('check')+'</i></label>').join('')}<a class="to-list" href="#shopping">Перейти к списку ${icon('arrow')}</a></div>
    <div class="shopping" id="shopping"><div class="plan-row"><h3>Купить</h3><span role="status" id="count"></span></div><div id="groceries"></div><small>Воду, соль и специи проверь дома.</small></div></div>
</div>`,
  faq:[['Можно составить меню самому?','Да. Добавляй блюда по дням из своей коллекции или каталога. Если хочешь, чтобы бот сам предложил план на неделю, для этого нужна подписка.'],['Что делать, если часть продуктов уже есть?','Отметь их в списке покупок. В магазине будет видно, что ещё осталось купить.']],
  end:'Что приготовить на следующей неделе?',prompt:'Запусти бота, открой приложение и перейди в раздел «Меню».'
 }
};

const brand = '<a class="brand" href="#top"><img width="42" height="42" src="assets/recipe-bot-avatar-v3.webp" alt="">Твои рецепты</a>';
const messenger = '<img class="max" width="21" height="21" src="assets/max-white.svg" alt=""><img width="21" height="21" src="assets/telegram.svg" alt="">';
const close = '<button class="close" type="button" aria-label="Закрыть" data-close>'+icon('close')+'</button>';
for (const [slug,offer] of Object.entries(offers)){
 const btn=(title,extra='')=>'<button type="button" class="btn '+extra+'" data-messenger-picker>'+title+icon('arrow')+'</button>';
 const faq=[...offer.faq,['Нужно устанавливать приложение?','Достаточно MAX или Telegram. Открой бота «Твои рецепты» и нажми «Начать». Коллекция, меню и список покупок открываются прямо в мессенджере.'],
 ['Сколько это стоит?','Поиск по каталогу бесплатный. В приложении можно включить пробный период на 7 дней без карты. В него входят импорт рецептов, генерация с помощью ИИ и список покупок. Автоматический план на неделю доступен по подписке. Месяц стоит 159 ₽, три месяца — 319 ₽, год — 599 ₽. <a href="https://dishfinder.ru/offer.html">Условия подписки</a>']];
 const content=`<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${offer.title} ${offer.accent} — Твои рецепты</title>
<meta name="description" content="${offer.text}">
<link rel="icon" href="assets/recipe-bot-avatar-v3.webp"><link rel="stylesheet" href="page.css">
<script type="application/json" id="recipes">${JSON.stringify(slug==='video'?{}:Object.fromEntries((slug==='menu'?dinner:book).map(id=>[id,dishes[id]]))).replaceAll('<','\\u003c')}</script>
<script defer src="page.js"></script>
</head><body data-offer="${slug}" id="landing">
<div class="opening"><header id="top" class="wrap top">${brand}
<nav aria-label="Навигация"><a href="#how">Как это работает</a><a href="#example">${offer.anchor}</a><a href="#questions">Вопросы</a></nav>
${btn('Открыть бота','compact')}</header></div>
<main><div class="opening"><section class="wrap hero" aria-labelledby="heading">
 <div class="intro"><h1 id="heading">${offer.title}<br><em>${offer.accent}${line}</em></h1>
 <p>${offer.text}</p></div>
 ${offer.art}
 <div class="actions">${btn(offer.cta)}<div class="platform-hint"><span class="marks">${messenger}</span>В MAX или Telegram<span class="dot">·</span><a href="#price">${offer.foot}</a></div></div>
</section></div>
<section class="wrap how" id="how">
 <h2>${offer.how}</h2><ol>${offer.steps.map(([i,a,b],idx)=>'<li><div class="how-icon">'+icon(i)+'<span>'+(idx+1)+'</span></div><h3>'+a+'</h3><p>'+b+'</p></li>').join('')}</ol>
</section>
<section class="example" id="example"><div class="wrap">${offer.example}
 <div class="example-action">${btn(offer.cta)}</div></div>
</section>
<section class="wrap faq" id="questions"><div><h2>Частые вопросы</h2><p>Остались вопросы? <a href="https://t.me/Recipeboibot?start=feedback">Напиши нам</a></p></div>
 <div>${faq.map(([q,a],i)=>'<details'+(i===faq.length-1?' id="price"':'')+'><summary>'+q+icon('expand')+'</summary><p>'+a+'</p></details>').join('')}</div>
</section>
<section class="wrap closing"><h2>${offer.end}</h2>${btn(offer.cta)}</section>
</main><footer class="wrap">${brand}<a href="https://dishfinder.ru/offer.html">Публичная оферта</a><a href="https://dishfinder.ru/privacy.html">Ваши данные</a></footer>
<dialog id="lp-messenger-picker" aria-labelledby="pick-title">${close}<div class="dialog-pad"><img class="bot-logo" width="60" height="60" src="assets/recipe-bot-avatar-v3.webp" alt="">
 <h2 id="pick-title">Где открыть бота?</h2><p>${offer.prompt}</p>
 <div class="platforms"><a data-landing-platform="max" href="https://max.ru/id500912857935_bot?start=collection"><img width="25" height="25" src="assets/max-white.svg" alt="">В MAX</a><a data-landing-platform="telegram" href="https://t.me/Recipeboibot?start=collection"><img width="25" height="25" src="assets/telegram.svg" alt="">В Telegram</a></div>
 ${slug==='menu'?'<small>Меню можно собрать вручную. Автоматический план на неделю входит в подписку.</small>':'<small>Импорт можно попробовать 7 дней без карты.</small>'}</div>
</dialog>
${slug==='video'?'<dialog id="film" aria-label="Как сохранить рецепт лазаньи">'+close+'<video playsinline controls preload="none" poster="assets/it-lasagna-mince.jpg" src="assets/demo.mp4"></video></dialog>':''}
${slug==='collection'?'<dialog id="reader" aria-labelledby="recipe-title">'+close+'<div class="recipe-inside"></div></dialog>':''}
</body></html>`;
 writeFileSync(join(dir,slug+'.html'),content);
 if(slug==='menu'){
   // Keep the exact same shopping calculator, data and bot handoff as the planner.
   const example=offer.example.replace(/<span class="hand">[\s\S]*?<div class="planner">/,
    '<h1>Меню на неделю <em>на двоих</em></h1><p>Семь ужинов со списком продуктов. Сними галочку с блюда, и список обновится.</p>'+
    '<a class="week-jump" href="#shopping">К списку покупок '+icon('arrow')+'</a><div class="planner">');
   const start=content.indexOf('<main>');
   const how=content.slice(content.indexOf('<section class="wrap how"'),content.indexOf('<section class="example"'));
   const rest=content.slice(content.indexOf('<section class="wrap faq"'));
   const head=content.slice(0,start).replace('data-offer="menu"','data-offer="week"')
     .replace(/<title>.*?<\/title>/,'<title>Меню на неделю со списком продуктов — семь ужинов на двоих</title>')
     .replace(/<meta name="description"[^>]+>/,'<meta name="description" content="Выбери ужины на неделю и сразу получи общий список продуктов на двоих. Своё меню можно составить в MAX и Telegram.">')
     .replace('href="#example">Пример меню','href="#shopping">Список покупок');
   writeFileSync(join(dir,'week.html'),head+'<main><section class="example" id="example"><div class="wrap">'+example+
     '<div class="example-action">'+btn('Составить своё меню')+'</div><p>Это пример на сайте. В MAX или Telegram ты соберёшь своё меню с нуля. <a href="#price">Условия доступа</a></p></div></section>'+how+rest);
 }
}
