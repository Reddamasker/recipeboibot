// Only the limited per-step fields below go to first-party diagnostics.
// Stock and exclusions are counted. Never serialize the working form for analytics.
(() => {
  'use strict';
  const sections=['Магазины','Семья','Расписание','Бюджет','Вкусы','Исключения','Запасы'];
  const days=['Понедельник','Вторник','Среда','Четверг','Пятница','Суббота','Воскресенье'];
  const O=globalThis.FamilyOptions, groups=O.groups;
  const money=window.familyBerryMoney??(n=>(n/100).toLocaleString('ru-RU',{minimumFractionDigits:n%100?2:0,maximumFractionDigits:2})+' ₽');
  const esc=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const label=(n,one,few,many)=>n+' '+(n%100>=11&&n%100<=14?many:n%10===1?one:n%10>=2&&n%10<=4?few:many);
  const portions=n=>label(n,'порция','порции','порций');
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
  const mark=i=>`<span class="fq-mark" aria-hidden="true">${setupShopMark(i)}</span>`;
  const chip=(action,value,active)=>`<button type="button" data-fq="${action}" class="fq-chip" ${pressed(active)}>${value}</button>`;
  const photo=id=>pictures[id]?`<img src="${pictures[id]}" alt="">`:'';
  const track=event=>{try{window.familyTrack?.(event);}catch{/* Analytics never gates a step. */}};

  const priceKey=window.familyPaywall?'family-paywall-v1':'family-price-v2';
  const shoppingTest=typeof familyPageMode!=='undefined'&&(familyPageMode==='test'||familyPageMode==='preview')&&!!window.familyPaywall;
  const arms=window.familyPaywall?['shopping','calendar']:['month','week'];
  let assignedPrice,firstReceipt,assignment;
  function readPrice(){
    try{
      const saved=JSON.parse(localStorage.getItem(priceKey));
      if(saved?.expires>Date.now())return saved;
    }catch{}
  }
  function savePrice(value){
    try{localStorage.setItem(priceKey,JSON.stringify(value));}catch{}
  }
  function choosePrice(){
    // Test checkout uses a fixed screen, independent of production assignments and storage.
    if(shoppingTest)return 'shopping';
    if(assignedPrice)return assignedPrice;
    const seen=window.familyAssignedPrice?.()||readPrice()?.variant;
    if(arms.includes(seen))return assignedPrice=seen;
    // Excluded browsers and previews must not consume production slots.
    return window.familyPriceSeen?'pending':arms[0];
  }
  async function allocatePrice(visible){
    if(choosePrice()!=='pending'||!visible())return;
    // Persist only until acknowledged. A lost response or reload reuses the same slot.
    const pending=readPrice()?.pending;
    const receipt=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(pending)?pending:crypto.randomUUID();
    savePrice({pending:receipt,expires:Date.now()+86400000});
    for(let attempt=0;attempt<2;attempt++){
      try{
        const response=await fetch('/api/family-menu/price-assignment',{
          method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
          headers:{'Content-Type':'application/json'},body:JSON.stringify({receipt,offerRub:200,...(window.familyPaywall?{experiment:'paywall-v1'}:{})}),
          signal:AbortSignal.timeout(1500)
        });
        if(response.ok){
          const {variant}=await response.json();
          if(!arms.includes(variant))break;
          assignedPrice=variant;
          firstReceipt=receipt;
          savePrice({variant,expires:Date.now()+30*86400000});
          return;
        }
        if(response.status<500)break;
      }catch{}
      if(!visible())return;
    }
    throw Error('Price assignment unavailable');
  }
  function requestPrice(visible){
    if(!assignment)assignment=(async()=>{
      try{
        const locks=globalThis.navigator?.locks;
        if(locks)await locks.request(priceKey,{signal:AbortSignal.timeout(4000)},()=>allocatePrice(visible));
        else await allocatePrice(visible);
      }catch{
        // Keep checkout available, without counting an unassigned display as A.
        assignedPrice='fallback';
        track(window.familyPaywall?'paywall_assignment_error':'price_assignment_error');
      }
    })().finally(()=>{assignment=null;});
    return assignment;
  }

  window.startFamilyQuiz = function startFamilyQuiz({prices=snapshot,onPay,initialShop,initialCount,initialStock,nearby,live=false}={}) {
    const current=document.getElementById('family-quiz');
    if(current?.open) return;
    const timestamp=typeof familyPageMode!=='undefined'&&familyPageMode==='offline'?Date.now():Date.parse(prices?.asOf);
    const E=FamilyMenuEngine.withPrices(prices??null,Number.isFinite(timestamp)?timestamp:Date.now());
    const {items,dishes,minutes}=FamilyMenuData;
    const {availability,date,region}=E.info;
    const general=i=>Object.values(prices?.stores?.[i]?.items||{}).some(p=>p?.general===true);
    const basis=i=>general(i)?'Общие цены без привязки к городу':esc(region||'Регион не указан');
    const address=i=>[basis(i),date].filter(Boolean).join(' · ');
    const state=E.fresh();
    if(window.familyBerryStock)state.home=window.familyBerryStock(initialStock);
    state.store=Number.isInteger(initialShop)&&E.stores[initialShop]?initialShop:6;
    const comparison=window.FamilyComparison;
    const wall=(live||shoppingTest)&&comparison&&window.familyPaywall;
    const savings=comparison?FamilySavings(prices,Number.isFinite(timestamp)?timestamp:Date.now()):null;
    let report=null,quote=null;
    state.shops=nearby?.includes(state.store)?nearby.slice():[state.store];
    const count=Number.isInteger(initialCount)&&initialCount>=1&&initialCount<=6?initialCount:3;
    let platform='telegram';
    let adults=Math.min(2,count),kids=count-adults,step=0,skipLunch=false,generated=null,paying=false,paid=false,calculated=false;
    const schedule=E.days.map(()=>true);
    const servings=[count,count,count];
    const family=()=>adults+kids;
    const updateCounts=()=>{state.counts=schedule.map((on,i)=>servings.map((n,j)=>on && !(skipLunch&&i<5&&j===1)?n:0));};
    const countMeals=()=>state.counts.flat().filter(Boolean).length;
    const dialog=document.createElement('dialog');
    dialog.id='family-quiz';
    dialog.className='ym-hide-content ym-disable-keys ym-disable-clickmap';
    dialog.setAttribute('aria-labelledby','fq-title');
    dialog.innerHTML=`<div class="fq-shell"><div class="fq-top"></div><div class="fq-body"></div><div class="fq-bottom"></div></div>`;
    document.body.append(dialog);
    const top=dialog.querySelector('.fq-top'), body=dialog.querySelector('.fq-body'), bottom=dialog.querySelector('.fq-bottom');
    const detail=(kind,value)=>{try{window.familyDetail?.(step,kind,value);}catch{}};
    function answer(){
      switch(step){
        case 0:return state.shops.slice();
        case 1:return [adults,kids];
        case 2:return state.counts.flat();
        case 3:return state.limit;
        case 4:return {style:state.style,devices:E.devices(state).slice()};
        case 5:return state.excluded.length;
        case 6:return Object.keys(state.home).length;
        case 7:{
          if(!quote)return {store:generated.store,cost:comparison?null:E.basket(generated).cost};
          const w=report.weeks[0];
          return {store:state.store,cost:w.chosen.cost,base:w.baseline.cost,first:w.chosen.id,
            second:w.chosen.other??null,single:w.single.cost,month:report.amount};
        }
      }
    }
    let measured=false,observed='';
    function showStep(){
      if(!window.familyDetail||!dialog.open||document.visibilityState!=='visible'||!dialog.getClientRects().length)return;
      if(!measured){measured=true;detail('open');}
      if(step===7){
        const el=body.querySelector('[data-family-result]'),rect=el?.getBoundingClientRect();
        if(rect&&rect.bottom>0&&rect.top<innerHeight&&el.getClientRects().length&&getComputedStyle(el).visibility==='visible'){
          const value=answer(),tag=JSON.stringify(value);
          if(observed!==tag){observed=tag;detail('result',value);}
        }
      }
    }
    const observe=()=>{try{showStep();}catch{}};
    if(window.familyDetail){
      document.addEventListener('visibilitychange',observe);
      body.addEventListener('scroll',observe,{passive:true});
    }

    function shops(){
      if(comparison)return title('Где покупаете продукты?','Выберите привычную сеть и магазины, куда готовы зайти дополнительно.')+
        comparison.controls(state,'quiz')+
        (live?'<p class="fq-fine">Для улучшения подбора сохраняем шаги и параметры анкеты на 30 дней. <a href="/privacy.html#family-steps" target="_blank" rel="noopener noreferrer">Какие данные</a></p>':'');
      const preview=state.shops.length?E.basket(state,state.store):null;
      const sample=preview&&!preview.missing?money(preview.cost)+' за неделю':'Меню и список покупок';
      return `<div class="fq-sample"><div>${[0,5,11,9,10,7].map(photo).join('')}</div>
          <div><small>${label(family(),'человек','человека','человек')} · пример недели</small><strong>${sample}</strong>
          <span>${preview&&!preview.missing?E.stores[state.store]+' · ':''}${O.schedule(state.counts)}</span></div></div>${warning(preview)}`+
        title('Где покупаете продукты?','Выберите одну или несколько сетей. Покажем стоимость там, где есть цены на всю корзину.')+
        (live?'<p class="fq-fine">Для улучшения подбора сохраняем шаги и параметры анкеты на 30 дней. <a href="/privacy.html#family-steps" target="_blank" rel="noopener noreferrer">Какие данные</a></p>':'')+
        `<div class="fq-between"><strong aria-live="polite">Выбрано ${state.shops.length} из ${E.stores.length}</strong><button type="button" class="fq-link" data-fq="all">${state.shops.length===E.stores.length?'Снять выбор':'Выбрать все'}</button></div>
        <div class="fq-stores">${E.stores.map((name,i)=>{
          const a=availability[i], warning=!a.found?'Нет цен':[general(i)&&'Общие цены',a.stale&&'Есть старые цены'].filter(Boolean).join(' · ');
          return tile('shop:'+i,mark(i)+`<b>${name}</b>${warning?`<small>${warning}</small>`:''}`,state.shops.includes(i));
        }).join('')}</div>
        <p class="fq-fine">${[esc(region),date].filter(Boolean).join(' · ')}${date||region?'. ':''}Цены и наличие зависят от адреса. Общие цены указаны без привязки к городу.</p>`;
    }
    const counter=(field,name,n,min,max)=>`<div class="fq-counter"><button type="button" data-fq="minus:${field}" aria-label="Уменьшить — ${name}" ${disabled(n<=min)}>−</button>
      <output aria-live="polite">${n}</output><button type="button" data-fq="plus:${field}" aria-label="Увеличить — ${name}" ${disabled(n>=max)}>+</button></div>`;
    function people(){
      return title('Для кого готовим?','Сколько человек обычно собирается за столом?')+
        `<div class="fq-household">${[['adults','Взрослые',adults,1,6-kids],['kids','Дети',kids,0,6-adults]].map(([key,name,value,min,max])=>
          `<div class="fq-row"><span>${O.icon(key)}<strong>${name}</strong></span>${counter(key,name.toLowerCase(),value,min,max)}</div>`).join('')}</div>
          <p class="fq-fine">До шести человек вместе с детьми.</p>`+
        notice('people',`<strong>На всю семью — ${portions(family())}</strong><p>На следующем шаге можно указать разное число порций для завтрака, обеда и ужина.</p>`);
    }
    function timetable(){
      return title('Когда едите дома?','Оставьте дни и приёмы пищи, для которых нужно меню.')+
        `<h3>Дни недели</h3><div class="fq-days">${E.days.map((d,i)=>chip('day:'+i,d,schedule[i])).join('')}</div>
        <h3>Порции на каждый день</h3><div class="fq-card">${E.menus.map((name,j)=>`<div class="fq-row">
          <button type="button" data-fq="meal:${j}" class="fq-meal" ${pressed(servings[j])}><span>${icon('tick')}</span>${name}</button>
          ${servings[j]?counter(j,name,servings[j],1,6):'<small>Пропускаем</small>'}</div>`).join('')}
          <button type="button" data-fq="lunch" class="fq-switch" role="switch" aria-checked="${skipLunch}" ${disabled(!servings[1])}>Без обедов по будням<i></i></button></div>`+
        notice('calendar',`<strong>${O.schedule(state.counts)}</strong><p>Для общего приёма пищи укажите ${portions(family())}, для индивидуального — одну.</p>`);
    }
    function budget(){
      return title('Бюджет на неделю','Какую сумму планируете потратить на продукты?')+
        `<div class="fq-money"><label><input id="fq-limit" type="number" aria-label="Бюджет в рублях" min="1" max="999999" step="1" inputmode="numeric" value="${state.limit}"><span>₽</span>${icon('edit')}</label>
          <p id="fq-budget-error" aria-live="polite" hidden></p></div>
        <input id="fq-range" type="range" min="500" max="30000" step="100" aria-label="Выбрать бюджет в рублях">
        <div class="fq-between fq-muted"><span>500 ₽</span><span>30 000 ₽+</span></div>
        <div class="fq-presets">${[4000,5900,8000].map(n=>chip('limit:'+n,money(n*100),n===state.limit)).join('')}</div>`+
        (state.shops.some(i=>availability[i].found)?'':notice('basket','Сейчас у выбранных магазинов нет актуальных цен. Меню составим без проверки бюджета.'));
    }
    function budgetUpdate(){
      const range=body.querySelector('#fq-range');
      const limit=body.querySelector('#fq-limit');
      limit.style.width=(Math.max(3,Math.min(6,limit.value.length))+0.4)+'ch';
      range.value=String(state.limit||500);
      range.style.setProperty('--amount',((Number(range.value)-500)/295)+'%');
      const error=body.querySelector('#fq-budget-error');
      error.hidden=validBudget();
      error.textContent=error.hidden?'':'Введите целую сумму от 1 до 999 999 ₽';
      for(const b of body.querySelectorAll('.fq-presets button')) b.setAttribute('aria-pressed',String(b.dataset.fq==='limit:'+state.limit));
    }
    function validBudget(){return Number.isSafeInteger(state.limit)&&state.limit>0&&state.limit<=999999;}
    function tastes(){
      const modes=[['any','На ваш вкус','Привычное меню'],['quick','Побыстрее','Меньше времени'],['simple','Попроще','Меньше ингредиентов'],['variety','Разнообразнее','Меньше повторов']];
      return title('Какое меню хочется?','Что для вас важнее на этой неделе?')+
        `<div class="fq-pairs fq-flavours">${modes.map(([key,name,hint])=>tile('style:'+key,O.icon(key)+'<b>'+name+'</b><small>'+hint+'</small>',state.style===key)).join('')}</div>
        <h3>На чём готовите?</h3>
        <p class="fq-sub">Выберите всё, чем пользуетесь. Подберём блюда под вашу технику.</p>
        <div class="fq-tools">${Object.entries(E.equipment).map(([key,name])=>tile('device:'+key,O.icon(key)+'<b>'+name+'</b>',E.devices(state).includes(key))).join('')}</div>`;
    }
    function exclusions(){
      const n=state.excluded.length;
      const avoid=k=>tile('avoid:'+k,O.product(k)+'<b>'+esc(O.label(k))+'</b>',state.excluded.includes(k));
      return title('Что исключить?','Отметьте продукты, с которыми не хотите готовить. Можно ничего не выбирать.')+
        `<div class="fq-between"><strong aria-live="polite">Исключено · ${n}</strong>
          <button type="button" class="fq-link" data-fq="clear" ${disabled(!n)}>Сбросить</button></div>
        <p class="fq-fine">При аллергии проверяйте состав продуктов на упаковке.</p>`+
        groups.map(([name,keys])=>`<h3>${name}</h3><div class="fq-stores fq-exclude">${keys.map(avoid).join('')}</div>`).join('');
    }
    function pantry(){
      const row=k=>{
        const {unit,factor,value,max}=E.stockUnit(k,state.home[k]);
        return `<label class="fq-stock">${O.product(k)}<span>${esc(items[k].name)}${factor>1?`<small>1 шт. ≈ ${factor} г</small>`:''}</span>
          <input type="number" step="1" min="0" max="${max}" inputmode="numeric" placeholder="0" data-stock="${k}" data-factor="${factor}" value="${value||''}">
          <span>${unit}</span></label>`;
      };
      return title('Что уже есть дома?','Вычтем запасы из списка покупок. Если дома ничего нет, можно сразу рассчитать меню.')+
        `<div class="fq-pantry">${groups.map(([name,keys],index)=>{
          const allowed=keys.filter(k=>!state.excluded.includes(k));
          return allowed.length?`<details data-section="group${index}" ${index===0||allowed.some(k=>state.home[k])?'open':''}>
            <summary>${name}${icon('down')}</summary>${allowed.map(row).join('')}</details>`:'';
        }).join('')}</div>`;
    }
    const warning=b=>b?.staleDates?.length?'<p class="fq-fine" data-price-warning>'+esc(E.priceWarning(b))+'</p>':'';
    const short=b=>!b.missing?(b.stale?'≈ ':'')+money(b.cost):!b.found?'Нет цен':'Неполная корзина';
    // Each store has its own budget-adjusted menu. Show the exact amount
    // that selecting that store will open, including after switching back.
    const offers=new Map();
    function storePlan(store){
      if(!offers.has(store)){
        const request={...state,store,shops:[store]};
        if(E.unavailableMeals(request).length)return null;
        offers.set(store,{...E.generate(request),shops:state.shops.slice()});
      }
      return offers.get(store);
    }
    // The personalised result uses the exact four-week quote sent to checkout.
    // The editable sample on the public landing has its own comparison controls.
    function personalResult(){
      if(!quote){
        const reason=report.missing?'В основном магазине не хватает цен для первой недели.':
          'Для одной из следующих недель не хватает цен.';
        return '<div data-family-result>'+title('Нужен другой магазин',reason+' Выберите другой основной магазин.')+'</div>';
      }
      const {weeks,amount}=report, w=weeks[0], cart=w.chosen;
      const multi=state.shops.length>1, saving=multi&&amount>0;
      const partial=weeks.some(week=>week.coverage.some(c=>c.cost===null));
      const store=i=>'«'+esc(E.stores[i])+'»';
      const paired=cart.other!==undefined;
      const route=[cart.id,...(paired?[cart.other]:[])].map(i=>esc(E.stores[i])).join(' + ');
      const budget=state.limit*100, over=cart.cost>budget;
      const row=(key,value,cls='')=>`<div class="fq-receipt-row ${cls}"><span>${key}</span><b>${money(value)}</b></div>`;
      const trips=[0,0];
      for(const r of cart.rows)for(const p of r.purchases)trips[p.trip]+=p.cost;
      const schedule=O.schedule(generated.counts);
      const shopPlan=weeks.every(x=>x.chosen.id===state.store&&x.chosen.other===undefined);
      let intro;
      if(saving)intro='По сравнению с покупкой тех же продуктов только в сети '+store(state.store)+'. Без учёта стоимости доступа, дороги и доставки.';
      else if(!cart.cost)intro='На первую неделю хватает ваших запасов.';
      else if(!multi)intro=over?'Стоимость покупок в сети '+store(state.store)+' с учётом запасов дома.':
        'Покупки в сети '+store(state.store)+' укладываются в ваш бюджет на неделю — '+money(budget)+'.';
      else if(partial)intro='По известным ценам для первой недели подходит '+route+'.';
      else if(shopPlan)intro='Можно купить всё в сети '+store(state.store)+'. По расчёту на 4 недели второй магазин не даст дополнительной экономии.';
      else intro='План покупок на первую неделю с учётом запасов дома.';
      const heading=saving?'Возможная экономия за 4 недели':'Продукты на неделю';
      let card='';
      if(saving){
        card='<div class="fq-receipt-row"><div><h3>Продукты на неделю</h3><small>'+route+'</small></div><strong>'+money(cart.cost)+'</strong></div>';
        if(w.delta>0){
          card+=row('Только в сети '+store(state.store),w.baseline.cost,'fq-divider')+row('Экономия за неделю',w.delta,'fq-positive');
          if(paired&&w.single.id!==state.store)card+='<p>Из них '+money(w.single.cost-cart.cost)+' даёт дополнительный заход. Остальное можно сэкономить, сменив сеть на '+store(w.single.id)+'.</p>';
          const example=cart.rows.map((r,i)=>({r,base:w.baseline.rows[i]}))
            .filter(({r,base})=>r.cost<base.cost&&r.purchases.length&&r.purchases.every(p=>p.store===r.purchases[0].store))
            .sort((a,b)=>(b.base.cost-b.r.cost)-(a.base.cost-a.r.cost))[0];
          if(example){
            const {r,base}=example, item=items[r.k];
            const qty=x=>x.purchases.reduce((s,p)=>s+p.qty,0);
            const size=qty(r)===qty(base)?', '+qty(r).toLocaleString('ru-RU')+' '+esc(item.unit):' на неделю';
            card+='<p class="fq-example">'+esc(item.name)+size+' — '+money(r.cost)+' в сети '+store(r.purchases[0].store)+
              ', '+money(base.cost)+' в сети '+store(state.store)+'. <b>Разница '+money(base.cost-r.cost)+'.</b></p>';
          }
        }
      }
      if(!saving||!w.delta){
        card+='<div class="fq-receipt-row"><h3>План закупок</h3><small>'+route+'</small></div>';
        if(trips[0])card+=row('В начале недели',trips[0],'fq-divider');
        if(trips[1])card+=row('К пятнице',trips[1]);
        if(!cart.cost&&saving)card+='<p>На первую неделю хватает ваших запасов.</p>';
        card+='<p class="fq-divider"><b>'+schedule+'</b></p>';
        if(cart.cost)card+='<p>В списке указано, что и сколько купить к каждому походу в магазин.</p>';
      }
      if(over)card+='<p class="fq-over">Выше бюджета на '+money(cart.cost-budget)+'</p>';
      return `<div data-family-result class="fq-summary">
        <section class="fq-highlight"><h2 id="fq-title" tabindex="-1">${heading}</h2>
          <strong>${money(saving?amount:cart.cost)}</strong><p>${intro}</p>${warning(report)}</section>
        <section class="fq-receipt">${card}</section></div>
        <section class="fq-extras" aria-labelledby="fq-extras-heading">
          <h3 id="fq-extras-heading">Что ещё получаете в боте</h3>
          <ul><li>Импорт рецептов из соцсетей по ссылке</li>
            <li>Личную книгу рецептов с поиском</li></ul>
          <p>Всё это входит в семейный доступ на 30 дней.</p>
        </section>
        <div class="fq-between"><button type="button" class="fq-link" data-fq="change-shops">Изменить магазины</button>
        <button type="button" class="fq-link" data-fq="change-budget">Изменить бюджет</button></div>`;
    }
    function screen(variant){
      if(variant==='pending')return title('Готовим расчёт…');
      const {amount,weeks}=report,cart=weeks[0].chosen;
      const saving=state.shops.length>1&&amount>0;
      const base='«'+esc(E.stores[state.store])+'»';
      const stores=[...new Set(weeks.flatMap(w=>[w.chosen.id,w.chosen.other]).filter(Number.isInteger))];
      const names=stores.map(i=>'«'+esc(E.stores[i])+'»').join(' и ');
      const where=stores.length<=2?'в '+(stores.length===1?'сети ':'сетях ')+names:'в выбранных магазинах';
      const route=[cart.id,cart.other].filter(Number.isInteger).map(i=>esc(E.stores[i])).join(' + ');
      const count=['','одного','двоих','троих','четверых','пятерых','шестерых'][family()];
      const calendar=variant==='calendar';
      const heading='Меню на 4&nbsp;недели'+(calendar?'':' для&nbsp;'+count);
      const intro=calendar?'Рецепты на&nbsp;'+count+' и&nbsp;списки покупок по&nbsp;магазинам':
        'Рецепты и готовые списки покупок для&nbsp;каждого магазина.';
      const value=money(saving?amount:cart.cost);
      const label=saving?(calendar?'Возможная экономия за&nbsp;4&nbsp;недели':'Можно сэкономить'):'Продукты на неделю';
      let note;
      if(saving)note=(calendar?'Если покупать ':'За 4 недели ')+where+' вместо одной сети '+base+
        '. Без учёта стоимости доступа, дороги и&nbsp;доставки.';
      else if(!cart.cost)note='На первую неделю хватает ваших запасов.';
      else {
        note=route+'. '+(state.shops.length>1&&weeks.some(w=>w.coverage.some(c=>c.cost===null))?
          'Удалось сравнить не все цены. ':state.shops.length>1?'Второй магазин не даёт экономии. ':'')+
          (cart.cost<=state.limit*100?'Покупки укладываются в бюджет.':'');
      }
      if(cart.cost>state.limit*100)note+=' Покупки на первую неделю дороже бюджета на '+money(cart.cost-state.limit*100)+'.';
      return `<div data-family-result class="fq-wall">
        <div class="fq-art">${calendar?wall.calendar:wall.shopping}${title(heading)}<p>${intro}</p></div>
        <div class="fq-estimate"><strong>${label} <b>${value}</b></strong><p>${note}</p>${warning(report)}</div></div>`;
    }
    function result(){
      if(wall&&quote)return screen(choosePrice());
      if(comparison)return personalResult();
      const b=E.basket(generated), i=generated.store;
      const diff=b.missing?null:generated.limit*100-b.cost;
      const day=generated.counts.findIndex(row=>row.some(Boolean));
      const dishesShown=generated.plan[day].map((id,j)=>{
        const n=generated.counts[day][j];
        if(!n)return '';
        return `<div class="fq-dish">${photo(id)}<div><small>${E.menus[j]}</small><b>${esc(dishes[id][0])}</b>
          <span>${icon('clock')}${minutes[id]} мин · ${portions(n)}</span></div></div>`;
      }).join('');
      return `<div data-family-result>${title('Ваше меню готово',label(family(),'человек','человека','человек')+' · '+O.diversity(generated)+'<br>'+O.schedule(generated.counts))}
        <div class="fq-total">
          ${generated.shops.length>1?`<label class="fq-store-select">${mark(i)}<select id="fq-choice" aria-label="Выбрать магазин">
            ${generated.shops.map(j=>{
              const plan=storePlan(j);
              return `<option value="${j}" ${i===j?'selected':''} ${plan?'':'disabled'}>${E.stores[j]} · ${plan?short(E.basket(plan)):'Нет подходящих блюд'}</option>`;
            }).join('')}</select>${icon('down')}</label>`
          :`<div class="fq-network">${mark(i)}${E.stores[i]}</div>`}
          <strong>${short(b)}</strong>${warning(b)}
          <p class="${diff<0?'fq-excess':''}">${b.missing?'Цен на всю корзину пока нет. Для расчёта выберите другой магазин.':
            !b.required?'Продуктов дома хватает на все блюда.':diff<0?'Выше бюджета на '+money(-diff):
            'В пределах бюджета · останется '+money(diff)}</p>
          ${diff<0?'<button type="button" class="fq-link" data-fq="change-budget">Изменить бюджет</button>':''}
          ${!b.missing&&b.required?`<div class="fq-split"><span>Сейчас <b>${money(b.a)}</b></span><span>К пятнице <b>${money(b.b)}</b></span></div>`:''}
          <small>${address(i)}. Цены зависят от адреса.</small>
        </div></div>
        ${b.missing?'<p class="fq-fine">При смене магазина сохраним настройки семьи, расписание и запасы.</p>':offer()}
        <h3>${days[day]} · пример из меню</h3>
        <div class="fq-card">${dishesShown}</div>`;
    }
    function offer(){
      return `<section class="fq-offer"><h3>${comparison?'Меню на четыре недели':'Открыть всю неделю'}</h3>
        <p>Все рецепты, замена блюд и список покупок с учётом запасов. Продукты и доставка оплачиваются отдельно.</p>
        ${comparison?'':prices.maxAvailable===true?`<div class="fq-destination"><strong>Где открыть меню?</strong><div class="fq-pairs">
          ${['telegram','max'].map(x=>tile('platform:'+x,'<b>'+(x==='max'?'MAX':'Telegram')+'</b>',platform===x)).join('')}
        </div></div>`:live?'<p>После оплаты откроется бот «Твои рецепты» в Telegram.</p>':'<p>После подтверждения меню откроется в тестовом боте Telegram.</p>'}
        ${live?'<p>Доступ закрепится за одним аккаунтом. После оплаты откроется выбранный мессенджер.</p>':''}
        </section>`;
    }
    const messenger=(key,name,logo)=>`<button type="button" class="fq-messenger fq-${key}" data-fq="platform:${key}" ${pressed(platform===key)}>
      <img src="/brand/${logo}.svg" width="24" height="24" alt="">${name}${icon('tick')}</button>`;
    const destination=()=>!comparison?'':prices.maxAvailable===true?
      `<div class="fq-delivery" role="group" aria-labelledby="fq-delivery-title"><span id="fq-delivery-title">${wall?'Где открыть приложение?':'Где получить?'}</span>
        ${messenger('telegram','Telegram','telegram')}${messenger('max','MAX','max-white')}</div>`:
      wall?'<p class="fq-single-channel">Приложение откроется в Telegram</p>':'';
    function priceBlock(){
      const variant=choosePrice(),week=variant==='week';
      const scenario=state.shops.length===1?'single':report.amount>0?'saving':
        report.weeks.some(w=>w.coverage.some(c=>c.cost===null))?'partial':'flat';
      if(wall)return `<p class="fq-tariff" id="fq-duration" data-variant="${variant}" data-scenario="${scenario}">Доступ на 30 дней${shoppingTest?' · Без списания':''}</p>`;
      if(variant==='pending')return `<div class="fq-tariff" data-variant="pending" aria-busy="true">
        <div><strong>Стоимость доступа</strong></div><b>Один платёж за 4 недели меню для всей семьи</b>
        <p>Рецепты, замена блюд и списки покупок по магазинам с учётом запасов дома.</p></div>`;
      return `<div class="fq-tariff" data-variant="${variant}" data-scenario="${scenario}">
        <div>${week?'<strong>50 ₽</strong> за неделю меню':'<strong>200 ₽</strong> за месяц'}</div>
        <b>${week?'200 ₽ одним платежом за 4 недели меню':'Один платёж за 4 недели меню для всей семьи'}</b>
        <p>Рецепты, замена блюд и списки покупок по магазинам с учётом запасов дома.</p></div>`;
    }
    let priceObserver,loadingPrice=false,stopPaymentWatch;
    function visibleTariff(){
      if(!window.familyPriceSeen||window.familyAssignedPrice?.()||!dialog.open||step!==7||!quote||document.visibilityState!=='visible')return;
      const el=bottom.querySelector('.fq-tariff');
      if(!el||!el.getClientRects().length)return;
      const rect=el.getBoundingClientRect(),style=getComputedStyle(el);
      if(style.visibility!=='visible'||style.opacity==='0'||rect.top>=innerHeight||rect.bottom<=0)return;
      if(Math.min(innerHeight,rect.bottom)-Math.max(0,rect.top)<rect.height/2)return;
      if(wall&&el.dataset.variant!=='pending'&&!el.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)))return;
      return el;
    }
    function observePrice(){
      const el=visibleTariff();
      if(!el||loadingPrice||el.dataset.variant==='fallback')return;
      if(el.dataset.variant==='pending'){
        loadingPrice=true;
        requestPrice(visibleTariff).then(()=>{
          loadingPrice=false;
          const current=bottom.querySelector('.fq-tariff');
          if(!dialog.open||step!==7||current?.dataset.variant!=='pending')return;
          if(choosePrice()!=='pending'){
            if(wall)return render();
            current.outerHTML=priceBlock();
            priceObserver?.disconnect();
            priceObserver?.observe(bottom.querySelector('.fq-tariff'));
          }
          requestAnimationFrame(checkPrice);
        });
        return;
      }
      window.familyPriceSeen(el.dataset.variant,el.dataset.scenario,firstReceipt);
    }
    function checkPrice(){try{observePrice();}catch{}}
    if(window.familyPriceSeen){
      document.addEventListener('visibilitychange',checkPrice);
      window.addEventListener('resize',checkPrice);
      dialog.addEventListener('scroll',checkPrice,true);
    }
    const destinationNote=()=>live?'После оплаты откроется '+(platform==='max'?'MAX':'Telegram'):
      'Тестовая оплата без списания · '+(platform==='max'?'MAX':'Telegram');
    const consentBox=()=>`<label class="fq-consent"><input type="checkbox" id="fq-consent" autocomplete="off"><span>Принимаю <a href="/family-menu/terms" target="_blank" rel="noopener noreferrer">условия доступа</a>${live?' и <a href="/offer.html" target="_blank" rel="noopener noreferrer">публичную оферту</a>. 200 ₽ за 30 дней, без автопродления.':' на 30 дней за 200 ₽. Тестовая оплата без списания и автопродления.'}</span></label>`;
    const views=[shops,people,timetable,budget,tastes,exclusions,pantry,result];
    function wallControls(action){
      if(choosePrice()==='pending')return '<p class="fq-tariff" data-variant="pending" role="status">Загружаем варианты оплаты…</p>';
      return destination()+`<label class="fq-consent"><input type="checkbox" id="fq-consent" autocomplete="off" aria-describedby="fq-alert"><span>Принимаю <a href="/family-menu/terms" target="_blank" rel="noopener noreferrer">условия доступа</a> и&nbsp;<a href="/offer.html" target="_blank" rel="noopener noreferrer">оферту</a></span></label>
        <p id="fq-alert" hidden role="alert"></p>${priceBlock()}
        <button class="fq-main" type="button" data-fq="pay" aria-describedby="fq-duration" disabled>${action}</button>`;
    }
    function render(reset=true){
      const offset=reset?0:body.scrollTop;
      const open=reset?null:new Set([...body.querySelectorAll('details[open]')].map(el=>el.dataset.section));
      const focus=!reset&&document.activeElement?.dataset?.fq;
      dialog.dataset.step=step<7?sections[step]:'result';
      const showWall=wall&&step===7&&quote;
      if(showWall)dialog.dataset.wall=choosePrice();else delete dialog.dataset.wall;
      top.innerHTML=`<div class="fq-heading">${step?`<button type="button" class="fq-round" data-fq="back" aria-label="Назад">${icon('back')}</button>`:'<span></span>'}
        <b>Семейное меню${step===7&&comparison&&quote?`<small>${label(family(),'человек','человека','человек')} · ${portions(generated.counts.flat().reduce((s,n)=>s+n,0))}</small>`:''}</b><button type="button" class="fq-round" data-fq="close" aria-label="Закрыть анкету">${icon('close')}</button></div>
        ${step<7?`<div class="fq-progress" aria-hidden="true">${sections.map((_,i)=>`<i class="${i<=step?'active':''}"></i>`).join('')}</div>
        <div class="fq-stage"><b>${sections[step]}</b><span>Шаг ${step+1} из ${sections.length}</span></div>`:''}`;
      body.innerHTML=views[step]();
      try { window.familyAdvertising?.place(step===0?body:null); } catch {}
      const canPay=step===7&&(comparison?!!quote:!E.basket(generated).missing);
      if(step===7&&!canPay)track('unpriced');
      const action=step===6?'Рассчитать меню':canPay?(live?'Оплатить 200 ₽':'Тестовая оплата · 200 ₽'):step===7?'Выбрать другой магазин':'Далее';
      bottom.innerHTML=showWall?wallControls(action):`<p hidden role="alert"></p>${canPay?(comparison?priceBlock():'')+destination()+consentBox():''}<button class="fq-main" type="button" data-fq="${canPay?'pay':'next'}" ${disabled(canPay)}>${action}${icon('next')}</button>${canPay&&comparison?`<p class="fq-channel" aria-live="polite">${destinationNote()}</p>`:''}`;
      if(canPay&&live&&prices.mailFallback===true&&bottom.querySelector('[data-fq=pay]')){
        const note=document.createElement('p');
        note.id='fq-mail-note';
        note.style.cssText='font-size:13px;line-height:1.35;margin:5px 0 8px;text-align:center;overflow-wrap:anywhere';
        note.textContent='Укажите почту в кассе. Если за 3 минуты после оплаты вы не активируете доступ, пришлём туда ссылку.';
        const payButton=bottom.querySelector('[data-fq=pay]');
        payButton.before(note);
        payButton.setAttribute('aria-describedby',[(payButton.getAttribute('aria-describedby')||''),note.id].filter(Boolean).join(' '));
      }
      if(canPay && (live||shoppingTest||typeof familyPageMode!=='undefined'&&familyPageMode==='test'))
        bottom.innerHTML+='<p style="font-size:13px;line-height:1.35;margin:6px 0 0;text-align:center;overflow-wrap:anywhere"><a href="https://dishfinder.ru/help" target="_blank" rel="noopener noreferrer">Нужна помощь?</a> <a href="mailto:support@dishfinder.ru">support@dishfinder.ru</a></p>';
      priceObserver?.disconnect();
      if(canPay&&comparison&&window.familyPriceSeen){
        requestAnimationFrame(checkPrice);
        if(typeof IntersectionObserver==='function'){
          priceObserver=new IntersectionObserver(checkPrice,{threshold:[0.5,1]});
          priceObserver.observe(bottom.querySelector('.fq-tariff'));
        }
      }
      if(step===3) budgetUpdate();
      if(open) for(const el of body.querySelectorAll('details')) el.open=open.has(el.dataset.section);
      if(reset){
        body.querySelector('h2').focus({preventScroll:true});
        dialog.querySelector('.fq-shell').scrollTop=0;
      }
      else if(focus) [...dialog.querySelectorAll('[data-fq]')].find(el=>el.dataset.fq===focus)?.focus({preventScroll:true});
      body.scrollTop=offset;
      if(window.familyDetail){observe();requestAnimationFrame(observe);}
      try{
        stopPaymentWatch?.();
        stopPaymentWatch=live&&canPay?window.familyWatchPayment?.(dialog,bottom):undefined;
      }catch{}
      if(step===7&&!calculated&&dialog.dataset.wall!=='pending'){
        calculated=true;
        track('calculated');
      }
    }
    function error(message=''){
      const alert=bottom.querySelector('[role=alert]');
      if(!alert)return;
      alert.textContent=message;
      alert.hidden=!message;
    }
    function go(n){
      if(window.familyDetail){
        if(n===step+1&&step<7)detail('done',answer());
        else detail('pause');
        measured=false;
        observed='';
      }
      step=n;
      render();
    }
    function next(){
      if((step===0&&!state.shops.length)||(step===2&&!countMeals())||(step===3&&!validBudget())||
        (step===4&&!E.validDevices(E.devices(state))))detail('block');
      if(step===0&&!state.shops.length) return error('Выберите хотя бы один магазин.');
      if(step===2&&!countMeals()) return error('Оставьте хотя бы один день и один приём пищи.');
      if(step===3&&!validBudget()) return error('Введите целую сумму от 1 до 999 999 ₽.');
      if(step===4&&!E.validDevices(E.devices(state)))return error('Выберите хотя бы один прибор.');
      if(step===5){
        const missing=E.unavailableMeals(comparison?{...state,shops:[state.store]}:state);
        if(missing.length){
          detail('block');
          track('menu_conflict');
          error('Не хватает блюд для этих приёмов пищи ('+missing.join(', ').toLowerCase()+'). Можно изменить технику или расписание. Исключения сохранятся.');
          bottom.querySelector('[role=alert]').insertAdjacentHTML('beforeend',
            '<div class="fq-adjust"><button type="button" class="fq-link" data-fq="change-devices">Техника</button><button type="button" class="fq-link" data-fq="change-schedule">Расписание</button></div>');
          return;
        }
      }
      if(step===6){
        const invalid=[...body.querySelectorAll('input')].find(input=>!input.validity.valid);
        if(invalid){
          detail('block');
          invalid.closest('details').open=true;
          invalid.focus();
          return error('Введите целое число от 0 до '+invalid.max+'.');
        }
        try{
          if(comparison){
            report=savings.calculate(state);
            quote=savings.quote(report);
            generated={...(report.weeks?.[0]?.plan||report.plan),shops:state.shops.slice()};
          }else generated=E.recommend(state);
          state.store=generated.store;
          offers.clear();
          offers.set(generated.store,generated);
        }catch(reason){
          track('menu_error');
          track('error');
          return error(reason.message||'Не удалось составить меню. Проверьте исключения и расписание.');
        }
      }
      if(step===7&&(comparison?!quote:E.basket(generated).missing)) return go(0);
      if(step<7) go(step+1);
    }
    async function pay(){
      const consent=bottom.querySelector('#fq-consent');
      if(paying||paid||step!==7||!consent?.checked||!generated||(comparison?!quote:E.basket(generated).missing))return;
      error();
      paying=true;
      checkPrice();
      detail('submit',platform);
      const button=bottom.querySelector('[data-fq=pay]');
      dialog.setAttribute('aria-busy','true');
      for(const control of dialog.querySelectorAll('button,input,select'))control.disabled=true;
      button.textContent=live?'Открываем оплату…':'Открываем тестовую оплату…';
      try{
        await onPay({state:generated,adults,kids,consent:true,platform,...(wall?{consentVersion:'paywall-v1'}:{}),...(quote?{comparison:1,quote}:{})});
        paid=true;
        dialog.close();
      }catch(reason){
        paying=false;
        dialog.removeAttribute('aria-busy');
        for(const control of dialog.querySelectorAll('button,input,select'))control.disabled=false;
        button.textContent=live?'Вернуться к оплате · 200 ₽':'Повторить тестовую оплату · 200 ₽';
        error(reason?.message||'Не удалось открыть оплату. Попробуйте ещё раз.');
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
    if(wall)bottom.addEventListener('click',e=>{
      if(!wall||paying||step!==7||e.target!==bottom)return;
      const rect=bottom.querySelector('[data-fq=pay]:disabled')?.getBoundingClientRect();
      if(!rect||e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)return;
      error('Примите условия доступа и оферту.');
      bottom.querySelector('#fq-consent')?.focus({preventScroll:true});
    });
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
        case 'change-shops': return go(0);
        case 'nearby':
          if(!comparison||step!==0||i===state.store||!E.stores[i])return;
          state.shops=state.shops.includes(i)?state.shops.filter(j=>j!==i):[...state.shops,i];
          break;
        case 'change-budget': return go(3);
        case 'change-devices': return go(4);
        case 'change-schedule': return go(2);
        case 'all':
          state.shops=state.shops.length===E.stores.length?[]:E.stores.map((_,j)=>j);
          break;
        case 'shop':
          state.shops=state.shops.includes(i)?state.shops.filter(j=>i!==j):[...state.shops,i].sort((a,b)=>a-b);
          break;
        case 'plus': case 'minus': number(key,action==='plus'?1:-1);break;
        case 'day': schedule[i]=!schedule[i];break;
        case 'meal': servings[i]=servings[i]?0:family();if(i===1)skipLunch=false;break;
        case 'lunch': skipLunch=!skipLunch;break;
        case 'limit': state.limit=i;break;
        case 'style': state.style=key;break;
        case 'device': E.toggleDevice(state,key);break;
        case 'clear': state.excluded=[];break;
        case 'platform':
          if(key!=='telegram'&&!(key==='max'&&prices.maxAvailable===true))return;
          platform=key;
          if(comparison&&!wall)bottom.querySelector('.fq-channel').textContent=destinationNote();
          detail('platform',key);
          for(const el of dialog.querySelectorAll('[data-fq^="platform:"]'))el.setAttribute('aria-pressed',String(el.dataset.fq==='platform:'+platform));
          return;
        case 'avoid':
          state.excluded=state.excluded.includes(key)?state.excluded.filter(k=>k!==key):[...state.excluded,key];
          if(state.excluded.includes(key))delete state.home[key];
          break;
        default:return;
      }
      if(!state.shops.includes(state.store)) state.store=state.shops[0]??6;
      updateCounts();
      render(false);
      detail('edit',answer);
    });
    dialog.addEventListener('input',e=>{
      if(paying)return;
      const el=e.target;
      error();
      if(el.id==='fq-range'||el.id==='fq-limit'){
        state.limit=el.valueAsNumber;
        if(el.id==='fq-range')body.querySelector('#fq-limit').value=el.value;
        budgetUpdate();
        if(validBudget())detail('edit',answer);
        else detail('discard');
      }else if(el.dataset.stock){
        if(el.valueAsNumber>0&&el.validity.valid)state.home[el.dataset.stock]=el.valueAsNumber*Number(el.dataset.factor||1);
        else delete state.home[el.dataset.stock];
        detail('edit',answer);
      }else if(el.id==='fq-consent'){
        detail(el.checked?'terms_on':'terms_off');
        bottom.querySelector('[data-fq=pay]').disabled=!el.checked;
      }
    });
    dialog.addEventListener('change',e=>{
      if(comparison&&step===0&&e.target.matches('[data-primary]')){
        comparison.changePrimary(state,Number(e.target.value));
        render(false);body.querySelector('[data-primary]')?.focus({preventScroll:true});
        detail('edit',answer);return;
      }
      if(comparison||e.target.id!=='fq-choice'||step!==7)return;
      const i=Number(e.target.value);
      if(!generated.shops.includes(i))return;
      try{
        const next=storePlan(i);
        if(!next)throw Error('Для этого магазина нет подходящих блюд.');
        generated=next;
        state.store=i;
      }catch(reason){
        track('store_error');
        track('error');
        return error(reason.message||'Не удалось пересчитать меню.');
      }
      render(false);
      body.querySelector('#fq-choice')?.focus({preventScroll:true});
    });
    dialog.addEventListener('cancel',e=>{if(paying)e.preventDefault();});
    dialog.addEventListener('close',()=>{
      try{stopPaymentWatch?.();}catch{}
      priceObserver?.disconnect();
      if(window.familyPriceSeen)document.removeEventListener('visibilitychange',checkPrice);
      window.removeEventListener?.('resize',checkPrice);
      if(window.familyDetail)document.removeEventListener('visibilitychange',observe);
      if(!paid)detail('close');
      try { window.familyAdvertising?.place(null); } catch {}
      if(!paid)track('cancel');
      dialog.remove();
    },{once:true});
    updateCounts();
    dialog.showModal();
    render();
  };
})();
