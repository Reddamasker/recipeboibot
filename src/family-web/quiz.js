// The questionnaire lives only in this dialog. No contacts or answers are stored
// in the browser or sent to analytics. Checkout is owned by the hosting page.
(() => {
  'use strict';
  const sections=['Магазины','Семья','Расписание','Бюджет','Вкусы','Запасы'];
  const days=['Понедельник','Вторник','Среда','Четверг','Пятница','Суббота','Воскресенье'];
  const groups=[['Овощи и фрукты','atzwpuk'],['Мясо и рыба','cf'],['Молочные продукты и яйца','mesy'],
    ['Хлеб и крупы','obrlqg'],['Масло и приправы','vh']];
  const colors=['#d62528','#158a46','#db2340','#ec671b','#da8209','#bf2026','#eab000','#db213d','#124587','#178744','#467337','#315eee','#f24673'];
  const money=n=>(n/100).toLocaleString('ru-RU',{minimumFractionDigits:n%100?2:0,maximumFractionDigits:2})+' ₽';
  const esc=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const label=(n,one,few,many)=>n+' '+(n%100>=11&&n%100<=14?many:n%10===1?one:n%10>=2&&n%10<=4?few:many);
  const portions=n=>label(n,'порция','порции','порций');
  const meals=n=>label(n,'приём пищи','приёма пищи','приёмов пищи');
  const pressed=yes=>`aria-pressed="${Boolean(yes)}"`;
  const disabled=yes=>yes?'disabled':'';
  const shapes={
    back:'M14 5l-7 7 7 7',close:'M5 5l14 14M19 5L5 19',next:'M10 5l7 7-7 7',
    tick:'M5 12l5 5L20 7',down:'M5 9l7 7 7-7',edit:'M15 5l4 4M4 20l5-1L21 7l-4-4L5 15z',
    oven:'M4 3h16v18H4zM4 9h16M8 6h.1M12 6h.1M16 6h.1M8 13h8v4H8z',
    pan:'M3 11h13v2a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6zM16 12l6-3M7 7V4M11 7V4',
    basket:'M3 9h18l-2 11H5zM7 9l4-6M17 9l-4-6M9 13v3M15 13v3',
    people:'M3 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2M12 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0M16 5a3 3 0 0 1 0 6M17 14q4 1 4 6',
    calendar:'M4 5h16v16H4zM8 3v4M16 3v4M4 10h16M8 15l3 3 5-5',
    payment:'M3 5h18v14H3zM3 10h18M7 15h4',
    clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2'
  };
  const icon=name=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${shapes[name]}"/></svg>`;
  const tile=(key,content,active,css='')=>`<button type="button" class="fq-tile ${css}" data-fq="${key}" ${pressed(active)}>${content}<span class="fq-tick">${icon('tick')}</span></button>`;
  const title=(text,hint='')=>`<h2 id="fq-title" tabindex="-1">${text}</h2>${hint?`<p class="fq-sub">${hint}</p>`:''}`;
  const notice=(name,text)=>`<div class="fq-note">${icon(name)}<div>${text}</div></div>`;
  const mark=i=>`<span class="fq-mark" aria-hidden="true" style="color:${colors[i]}">${setupShopMark(i)}</span>`;
  const chip=(action,value,active)=>`<button type="button" data-fq="${action}" class="fq-chip" ${pressed(active)}>${value}</button>`;
  const photo=id=>pictures[id]?`<img src="${pictures[id]}" alt="">`:'';
  const track=event=>{try{window.familyTrack?.(event);}catch{/* Analytics never gates a step. */}};

  window.startFamilyQuiz = function startFamilyQuiz({prices=snapshot,onPay,initialShop,initialCount}={}) {
    const current=document.getElementById('family-quiz');
    if(current?.open) return;
    const timestamp=Date.parse(prices?.asOf);
    const E=FamilyMenuEngine.withPrices(prices??null,Number.isFinite(timestamp)?timestamp:Date.now());
    const {items,dishes,minutes}=FamilyMenuData;
    const {availability,date,region}=E.info;
    const general=i=>Object.values(prices?.stores?.[i]?.items||{}).some(p=>p?.general===true);
    const basis=i=>general(i)?'Общие цены без привязки к городу':esc(region||'Регион не указан');
    const address=i=>[basis(i),date].filter(Boolean).join(' · ');
    const state=E.fresh();
    state.store=Number.isInteger(initialShop)&&E.stores[initialShop]?initialShop:6;
    state.shops=[state.store];
    const count=Number.isInteger(initialCount)&&initialCount>=1&&initialCount<=6?initialCount:3;
    let adults=Math.min(2,count),kids=count-adults,step=0,skipLunch=false,generated=null,paying=false,paid=false,calculated=false;
    const schedule=E.days.map(()=>true);
    const servings=[count,count,count];
    const family=()=>adults+kids;
    const updateCounts=()=>{state.counts=schedule.map((on,i)=>servings.map((n,j)=>on && !(skipLunch&&i<5&&j===1)?n:0));};
    const activeDays=()=>state.counts.filter(row=>row.some(Boolean)).length;
    const countMeals=()=>state.counts.flat().filter(Boolean).length;
    const dialog=document.createElement('dialog');
    dialog.id='family-quiz';
    dialog.setAttribute('aria-labelledby','fq-title');
    dialog.innerHTML=`<div class="fq-shell"><div class="fq-top"></div><div class="fq-body"></div><div class="fq-bottom"></div></div>`;
    document.body.append(dialog);
    const top=dialog.querySelector('.fq-top'), body=dialog.querySelector('.fq-body'), bottom=dialog.querySelector('.fq-bottom');

    function shops(){
      const preview=state.shops.length?E.basket(state,state.store):null;
      const sample=preview&&!preview.missing?money(preview.cost)+' за неделю':'Меню и список покупок';
      return `<div class="fq-sample"><div>${[0,5,11,9,10,7].map(photo).join('')}</div>
          <div><small>${label(family(),'человек','человека','человек')} · пример недели</small><strong>${sample}</strong>
          <span>${preview&&!preview.missing?E.stores[state.store]+' · ':''}${meals(countMeals())}</span></div></div>`+
        title('Где покупаете продукты?','Выберите одну или несколько сетей. Покажем стоимость там, где есть цены на всю корзину.')+
        `<div class="fq-between"><strong aria-live="polite">Выбрано ${state.shops.length} из ${E.stores.length}</strong><button type="button" class="fq-link" data-fq="all">${state.shops.length===E.stores.length?'Снять выбор':'Выбрать все'}</button></div>
        <div class="fq-stores">${E.stores.map((name,i)=>{
          const a=availability[i], text=!a.found?(a.stale?'Устарели':'Нет цен'):general(i)?'Общие цены':!a.missing?'Все цены':a.found+' из '+a.required+' цен';
          return tile('shop:'+i,mark(i)+`<b>${name}</b><small>${text}</small>`,state.shops.includes(i));
        }).join('')}</div>
        <p class="fq-fine">${[esc(region),date].filter(Boolean).join(' · ')}${date||region?'. ':''}Цены и наличие зависят от адреса. Общие цены указаны без привязки к городу.</p>`;
    }
    const counter=(field,name,n,min,max)=>`<div class="fq-counter"><button type="button" data-fq="minus:${field}" aria-label="Уменьшить — ${name}" ${disabled(n<=min)}>−</button>
      <output aria-live="polite">${n}</output><button type="button" data-fq="plus:${field}" aria-label="Увеличить — ${name}" ${disabled(n>=max)}>+</button></div>`;
    function people(){
      return title('Для кого готовим?','Сколько человек обычно собирается за столом?')+
        `<div class="fq-family"><div class="fq-kicker">Взрослые</div>${counter('adults','взрослые',adults,1,6-kids)}
          <p>До шести человек вместе с детьми</p></div>
          <div class="fq-card">
          <button type="button" data-fq="kids" class="fq-switch" role="switch" aria-checked="${!!kids}" ${disabled(adults===6)}>Есть дети?<i></i></button>
          ${kids?`<div class="fq-row"><strong>Сколько детей</strong>${counter('kids','дети',kids,1,6-adults)}</div>`:''}
          </div>`+
        notice('people',`<strong>На всю семью — ${portions(family())}</strong><p>На следующем шаге можно указать разное число порций для завтрака, обеда и ужина.</p>`);
    }
    function timetable(){
      return title('Когда едите дома?','Оставьте дни и приёмы пищи, для которых нужно меню.')+
        `<h3>Дни недели</h3><div class="fq-days">${E.days.map((d,i)=>chip('day:'+i,d,schedule[i])).join('')}</div>
        <h3>Порции на каждый день</h3><div class="fq-card">${E.menus.map((name,j)=>`<div class="fq-row">
          <button type="button" data-fq="meal:${j}" class="fq-meal" ${pressed(servings[j])}><span>${icon('tick')}</span>${name}</button>
          ${servings[j]?counter(j,name,servings[j],1,6):'<small>Пропускаем</small>'}</div>`).join('')}
          <button type="button" data-fq="lunch" class="fq-switch" role="switch" aria-checked="${skipLunch}" ${disabled(!servings[1])}>Без обедов по будням<i></i></button></div>`+
        notice('calendar',`<strong>${meals(countMeals())} на неделе</strong><p>Для общего приёма пищи укажите ${portions(family())}, для индивидуального — одну.</p>`);
    }
    function budget(){
      return title('Бюджет на неделю','Какую сумму планируете потратить на продукты?')+
        `<div class="fq-money"><label><input id="fq-limit" type="number" aria-label="Бюджет в рублях" min="1" max="999999" step="1" inputmode="numeric" value="${state.limit}"><span>₽</span>${icon('edit')}</label>
          <p id="fq-average" aria-live="polite"></p></div>
        <input id="fq-range" type="range" min="500" max="30000" step="100" aria-label="Выбрать бюджет в рублях">
        <div class="fq-between fq-muted"><span>500 ₽</span><span>30 000 ₽+</span></div>
        <div class="fq-presets">${[4000,5900,8000].map(n=>chip('limit:'+n,money(n*100),n===state.limit)).join('')}</div>`+
        notice('basket',`<strong>${meals(countMeals())} · ${label(activeDays(),'день','дня','дней')}</strong><p>${state.shops.some(i=>availability[i].found)
          ?'Учтём целые упаковки и запасы дома. Если не получится уложиться в бюджет, покажем разницу.'
          :'Сейчас у выбранных магазинов нет актуальных цен. Меню составим без проверки бюджета.'}</p>`);
    }
    function budgetUpdate(){
      const range=body.querySelector('#fq-range');
      const limit=body.querySelector('#fq-limit');
      limit.style.width=(Math.max(3,Math.min(6,limit.value.length))+0.4)+'ch';
      range.value=String(state.limit||500);
      range.style.setProperty('--amount',((Number(range.value)-500)/295)+'%');
      body.querySelector('#fq-average').textContent=validBudget()
        ?'Около '+money(Math.round(state.limit/activeDays())*100)+' на семью в день'
        :'Введите целую сумму от 1 до 999 999 ₽';
      for(const b of body.querySelectorAll('.fq-presets button')) b.setAttribute('aria-pressed',String(b.dataset.fq==='limit:'+state.limit));
    }
    function validBudget(){return Number.isSafeInteger(state.limit)&&state.limit>0&&state.limit<=999999;}
    function tastes(){
      const modes=[['any','На ваш вкус',8],['quick','Побыстрее',1],['simple','Меньше продуктов',10],['variety','Поразнообразнее',11]];
      const popular=['m','e','f','c','s','b'];
      const exclude=k=>chip('avoid:'+k,esc(items[k].name),state.excluded.includes(k));
      return title('Какое меню хочется?','Выберите, что важнее для вашей семьи.')+
        `<div class="fq-pairs fq-flavours">${modes.map(([key,name,id])=>tile('style:'+key,photo(id)+'<b>'+name+'</b>',state.style===key)).join('')}</div>
        <h3>На чём готовите?</h3>
        <div class="fq-pairs fq-stove">${tile('oven:yes',icon('oven')+'<b>Плита и духовка</b>',!state.noOven)}
          ${tile('oven:no',icon('pan')+'<b>Только плита</b>',state.noOven)}</div>
        <h3>Что исключить?</h3><div class="fq-chips">${popular.map(exclude).join('')}</div>
        <details data-section="more" ${state.excluded.some(k=>!popular.includes(k))?'open':''}><summary>Другие продукты ${icon('down')}</summary>
          <div class="fq-chips">${Object.keys(items).filter(k=>!popular.includes(k)).map(exclude).join('')}</div></details>
        <p class="fq-fine">Исключим блюда с выбранными продуктами. При аллергии проверьте состав на упаковке.</p>`;
    }
    function pantry(){
      const row=k=>`<label class="fq-stock">${esc(items[k].name)}
        <input type="number" step="1" min="0" max="99999" inputmode="numeric" placeholder="0" data-stock="${k}" value="${state.home[k]||''}">
        <span>${items[k].unit}</span></label>`;
      return title('Что уже есть дома?','Укажите количество, которое можно использовать на неделе. Остальное добавим в список покупок.')+
        `<div class="fq-pantry">${groups.map(([name,keys],index)=>{
          const allowed=[...keys].filter(k=>!state.excluded.includes(k));
          return allowed.length?`<details data-section="group${index}" ${index===0||allowed.some(k=>state.home[k])?'open':''}>
            <summary>${name}${icon('down')}</summary>${allowed.map(row).join('')}</details>`:'';
        }).join('')}</div><p class="fq-fine">Если не хотите учитывать запасы, оставьте поля пустыми.</p>`;
    }
    const short=b=>!b.missing?money(b.cost):b.status==='stale'?'Цены устарели':!b.found?'Нет цен':b.found+' из '+b.required+' цен';
    function result(){
      const b=E.basket(generated), i=generated.store;
      const diff=b.missing?null:generated.limit*100-b.cost;
      const day=generated.counts.findIndex(row=>row.some(Boolean));
      const dishesShown=generated.plan[day].map((id,j)=>{
        const n=generated.counts[day][j];
        if(!n)return '';
        return `<div class="fq-dish">${photo(id)}<div><small>${E.menus[j]}</small><b>${esc(dishes[id][0])}</b>
          <span>${icon('clock')}${minutes[id]} мин · ${portions(n)}</span></div></div>`;
      }).join('');
      return `<div data-family-result>${title('Ваше меню готово',label(family(),'человек','человека','человек')+' · '+meals(countMeals())+' · '+label(b.required,'продукт','продукта','продуктов')+' к покупке')}
        <div class="fq-total">
          ${generated.shops.length>1?`<label class="fq-store-select">${mark(i)}<select id="fq-choice" aria-label="Сравнить магазины">
            ${generated.shops.map(j=>`<option value="${j}" ${i===j?'selected':''}>${E.stores[j]} · ${short(E.basket(generated,j))}</option>`).join('')}</select>${icon('down')}</label>`
          :`<div class="fq-network">${mark(i)}${E.stores[i]}</div>`}
          <strong>${short(b)}</strong>
          <p class="${diff<0?'fq-excess':''}">${b.missing?'Цен на всю корзину пока нет. Для расчёта выберите другой магазин.':
            !b.required?'Продуктов дома хватает на все блюда.':diff<0?'Выше бюджета на '+money(-diff):'В пределах бюджета · останется '+money(diff)}</p>
          ${diff<0?'<button type="button" class="fq-link" data-fq="change-budget">Изменить бюджет</button>':''}
          ${!b.missing&&b.required?`<div class="fq-split"><span>Сейчас <b>${money(b.a)}</b></span><span>К пятнице <b>${money(b.b)}</b></span></div>`:''}
          <small>${address(i)}. Цены зависят от адреса.</small>
        </div></div>
        <h3>${days[day]} · пример из меню</h3>
        <div class="fq-card">${dishesShown}</div>
        <p class="fq-fine">${b.missing?'При смене магазина сохраним настройки семьи, расписание и запасы.':'После тестовой оплаты в Telegram откроются все выбранные дни, рецепты и список покупок.'}</p>`;
    }
    function offer(){
      return title('Семейный доступ','Одно меню для всей семьи в Telegram.')+
        `<div class="fq-plan"><div class="fq-covers">${[0,5,11].map(photo).join('')}</div><strong>349 ₽ <small>за 30 дней</small></strong>
          <p>Разовый платёж без автопродления</p></div>
        <ul class="fq-benefits">${['Меню по вашим настройкам','Рецепты с порциями и заменой блюд','Список покупок с учётом запасов','Сравнение цен там, где известна стоимость всей корзины'].map(t=>`<li>${icon('tick')}${t}</li>`).join('')}</ul>
        ${notice('payment','<strong>Тестовая оплата</strong><p>Деньги не спишутся. После подтверждения вы сможете открыть меню в тестовом боте Telegram.</p>')}
        <p class="fq-fine">В тариф не входят продукты и доставка.</p>
        <label class="fq-consent"><input type="checkbox" id="fq-consent"><span>Принимаю <a href="/family-menu/terms" target="_blank" rel="noopener noreferrer">условия доступа</a> к семейному меню на 30 дней за 349 ₽. Тестовая оплата без списания и автопродления.</span></label>`;
    }

    const views=[shops,people,timetable,budget,tastes,pantry,result,offer];
    function render(reset=true){
      const offset=reset?0:body.scrollTop;
      const open=reset?null:new Set([...body.querySelectorAll('details[open]')].map(el=>el.dataset.section));
      const focus=!reset&&document.activeElement?.dataset?.fq;
      dialog.dataset.step=step<6?sections[step]:step===6?'result':'offer';
      top.innerHTML=`<div class="fq-heading">${step?`<button type="button" class="fq-round" data-fq="back" aria-label="Назад">${icon('back')}</button>`:'<span></span>'}
        <b>Семейное меню</b><button type="button" class="fq-round" data-fq="close" aria-label="Закрыть анкету">${icon('close')}</button></div>
        ${step<6?`<div class="fq-progress" aria-hidden="true">${sections.map((_,i)=>`<i class="${i<=step?'active':''}"></i>`).join('')}</div>
        <div class="fq-stage"><b>${sections[step]}</b><span>Шаг ${step+1} из 6</span></div>`:''}`;
      body.innerHTML=views[step]();
      const action=step===5?'Рассчитать меню':step===6?(E.basket(generated).missing?'Выбрать другой магазин':'Условия доступа'):step===7?'Тестовая оплата · 349 ₽':'Далее';
      bottom.innerHTML=`<p hidden role="alert"></p><button class="fq-main" type="button" data-fq="${step===7?'pay':'next'}" ${disabled(step===7)}>${action}${icon('next')}</button>`;
      if(step===3) budgetUpdate();
      if(open) for(const el of body.querySelectorAll('details')) el.open=open.has(el.dataset.section);
      if(reset) body.querySelector('h2').focus({preventScroll:true});
      else if(focus) [...dialog.querySelectorAll('[data-fq]')].find(el=>el.dataset.fq===focus)?.focus({preventScroll:true});
      body.scrollTop=offset;
      if(step===6&&!calculated){
        calculated=true;
        track('calculated');
      }
    }
    function error(message=''){
      const alert=bottom.querySelector('[role=alert]');
      alert.textContent=message;
      alert.hidden=!message;
    }
    function go(n){
      step=n;
      render();
    }
    function next(){
      if(step===0&&!state.shops.length) return error('Выберите хотя бы один магазин.');
      if(step===2&&!countMeals()) return error('Оставьте хотя бы один день и один приём пищи.');
      if(step===3&&!validBudget()) return error('Введите целую сумму от 1 до 999 999 ₽.');
      if(step===5){
        const invalid=[...body.querySelectorAll('input')].find(input=>!input.validity.valid);
        if(invalid){
          invalid.closest('details').open=true;
          invalid.focus();
          return error('Укажите целое количество от 0 до 99 999.');
        }
        try{
          generated=E.generate(state);
          state.store=generated.store;
        }catch(reason){
          track('error');
          return error(reason.message||'Не удалось составить меню. Проверьте исключения и расписание.');
        }
      }
      if(step===6&&E.basket(generated).missing) return go(0);
      if(step<7) go(step+1);
    }
    async function pay(){
      const consent=body.querySelector('#fq-consent');
      if(paying||paid||step!==7||!consent?.checked||!generated||E.basket(generated).missing)return;
      error();
      paying=true;
      const button=bottom.querySelector('[data-fq=pay]');
      dialog.setAttribute('aria-busy','true');
      for(const control of dialog.querySelectorAll('button,input'))control.disabled=true;
      button.textContent='Открываем тестовую оплату…';
      try{
        await onPay({state:generated,adults,kids,consent:true});
        paid=true;
        dialog.close();
      }catch(reason){
        paying=false;
        dialog.removeAttribute('aria-busy');
        for(const control of dialog.querySelectorAll('button,input'))control.disabled=false;
        button.textContent='Повторить тестовую оплату · 349 ₽';
        error(reason?.message||'Не удалось открыть тестовую оплату. Попробуйте ещё раз.');
      }
    }
    function number(field,delta){
      if(field==='adults'||field==='kids'){
        if(family()+delta>6||(field==='adults'?adults:kids)+delta<(field==='adults'?1:0))return;
        if(field==='adults')adults+=delta;
        else kids+=delta;
        servings.forEach((n,j)=>{if(n)servings[j]=family();});
      }else{
        const j=Number(field);
        servings[j]=Math.min(6,Math.max(1,servings[j]+delta));
      }
    }
    dialog.addEventListener('click',e=>{
      const button=e.target.closest('button[data-fq]');
      if(paying||!button||button.disabled)return;
      const [action,key]=button.dataset.fq.split(':');
      const i=Number(key);
      error();
      switch(action){
        case 'close': return dialog.close();
        case 'back': return go(step-1);
        case 'next': return next();
        case 'pay': return void pay();
        case 'change-budget': return go(3);
        case 'all':
          state.shops=state.shops.length===E.stores.length?[]:E.stores.map((_,j)=>j);
          break;
        case 'shop':
          state.shops=state.shops.includes(i)?state.shops.filter(j=>i!==j):[...state.shops,i].sort((a,b)=>a-b);
          break;
        case 'plus': case 'minus': number(key,action==='plus'?1:-1);break;
        case 'kids': number('kids',kids?-kids:1);break;
        case 'day': schedule[i]=!schedule[i];break;
        case 'meal': servings[i]=servings[i]?0:family();if(i===1)skipLunch=false;break;
        case 'lunch': skipLunch=!skipLunch;break;
        case 'limit': state.limit=i;break;
        case 'style': state.style=key;break;
        case 'oven': state.noOven=key==='no';break;
        case 'avoid':
          state.excluded=state.excluded.includes(key)?state.excluded.filter(k=>k!==key):[...state.excluded,key];
          if(state.excluded.includes(key))delete state.home[key];
          break;
        default:return;
      }
      if(!state.shops.includes(state.store)) state.store=state.shops[0]??6;
      updateCounts();
      render(false);
    });
    dialog.addEventListener('input',e=>{
      if(paying)return;
      const el=e.target;
      error();
      if(el.id==='fq-range'||el.id==='fq-limit'){
        state.limit=el.valueAsNumber;
        if(el.id==='fq-range')body.querySelector('#fq-limit').value=el.value;
        budgetUpdate();
      }else if(el.dataset.stock){
        if(el.valueAsNumber>0&&el.validity.valid)state.home[el.dataset.stock]=el.valueAsNumber;
        else delete state.home[el.dataset.stock];
      }else if(el.id==='fq-consent'){
        bottom.querySelector('[data-fq=pay]').disabled=!el.checked;
      }
    });
    dialog.addEventListener('change',e=>{
      if(e.target.id!=='fq-choice'||step!==6)return;
      const i=Number(e.target.value);
      if(!generated.shops.includes(i))return;
      state.store=i;
      // Recalculate budget swaps for the selected network. A partial store
      // must remain selected even when a different full basket is available.
      try{
        const next=E.generate({...state,shops:[i]});
        generated={...next,shops:state.shops.slice()};
      }catch(reason){
        track('error');
        return error(reason.message||'Не удалось пересчитать меню.');
      }
      render(false);
      body.querySelector('#fq-choice')?.focus({preventScroll:true});
    });
    dialog.addEventListener('cancel',e=>{if(paying)e.preventDefault();});
    dialog.addEventListener('close',()=>{
      if(!paid)track('cancel');
      dialog.remove();
    },{once:true});
    updateCounts();
    dialog.showModal();
    render();
  };
})();
