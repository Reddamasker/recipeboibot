/* The test workspace also supplies saved recipes and dated entries. */
(() => {
  'use strict';
  const engine = window.FamilyMenuEngine, D = window.FamilyMenuData;
  if (!engine || !D) return;
  const { items, dishes, photos, minutes, guide } = D;
  const { stores, days, menus } = engine;
  const fullDays = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
  const O = globalThis.FamilyOptions, groups=O.groups;
  const stepNames = ['Магазины', 'Семья', 'Расписание', 'Бюджет', 'Вкусы', 'Исключения', 'Запасы'];
  const styles = [['any', 'Без разницы', 8], ['quick', 'Побыстрее', 1], ['simple', 'Попроще', 10], ['variety', 'Поразнообразнее', 11]];
  const rubles = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const price = cents => Number.isSafeInteger(cents) ? rubles.format(cents / 100) + ' ₽' : 'Нет цены';
  const qty = (n, unit) => n.toLocaleString('ru-RU') + ' ' + unit;
  const adjustment = diff => diff === 0 ? 'Сумма прежняя' : (diff < 0 ? '−' : '+') + price(Math.abs(diff));
  const copy = value => JSON.parse(JSON.stringify(value));
  const valid = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
  const sum = row => row.reduce((total, n) => total + n, 0);
  const listBy = (n, callback) => Array.from({ length: n }, (_, i) => callback(i)).join('');
  const countSlots = (plan, isId) => Array.isArray(plan) && plan.length === 7 &&
    plan.every(row => Array.isArray(row) && row.length === 3 && row.every(n => valid(n, 0, isId ? dishes.length - 1 : 6)));
  function restore(key) {
    try {
      const row = JSON.parse(sessionStorage.getItem(key));
      const s = row?.state;
      if (!s || !countSlots(s.counts, false) || !s.counts.flat().some(Boolean) || !countSlots(s.plan, true) ||
          !valid(s.limit, 1, 999999) || !valid(row.adults, 1, 6) || !valid(row.kids, 0, 6 - row.adults) ||
          !Array.isArray(s.shops) || !s.shops.includes(s.store) || new Set(s.shops).size!==s.shops.length ||
          !s.shops.every(i => valid(i, 0, stores.length - 1)) ||
          (s.devices!==undefined&&!engine.validDevices(s.devices)) || !Array.isArray(s.excluded) || !s.excluded.every(k => Object.hasOwn(items, k)) ||
          !Object.entries(s.home).every(([k,n]) => Object.hasOwn(items,k) && valid(n,0,99999)) ||
          !Array.isArray(row.checked) || !row.checked.every(k => typeof k === 'string') ||
          !Number.isSafeInteger(row.week) || !Number.isFinite(new Date(row.week).getTime())) return null;
      return row;
    } catch { return null; }
  }
  function nextMonday(now = new Date()) {
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + (8 - now.getDay()) % 7);
  }
  function weekDates(start) {
    return days.map((_, day) => new Date(start + day * 86400000));
  }
  function range(start) {
    const dates = weekDates(start);
    const date = i => dates[i].toLocaleDateString('ru-RU', { day:'numeric', month:'long', timeZone:'UTC' });
    return (dates[0].getUTCMonth() === dates[6].getUTCMonth() ? dates[0].getUTCDate() : date(0)) + '–' + date(6);
  }
  function mount(main, { me, esc, ico, num, leave, prices, access, unified }) {
    const items=unified?.library?MenuProducts.catalog:D.items;
    const E=engine.withPrices(prices,Date.now(),0,items);
    const personal=unified?.library?WeekRecipes.create({...unified.library,engine:E}):null;
    const custom=s=>personal?.custom(s);
    const shopBasket=(s,i=s.store)=>custom(s)?personal.project(s,i):E.basket(s,i);
    const emptyWeek=!personal?.manual.length&&!personal?.fixed.size;
    // Keep an unrelated local draft intact. Subsequent visits to this purchase
    // retain the edits and checkmarks made in this tab.
    const paid=access?.payload && Date.parse(access.expiresAt)>Date.now();
    const rootKey = me?.id ? 'family-menu:1:' + me.platform + ':' + me.id + (paid?':'+access.id:'') : '';
    const bundle=paid&&access.payload.bundle?.version===1?access.payload.bundle:null;
    const receipt=bundle?FamilyReceipt(FamilySavings(prices),access.payload):null;
    const firstMonday=bundle?nextMonday(new Date(access.paidAt||Date.parse(access.expiresAt)-30*86400000)):null;
    let slot=0;
    if(bundle&&rootKey)try{
      const current=Number(sessionStorage.getItem(rootKey+':week'));
      if(valid(current,0,3))slot=current;
    }catch{}
    const storageKey=i=>rootKey&&bundle?rootKey+':w'+i:rootKey;
    if(unified && bundle)slot=unified.slot;
    let draftKey=storageKey(slot);
    function originalWeek(i){
      return {state:copy(receipt.initial(i)),adults:access.payload.adults,kids:access.payload.kids,week:firstMonday+i*604800000,checked:[]};
    }
    const original=bundle?originalWeek(slot):paid?access.payload:null;
    const local=unified?.canPlan===false?null:draftKey&&restore(draftKey);
    const saved=unified ? unified.value || (local?.week===unified.week?local:null) || original : local||original;
    const defaults=saved||unified?.settings;
    let st = defaults?copy(defaults.state):E.fresh(), adults=defaults?.adults??2, kids=defaults?.kids??1;
    let week = unified?.week ?? saved?.week ?? nextMonday(), checked = new Set(saved?.checked);
    personal?.clean(st);
    let planned=!!saved&&!st.manualOnly;
    if(unified&&!saved){
      st.home={};if(personal){st.picks={};st.manualOnly=true;}
    }
    const originalReceipt=()=>receipt&&!custom(st);
    function linkedRecipe(i,j){
      const detail=personal.details(st,i,j);
      if(!detail)return;
      const b=currentBasket();
      const value=b.byEntry?b.byEntry[i+'-'+j]:sharesFor(b)?.[i]?.[j];
      unified.openCard(detail,{day:fullDays[i],meal:menus[j],price:value,store:st.store,shops:st.shops,menu:contextFor('recipe'),
        swap:()=>{day=i;meal=j;openSwap();}});
    }
    let page = saved ? 'week' : 'setup', step = 0, day = 0, meal = 0, trip = 0, seed = 0;
    if(unified){page=unified.page;trip=unified.trip??0;}
    const estimating=unified?.canPlan===false || (unified?.testQuote && page==='estimate');
    const estimate=unified?.estimate||{};
    let report, purchase, disposePayment, estimateFlow, checkoutFlow;
    let editing = null, undo = null, error = '', target = null, beforeDetail = 0, busy = false;
    let planFlow = null, swapFlow = null, storageFailed = false, undoTimer;
    const A = window.FamilyMenuAnalytics;
    const paidWeek=paid&&unified&&valid(slot,0,3)?slot+1:null;
    const tracker=paidWeek?A?.watch?.(main,paidWeek,access.deliveryMarker):null;
    function contextFor(name,extra={}){
      if(!paidWeek)return;
      const fields={week:paidWeek,...extra};
      if(['recipe','swap','instructions'].includes(name)){
        const key=day+'-'+meal;
        const pick=st.picks?.[key];
        const dish=pick===undefined?st.plan[day]?.[meal]:
          typeof pick==='string'&&pick.startsWith('seed:')?pick:'private';
        if(dish==null)return;
        Object.assign(fields,{day,meal,dish});
      }
      return fields;
    }
    const start = (name,extra) => {
      try{return A?.start(name,contextFor(name,extra));}catch{return null;}
    };
    const visible = (flow, el) => { if (flow && el) A.visible(flow,el); };
    const closePlan = () => { if (planFlow) A.end(planFlow,'cancelled'); planFlow = null; };
    const closeSwap = () => { if (swapFlow) A.end(swapFlow,'cancelled'); swapFlow = null; };
    const chosenBaskets = () => st.shops.map(i => E.basket(st,i));
    const portions = n => num(n,['порция','порции','порций']);
    const household = () => adults + kids;
    const button = (action, text, cls = '', props = '') => `<button type="button" class="${cls}" data-fm="${action}" ${props}>${text}</button>`;
    const selected = yes => `aria-pressed="${Boolean(yes)}"`;
    const tick = yes => `<span class="fm-tick" aria-hidden="true">${yes ? ico('check') : ''}</span>`;
    const photo = (n, cls = '') => `<img src="${esc(photos[n])}" alt="" class="${cls}" loading="${cls==='fm-food'?'eager':'lazy'}" decoding="async" referrerpolicy="no-referrer">`;
    const cover = () => `<div class="fm-cover">${photo(11)}${photo(1)}${photo(7)}</div>`;
    const {demo, date, region, availability} = E.info;
    const priceScope = [region && esc(region), date].filter(Boolean).join(' · ');
    const hasPrices = availability.some(a=>a.found);
    const warning = b => b?.staleDates?.length ? '<p class="fm-info" data-price-warning>'+esc(E.priceWarning(b))+'</p>' : '';
    const general = Object.values(prices?.stores?.[9]?.items || {}).some(p=>p?.general===true);
    const generalNote = '<p class="fm-fine fm-region">ВкусВилл показывает общие цены. Регион и наличие не подтверждены.</p>';
    const scopeNote = () => general && st.shops.includes(9) ? generalNote : '';
    const caption = () => originalReceipt()&&receipt.same(st,slot)?'Расчёт на '+bundle.date:st.store===9 && general ? 'Общие цены · '+date : demo ? 'Пример на 18.12.2026' : !hasPrices ? 'Цены недоступны' : priceScope || 'Цены по магазинам';
    const currentBasket=(state=st)=>receipt&&!custom(state)?receipt.basket(state,slot):shopBasket(state);
    const sharesFor=(basket=currentBasket())=>basket.shares||E.mealShares(st,st.store,basket);
    function weekPicker(){
      if(!bundle)return '';
      return '<div class="fm-month" aria-label="Недели меню">'+bundle.weeks.map((_,i)=>
        button('paid-week','Неделя '+(i+1),'',`data-i="${i}" ${selected(slot===i)}`)).join('')+'</div>'+
        (receipt.same(st,slot)&&!Object.keys(st.picks||{}).length?'':button('restore-week','Вернуть первоначальный расчёт','fm-text'));
    }
    function routeSummary(b){
      if(b.missing)return coverageNote(b);
      return '<div class="fm-route">'+(b.stores.length?b.stores.map(i=>setupShopMark(i)+esc(stores[i])).join(' + '):'Всё есть дома')+
        '<b>'+price(b.cost)+'</b></div>';
    }
    const note = '<p class="fm-fine">' + (demo
      ? 'Цены для примера на 18.12.2026 есть только у «Пятёрочки» и «Перекрёстка». Адрес не учитывается.'
      : !hasPrices ? 'Сейчас цены недоступны. Для расчёта попробуй обновить цены позже.'
      : (priceScope ? priceScope + '. ' : '') + 'Цена и наличие зависят от адреса. Если цене больше семи дней, покажем её дату.') + '</p>';
    const shortStatus = b => b.status==='unavailable' ? 'Нет цен'
      : b.missing ? 'Не все цены' : (b.staleDates?.length?'≈ ':'')+price(b.cost);
    const sourceIssue = {size:'Неизвестна фасовка',unavailable:'Нет данных о товаре',price:'Нет цены',
      date:'Дата цены не подтверждена',source:'Не подтверждён источник'};
    function coverageNote(b) {
      if (!b.missing) return '';
      if(personal&&b.partial>0)return '<p class="fm-shortfall">По известным ценам — '+price(b.partial)+'. Без цены — '+(b.required-b.found)+'. Итог за неделю пока неизвестен.</p>';
      const body = b.status==='unavailable' ? 'Для этой корзины нет цен.' :
        'Для части продуктов нет актуальных цен.';
      return `<p class="fm-shortfall">${body} Итог за неделю пока неизвестен.</p>`;
    }
    function snapshot() {
      return { state:copy(st), adults, kids, week, checked:[...checked] };
    }
    function apply(value) {
      st = value.state; planned=!st.manualOnly; adults = value.adults; kids = value.kids; week = value.week; checked = new Set(value.checked);
    }
    function remember() {
      if(unified){unified.save(snapshot());return;}
      try {
        if (!draftKey) throw new Error();
        sessionStorage.setItem(draftKey, JSON.stringify(snapshot())); storageFailed = false;
        if(bundle)sessionStorage.setItem(rootKey+':week',String(slot));
      } catch { storageFailed = true; }
    }
    let weekScroll = 0, returnSettings = 'week', recipePane = 'ingredients';
    const art = name => {
      const paths = {
        swap:'<path d="M4 8h16l-4-4M20 16H4l4 4"/>',
        budget:'<path d="M5 6V5c0-1 .6-2 2-2h10v4M5 6c-1 0-2 1-2 2v10c0 1 .8 2 2 2h15V7H6L5 6ZM20 11h-5a2.5 2.5 0 0 0 0 5h5"/><path d="M15.5 13.5h.2"/>',
        refresh:'<path d="M20 9a8 8 0 0 0-14-3L3 9m0 0h6M3 9V3m1 12a8 8 0 0 0 14 3l3-3m0 0h-6m6 0v6"/>',
        plate:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4.8"/>'
      };
      return `<svg class="r-icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
    };
    function header() {
      if (page === 'recipe') return '';
      if(unified && page==='week')return `<header class="fm-header mp-header"><h1>Меню</h1>
        <div class="um-week-tools">${planned?button('redo',art('refresh'),'fm-round','aria-label="Подобрать другое меню"'):''}
        <button class="fm-round" data-review="plan-settings" aria-label="Действия с меню">${ico('more')}</button></div></header>
        <div class="um-calendar"><button data-review="previous-week" aria-label="Предыдущая неделя">${ico('left')}</button>
        <strong class="fm-range">${range(week)}</strong><button data-review="next-week" aria-label="Следующая неделя">${ico('chevron')}</button></div>`;
      if(unified && page==='groceries')return `<header class="fm-header">${button('back',ico('left'),'fm-round','aria-label="К меню"')}<h1>Покупки</h1>
        <button class="fm-round" data-review="shopping-share" aria-label="Поделиться списком" ${!planned&&!unified.count&&emptyWeek?'disabled':''}>${ico('share')}</button>
        <button class="fm-round" data-review="shopping-more" aria-label="Ещё действия">${ico('more')}</button></header>`;
      const heading = ({swap:'Замена блюда',offer:estimating?'Расчёт покупок':'Семейный доступ',groceries:'Список покупок',budget:'Бюджет недели'})[page] || (unified?'Настройки меню':'Семейное меню');
      const back = page === 'week' || page === 'setup' && !step && !editing ? 'К моему меню' : 'Назад';
      const action = page === 'week' ? button('redo',art('refresh'),'fm-round','aria-label="Подобрать другое меню"')
        : page === 'setup' && editing ? button('cancel','Отмена','fm-text') : '<span></span>';
      const title = page==='week' ? `<div class="fm-range"><small>${heading}</small><h1>${range(week)}</h1></div>` : `<h1>${heading}</h1>`;
      return `<header class="fm-header">${button('back',ico('left'),'fm-round',`aria-label="${back}"`)}${title}${action}</header>`;
    }
    function stepper(id, label, n, min = 0, max = 6) {
      return `<div class="fm-counter">
        ${button('subtract','−','',`data-field="${id}" aria-label="Уменьшить — ${label}" ${n <= min?'disabled':''}`)}
        <output aria-label="${label}">${n}</output>
        ${button('add','+','',`data-field="${id}" aria-label="Увеличить — ${label}" ${n >= max?'disabled':''}`)}
      </div>`;
    }
    function question(title, help) {
      return `<h2 class="fm-title">${title}</h2><p class="fm-intro">${help}</p>`;
    }
    // The setup controls are independent of the approved calendar and shopping list.
    let pausedDays = new Map(), lunchBefore = null, example;
    const setupIcon = kind => {
      const paths = {
        cup:'<path d="M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 9h1.7a3 3 0 0 1 0 6H17M3 21h16M8 3v2m5-2v2"/>',
        soup:'<path d="M2 12h20a10 10 0 0 1-20 0Zm6 9h8M7 3c-3 3 3 3 0 6m5-6c-3 3 3 3 0 6m5-6c-3 3 3 3 0 6"/>',
        dinner:'<circle cx="12" cy="12" r="6"/><path d="M3 4v16M1 4v5h4V4M22 20V4c-2 2-3 5-3 9h3"/>',
        lightning:'<path d="M14 2 4 14h7l-1 8 10-13h-7z"/>',
        pan:'<path d="M2 11h14v2a6 6 0 0 1-6 6H8a6 6 0 0 1-6-6Zm14 1 6-4M7 4v3m5-3v3"/>',
        varied:'<path d="M10 4v5M5 8l5 4 5-4M4 16l6-4 6 4m-6-4v7M18 2v5m-2.5-2.5h5M19 15v6m-3-3h6"/><circle cx="10" cy="12" r="8"/>',
        oven:'<rect x="3" y="3" width="18" height="18" rx="3"/><rect x="6" y="10" width="12" height="8" rx="1"/><path d="M7 6.5h.3M11 6.5h.3M15 6.5h2"/>',
        pencil:'<path d="m3 21 5-1 13-13-4-4L4 16Zm11-15 4 4"/>',
        tray:'<path d="M2 18h20M4 15a8 8 0 0 1 16 0ZM12 7V4m-2 0h4"/>',
        family:'<circle cx="9" cy="7" r="3.5"/><circle cx="17.5" cy="11" r="2.5"/><path d="M2 20v-1a7 7 0 0 1 14 0v1Zm13-5a5 5 0 0 1 7 5h-3"/>'
      };
      return `<svg class="r-icon fm-setup-icon" viewBox="0 0 24 24" aria-hidden="true">${paths[kind]}</svg>`;
    };
    function setupShopMark(i) { return globalThis.FamilyStoreMark(i); }
    function setupShops() {
      example ??= E.generate(E.fresh());
      const shop = st.shops.includes(st.store) ? st.store : st.shops[0];
      const basket = shop===undefined ? null : E.basket(example,shop);
      const showPrice = basket && !basket.missing;
      const selection = st.shops.length;
      return `<aside class="fm-example">
          <div class="fm-example-food">${[0,5,11,9,10,7].map(n=>photo(n)).join('')}</div>
          <div><small>Пример на троих</small><strong>${showPrice?price(basket.cost)+' за неделю':'Меню и список покупок'}</strong>
          <p>${showPrice?stores[shop]+' · ':''}${O.schedule(example.counts)}</p></div>
        </aside>` +
        question('Где покупаешь продукты?', estimating?'Выбери магазины. Бесплатно посчитаем расходы на неделю и на четыре недели.':'Выбери один или несколько магазинов. Рассчитаем стоимость там, где известны все цены.') +
        (estimating && selection>1?`<label class="um-primary-shop">Основной магазин<select data-primary-shop>${st.shops.map(i=>`<option value="${i}" ${i===st.store?'selected':''}>${esc(stores[i])}</option>`).join('')}</select></label>`:'')+
        `<div class="fm-choose-all"><strong aria-live="polite">Выбрано ${selection} из ${stores.length}</strong>
          ${button('all-shops',selection===stores.length?'Снять выбор':'Выбрать все','fm-text')}</div>
        <div class="fm-setup-grid fm-shops">${stores.map((shop, i) => {
          const info = availability[i];
          const text = !info.found ? 'Нет цен' : [i===9 && general && 'Общие цены',info.stale && 'Есть старые цены'].filter(Boolean).join(' · ');
          return button('shop',setupShopMark(i)+`<strong>${esc(shop)}</strong>${text?`<small>${text}</small>`:''}`+tick(st.shops.includes(i)),
            'fm-tile', `data-i="${i}" ${selected(st.shops.includes(i))}`);
        }).join('')}</div>` + (general ? generalNote : '') + note;
    }
    function setupPeople() {
      const n = household();
      return `<h2 class="fm-title">Для кого готовим?</h2>
        <section class="fm-household">
          <div><strong>${O.icon('adults')}Взрослые</strong>${stepper('adults','взрослые',adults,1,6-kids)}</div>
          <div><strong>${O.icon('kids')}Дети</strong>${stepper('kids','дети',kids,0,6-adults)}</div>
          <p class="fm-hint">До шести человек вместе с детьми</p>
        </section>
        <aside class="fm-tip">${setupIcon('family')}<div><strong>На всю семью — ${portions(n)}</strong><p>На следующем шаге можно изменить порции для каждого приёма пищи.</p></div></aside>`;
    }
    function setupMeals() {
      const noLunch = st.counts.slice(0,5).every(row => !row[1]);
      return question('В какие дни готовим?', 'Отметь дни, когда планируете есть дома.') +
        `<div class="fm-setup-grid fm-cook-days">${fullDays.map((name,i)=>button('cook-day',name,'fm-tile',`data-i="${i}" ${selected(!pausedDays.has(i))}`)).join('')}</div>
        <h3 class="fm-subtitle">Приёмы пищи</h3><p class="fm-hint">Поставь 0, чтобы пропустить приём пищи.</p>
        <div class="fm-setup-card fm-meals">${menus.map((name,i)=>{
          const n = Math.max(...st.counts.map(row => row[i]));
          const mixed = st.counts.some((row,j) => !pausedDays.has(j) && row[i] !== n);
          const toggle = button('meal-toggle',setupIcon(['cup','soup','dinner'][i])+`<span>${name}${mixed?'<small>По дням разное</small>':''}</span>`,'fm-meal-toggle',`data-i="${i}" ${selected(n>0)}`);
          return `<div class="fm-row">${toggle}${stepper('meal-'+i,name,n)}</div>`;
        }).join('')}</div>` +
        button('lunch',tick(noLunch)+'В будни обедаем вне дома','fm-toggle',selected(noLunch)) +
        `<details class="fm-details" data-open="schedule"><summary>Настроить порции по дням${ico('down')}</summary>
          <div class="fm-matrix"><b></b>${menus.map(m=>`<b>${m}</b>`).join('')}
          ${st.counts.map((row,i)=>`<strong>${days[i]}</strong>`+row.map((count,j)=>`<select aria-label="${fullDays[i]}, ${menus[j]}" data-day="${i}" data-meal="${j}">${listBy(7,k=>`<option ${count===k?'selected':''}>${k}</option>`)}</select>`).join('')).join('')}</div>
        </details>`;
    }
    function setupLimit() {
      const rangeValue = Math.min(30000,Math.max(500,st.limit||500));
      return question('Бюджет на неделю', 'На какую сумму купить продукты для всей семьи?') +
        `<div class="fm-amount"><label for="fm-limit">
          <input type="number" id="fm-limit" min="1" max="999999" step="1" inputmode="numeric" aria-label="Бюджет в рублях" value="${st.limit || ''}">
          <span class="fm-display-amount" aria-hidden="true">${st.limit?st.limit.toLocaleString('ru-RU'):'0'}</span><span>₽</span>${setupIcon('pencil')}
        </label><p class="fm-hint" data-fm-budget-error aria-live="polite" ${valid(st.limit,1,999999)?'hidden':''}>Введи целую сумму от 1 до 999 999 ₽</p></div>
        <input type="range" min="500" max="30000" step="100" id="fm-budget-range" aria-label="Выбрать бюджет на неделю" value="${rangeValue}" style="--fm-amount:${(rangeValue-500)/295}%">
        <div class="fm-range-label"><span>500 ₽</span><span>30 000 ₽+</span></div>
        <div class="fm-flex fm-amount-options">${[4000,5900,8000].map(n => button('limit',qty(n,'₽'),'fm-chip',`data-i="${n}" ${selected(st.limit===n)}`)).join('')}</div>
        ${st.shops.some(i=>availability[i].found)?'':`<aside class="fm-tip">${ico('basket')}<p>По выбранным магазинам нет актуальных цен. Вернись к выбору магазинов и добавь другой магазин.</p></aside>`}`;
    }
    const sourceModes=[['mine','Только мои рецепты'],['mix','Мои рецепты и новые блюда'],['new','Хочу попробовать новое']];
    function setupTaste() {
      const tile=(action,key,name,active)=>button(action,O.icon(key)+`<strong>${esc(name)}</strong>`+tick(active),
        'fm-tile',`data-key="${key}" ${selected(active)}`);
      return question('Какое меню хочется?', 'Выбери, что важнее на этой неделе.') +
        `<div class="fm-setup-grid fm-moods">${styles.map(([key,name])=>tile('style',key,name,(st.style||'any')===key)).join('')}</div>
        `+(personal&&!estimating?`<h3 class="fm-subtitle">Откуда брать рецепты?</h3>
        <div class="um-modes">${sourceModes.map(([key,title])=>button('source',esc(title)+tick((st.sourceMode||'mix')===key),'fm-option',`data-key="${key}" ${selected((st.sourceMode||'mix')===key)}`)).join('')}</div>
        ${button('allow-incomplete','Брать и блюда без полной цены'+tick(st.allowIncomplete),'fm-option um-partial',selected(!!st.allowIncomplete))}
        <p class="fm-fine">Ручные записи сохранятся. ${st.allowIncomplete?'Если не хватает цен, итоговый бюджет не гарантирован.':'Автоподбор использует блюда с известной ценой. Остальные можно добавить вручную.'}</p>`:'')+
        `<h3 class="fm-subtitle">На чём готовишь?</h3>
        <p class="fm-hint">Выбери всё, чем пользуешься. Подберём блюда под твою технику.</p>
        <div class="fm-setup-grid fm-moods fm-tools">${Object.entries(E.equipment).map(([key,name])=>tile('device',key,name,E.devices(st).includes(key))).join('')}</div>`;
    }
    function setupExclude(){
      const tile=k=>button('avoid',O.product(k)+`<strong>${esc(O.label(k))}</strong>`+tick(st.excluded.includes(k)),
        'fm-tile',`data-key="${k}" ${selected(st.excluded.includes(k))}`);
      return question('Что исключить?', 'Пропустим блюда с выбранными продуктами. При аллергии проверь состав на упаковке.')+
        `<div class="fm-choose-all"><strong aria-live="polite">Исключено · ${st.excluded.length}</strong>
        ${button('clear-avoid','Сбросить','fm-text',st.excluded.length?'':'disabled')}</div>`+
        groups.map(([name,keys])=>`<h3 class="fm-subtitle">${name}</h3><div class="fm-setup-grid fm-avoid">${keys.map(tile).join('')}</div>`).join('');
    }
    function setupHome() {
      const row=k=>{
        const {unit,factor,value,max}=E.stockUnit(k,st.home[k]);
        return `<label class="fm-stock">${O.product(k)}<span>${esc(items[k].name)}${factor>1?`<small>1 шт. ≈ ${factor} г</small>`:''}</span>
          <input type="number" min="0" max="${max}" step="1" inputmode="numeric" data-stock="${k}" data-factor="${factor}" value="${value||''}" placeholder="0"><small>${unit}</small></label>`;
      };
      return question('Что уже есть дома?', 'Укажи запасы на неделю. Остальное оставь пустым.')+
        groups.map(([name,keys],i)=>{
          const allowed=keys.filter(k=>!st.excluded.includes(k));
          return allowed.length?`<details class="fm-details" data-open="pantry-${i}" ${i===0||allowed.some(k=>st.home[k])?'open':''}>
            <summary>${name}${ico('down')}</summary><div class="fm-setup-card fm-pantry">${allowed.map(row).join('')}</div></details>`:'';
        }).join('')+
        `<aside class="fm-tip">${ico('calendar')}<div><strong>${estimating?"Бюджет на неделю":range(week)} · ${qty(st.limit,'₽')}</strong><p>${portions(sum(st.counts.flat()))}. Вычтем запасы из списка покупок.</p></div></aside>`;
    }
    function setup() {
      return `<div class="fm-steps">
        <div class="fm-progress" aria-hidden="true">${listBy(stepNames.length,i=>`<i class="${i<=step?'on':''}"></i>`)}</div>
        <p><span>${stepNames[step]}</span>Шаг ${step+1} из ${stepNames.length}</p>
        </div>${[setupShops,setupPeople,setupMeals,setupLimit,setupTaste,setupExclude,setupHome][step]()}`;
    }
    function storeOptions() {
      return `<div class="fm-store-options">${st.shops.map(i => {
        const b = shopBasket(st,i);
        return button('store',setupShopMark(i)+`<span>${stores[i]}</span><b>${shortStatus(b)}</b>`+tick(i===st.store),
          'fm-store-option',`data-i="${i}" ${selected(st.store===i)}`);
      }).join('')}</div>`;
    }
    function shopSummary() {
      const current = currentBasket();
      const balance = current.missing ? null : st.limit * 100 - current.cost;
      const selection = st.shops.length>2 ? `<p class="fm-store-count">Магазины · ${st.shops.length}</p>` + storeOptions() :
        `<div class="fm-grid fm-totals">${st.shops.map(i => {
          const b = shopBasket(st,i);
          return button('store',`<span>${stores[i]}</span><strong>${shortStatus(b)}</strong>`,
            'fm-store',`data-i="${i}" ${selected(st.store===i)}`);
        }).join('')}</div>`;
      const breakdown = current.missing ?
        coverageNote(current) + `<details class="fm-price-gaps"><summary>Без актуальной цены · ${current.required-current.found}${ico('down')}</summary>
          ${current.rows.filter(row=>row.missing).map(row=>`<p>${esc(items[row.k].name)} · ${sourceIssue[row.issue]}</p>`).join('')}</details>` :
        `<div class="fm-balance ${balance<0?'over':''}"><span>Бюджет ${qty(st.limit,'₽')}</span><strong>${balance<0?'Сверх на ':'Остаток '}${price(Math.abs(balance))}</strong></div>`;
      return (originalReceipt()?routeSummary(current):selection) + scopeNote() + breakdown + `<p class="fm-caption">${caption()}</p>`;
    }
    function storePills() {
      if(originalReceipt())return routeSummary(currentBasket());
      if (st.shops.length>2) {
        const b = shopBasket(st);
        return `<details class="fm-switch-shop" data-open="shops"><summary>${setupShopMark(st.store)}
          <span><small>Магазины · ${st.shops.length}</small><strong>${stores[st.store]}</strong></span>
          <b>${shortStatus(b)}</b>${ico('down')}</summary>${storeOptions()}</details>`;
      }
      return `<div class="fm-chains" aria-label="Стоимость недели по магазинам">${st.shops.map(i => {
        const b = shopBasket(st,i);
        return button('store',`<span>${stores[i]}</span><b>${shortStatus(b)}</b>`,
          'fm-chain',`data-i="${i}" ${selected(st.store===i)}`);
      }).join('')}</div>`;
    }
    const personalPhoto=recipe=>{
      const src=unified.image(recipe.thumbnailUrl);
      return src?`<img src="${src}" alt="" loading="lazy" referrerpolicy="no-referrer">`:`<span class="um-no-cover">${ico('bookmark')}</span>`;
    };
    function mealRow(id,j,n,index,cost) {
      const key = `data-day="${index}" data-i="${j}"`;
      if(personal?.fixed.has(index+'-'+j))return '';
      const card=personal?.cell(st,index,j),recipe=card?.recipe;
      if(personal&&!card)return button('swap',menus[j]+' · '+(st.picks?.[index+'-'+j]?'Рецепт недоступен':'Выбрать блюдо'),'um-gap',key);
      const time=recipe?(recipe.totalMinutes||recipe.cookMinutes):minutes[id];
      const meta = `<span class="fm-meta">${time?`<span>${ico('clock')}${time} мин</span>`:''}<span aria-label="${portions(n)}">${ico('user')}${n}</span>${cost==null?'':`<span>${price(cost)}</span>`}</span>`;
      return `<article class="fm-dish">${button('recipe',(recipe?personalPhoto(recipe):photo(id)) + `<span><strong>${esc(recipe?.title||dishes[id][0])}</strong>
        <small class="fm-tag fm-type-${j}">${menus[j]}${recipe?(card.fromCatalog?' · Каталог':' · Моё'):''}</small>${meta}</span>`,'fm-recipe',key)}
        ${button('swap',art('swap'),'fm-swap',`${key} title="Заменить блюдо" aria-label="Заменить — ${fullDays[index]}, ${menus[j]}"`)}</article>`;
    }
    const helpContact='<p class="fm-fine" style="overflow-wrap:anywhere"><a href="https://dishfinder.ru/help" target="_blank" rel="noopener noreferrer">Помощь с оплатой и доступом</a><br>Если бот не отвечает, напишите на <a href="mailto:support@dishfinder.ru">support@dishfinder.ru</a></p>';
    function offerLink() {
      if(paid)return '<p class="fm-fine">Семейный доступ до '+new Date(access.expiresAt).toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'})+'</p>'+helpContact;
      if(unified)return '';
      return st.shops.length>=2 && chosenBaskets().every(b=>!b.missing && !b.empty && b.required>0)
        ? button('offer','<span><strong>Семейный доступ</strong><small>200 ₽ за месяц · условия</small></span>'+ico('chevron'),'fm-offer-link') : '';
    }
    function daysMarkup(dates,shares){
      return dates.map((date,index)=>{
        const own=unified?.day(date)||'';
        const cards=planned?st.plan[index].map((id,j)=>st.counts[index][j]?mealRow(id,j,st.counts[index][j],index,shares?.[index][j]):'').join(''):'';
        return `<section class="fm-day-group" data-group="${index}">
          ${unified?'<div class="um-day-title">':''}<h2 tabindex="-1"><span>${fullDays[index]} · ${date.getUTCDate()}</span></h2>
          ${unified?`<button data-review="plan-add" data-date="${date.toISOString().slice(0,10)}" aria-label="Добавить на ${fullDays[index].toLowerCase()}">${ico('plus')}</button></div>`:''}
          <div class="fm-dishes">${cards}${own}${!cards&&!own?`<p class="fm-day-free">${unified?'Нет блюд': 'В этот день дома не едим'}</p>`:''}</div>
        </section>`;
      }).join('');
    }
    function summaryText(b){
      let own=personal.manual.length,free=0,all=own;
      if(planned)st.counts.forEach((row,i)=>row.forEach((n,j)=>{
        if(!n||personal.fixed.has(i+'-'+j))return;
        const c=personal.cell(st,i,j);
        if(c){all++;if(c.personal&&!c.fromCatalog)own++;}else free++;
      }));
      return `<p class="um-summary">${planned?sourceModes.find(([k])=>k===(st.sourceMode||'mix'))[1]+' · ':''}Блюд в меню — ${all}${own?' · Из моих — '+own:''}</p>`+
        (free?`<p class="um-advice">Свободных мест — ${free}. Не хватило подходящих рецептов с известной ценой. Нажми «Выбрать блюдо», чтобы добавить своё.</p>`:'')+
        (b.missing?`<p class="um-advice">${b.partial?'По известным ценам — '+price(b.partial)+'. ':''}Без цены — ${b.required-b.found}. Проверь продукты в списке покупок.</p>`:'')+
        (b.estimates?.length?`<p class="fm-fine">Приблизительно пересчитаны количества или выбран аналог · ${b.estimates.map(k=>esc(items[k].name)).join(', ')}.</p>`:'')+
        (receipt&&custom(st)?'<p class="fm-fine">После добавления личных блюд сравниваем полные корзины отдельных магазинов по текущим ценам.</p>':'');
    }
    function weekView() {
      if(unified&&!planned&&emptyWeek){
        const dates=weekDates(week);
        return `<div class="fm-overview">${button('edit','<span>Бюджет</span><strong>Указать</strong><small>На неделю</small>','fm-money')}
          ${button('groceries',`<span>${num(unified.count,['продукт','продукта','продуктов'])}</span><strong>Покупки</strong><b>${ico('basket')}Открыть</b>`,'fm-cart')}</div>
          <button data-fm="edit" class="um-start">${ico('magic')}Составить меню на неделю</button>
          ${unified.testQuote?'<button data-review="menu-test-quote" class="um-start">Рассчитать на 4 недели</button>':''}
          <button data-review="plan-add" class="um-add">${ico('plus')}Добавить блюдо или заметку</button>
          ${daysMarkup(dates)}`;
      }
      const dates = weekDates(week), b = currentBasket(), shares = sharesFor(b);
      const balance = b.missing ? null : st.limit*100-b.cost;
      const active = b.rows.filter(r=>r.remaining>0).length+(b.unknown?.length||0)+(unified?.count||0);
      const budget = personal&&b.empty?'<span>Бюджет</span><strong>Нет блюд</strong><small>Добавь рецепт</small>':b.missing ? `<span>Бюджет</span><strong>Нет итога</strong><small>Не все цены известны</small>` :
        unified?.canPlan===false ? `<span>Стоимость</span><strong>${price(b.cost)}</strong><small>На неделю</small>` :
        `<span>Бюджет</span><strong>${unified?price(b.cost):qty(st.limit,'₽')}</strong>${unified?`<small>из ${qty(st.limit,'₽')}</small>`:''}
        <small>${balance<0?'Сверх на':'Остаток'} ${price(Math.abs(balance))}</small>
        <progress aria-label="Использовано из бюджета" value="${Math.min(b.cost,st.limit*100)}" max="${st.limit*100}"></progress>`;
      return storePills() +
        `${scopeNote()}${warning(b)}<div class="fm-overview">${button('budget',budget,'fm-money'+(balance<0?' is-over':''))}
        ${button('groceries',`<span>${num(active,['продукт','продукта','продуктов'])}</span><strong>Список покупок</strong><b>${ico('basket')}Открыть</b>`,'fm-cart')}</div>
        ${personal&&!planned?'<button data-fm="edit" class="um-start">Составить меню на неделю</button>':''}
        ${unified?.additional?'<p class="fm-fine um-coverage">Дополнительные покупки вне меню не входят в бюджет.</p>':''}
        ${personal?summaryText(b):`<p class="fm-hint">${O.diversity(st)} · ${O.schedule(st.counts)}</p>`}
        <div class="fm-week-note"><span>${caption()}</span>
        ${button('calendar',ico('calendar')+'Выбрать день'+ico('down'),'fm-calendar-button','aria-expanded="false" aria-controls="fm-weekdays"')}</div>
        <div id="fm-weekdays" class="fm-days" hidden>${dates.map((date,i)=>button('day',`<small>${days[i]}</small><strong>${date.getUTCDate()}</strong>`,'',
          `data-i="${i}" aria-label="${fullDays[i]}, ${date.getUTCDate()}"`)).join('')}</div>` +
        daysMarkup(dates,shares) + offerLink();
    }
    function budgetView() {
      const b = currentBasket(), rec = receipt||custom(st)?null:E.pickDinner(st), shares = sharesFor(b);
      const served=personal?personal.manual.reduce((n,r)=>n+(Number(r.n)||0),0)+st.counts.reduce((n,row,i)=>n+row.reduce((v,count,j)=>v+(personal.cell(st,i,j)?count:0),0),0):sum(st.counts.flat());
      const top = `<div class="fm-cost-card"><h2 class="fm-title">${range(week)}</h2><p>${portions(served)} на неделю</p>${shopSummary()}</div>`;
      return top + warning(b) +
        `<section class="fm-cost-card fm-breakdown"><h3>Две закупки</h3>
          ${b.missing?'<p class="fm-fine">Проверь, что нужно купить сейчас и к пятнице, в списке покупок.</p>':`<div><span>Сейчас</span><strong>${price(b.a)}</strong></div><div><span>К пятнице</span><strong>${price(b.b)}</strong></div>`}
          ${button('groceries','К списку покупок'+ico('chevron'),'fm-text')}</section>` +
        (rec ? `<aside class="fm-saving"><h3>На ${price(rec.save)} дешевле</h3><p>${days[rec.i]}, ужин · ${esc(dishes[st.plan[rec.i][2]][0])} → ${esc(dishes[rec.meal][0])}</p>
          ${button('cheaper','Сравнить замену'+ico('chevron'),'fm-text')}</aside>` : '') +
        (shares ? `<section class="fm-cost-card fm-breakdown"><h3>Расходы по дням</h3>
          ${shares.map((r,i)=>`<div><span>${fullDays[i]}</span><strong>${price(sum(r))}</strong></div>`).join('')}
          <p class="fm-fine">Делим стоимость купленных упаковок между блюдами пропорционально количеству продуктов в рецептах. Запасы дома уже вычли.</p></section>` : '') +
        note + offerLink();
    }
    function recipe() {
      const id = st.plan[day][meal], n = st.counts[day][meal], cost = sharesFor()?.[day][meal];
      const [name, ingredients] = dishes[id];
      const method=E.cooking(st,id);
      const showGuide = recipePane === 'instructions';
      return `<div class="fm-hero">${photo(id,'fm-food')}${button('back',ico('left'),'fm-round','aria-label="Назад к меню"')}</div>
        <div class="fm-dish-title"><p>${fullDays[day]} · ${menus[meal]}</p><h1 class="fm-title">${esc(name)}</h1></div>
        <div class="fm-facts">
          <div><small>Готовка</small><strong>${minutes[id]} мин</strong></div>
          <div><small>Порции</small><strong>${n}</strong></div>
          <div><small>Доля корзины</small><strong>${cost==null?'Нет цены':price(cost)}</strong></div>
        </div>
        ${warning(currentBasket())}<div class="fm-directions">
          <div class="fm-toggle-group" aria-label="Раздел рецепта">
            ${button('ingredients','Ингредиенты','',selected(!showGuide))}
            ${button('instructions','Приготовление','',selected(showGuide))}
          </div>
          ${showGuide ? `<p class="fm-hint">${esc(method?.title||'')}</p><ol class="fm-guide">${(method?.guide||guide[id]).replace(/\.\s+(?=[А-ЯЁ])/g,'.\n').split('\n').map(s=>`<li>${esc(s)}</li>`).join('')}</ol>` :
            `<div class="fm-ingredients">${Object.entries(ingredients).map(([k,q])=>`<div><span>${esc(items[k].name)}</span><strong>${qty(q*n,items[k].unit)}</strong></div>`).join('')}</div>`}
        </div>`;
    }
    function changePreview(id) {
      const candidate = copy(st);
      if(personal)personal.choose(candidate,day,meal,id);else candidate.plan[day][meal] = id;
      if(receipt){
        const a=currentBasket(),b=currentBasket(candidate),missing=a.missing||b.missing;
        return [{shop:'Вся неделя',amount:shortStatus(b),warning:warning(b),diff:missing?null:b.cost-a.cost,missing,i:st.store}];
      }
      return st.shops.map(i=>{
        const a = shopBasket(st,i), b = shopBasket(candidate,i);
        const missing = a.missing || b.missing;
        return { shop:stores[i], amount:shortStatus(b), warning:warning(b), diff:missing ? null : b.cost-a.cost, missing, i };
      });
    }
    function swap() {
      const old = st.plan[day][meal];
      const detail=personal?.details(st,day,meal);
      const choices = personal&&st.sourceMode==='mine'?[]:E.choices(st,day,meal).filter(id=>(id!==old||detail?.personal)&&
        (!personal||st.sourceMode!=='new'||!personal.ownTitles.has(MenuProducts.normalize(dishes[id][0]))));
      const saved=personal?.alternatives(st,day,meal).slice(0,40)||[];
      const mine=saved.map(r=>{
        const current=changePreview(r.id).find(row=>row.i===st.store);
        return button('target',personalPhoto(r)+`<span><strong>${esc(r.title)}</strong><small>${current.missing?'Без полного расчёта':adjustment(current.diff)}</small></span>`+tick(r.id===target),
          'fm-choice fm-option',`data-recipe="${esc(r.id)}" ${selected(target===r.id)}`);
      }).join('');
      const help = receipt?'После замены пересчитаем покупки на эту неделю по доступным ценам.':shopBasket(st).missing ? 'Замена доступна без сравнения цен.' : `Рядом с блюдами — разница в цене за неделю для магазина «${stores[st.store]}».`;
      return question(fullDays[day]+' · '+menus[meal].toLowerCase(), `${personal&&!detail?'':('Сейчас — '+esc(detail?.recipe.title||dishes[old][0])+'. ')}${help}`) +
        (mine?'<h3 class="fm-subtitle">Мои рецепты</h3>'+mine+(choices.length?'<h3 class="fm-subtitle">Другие блюда</h3>':''):'') +
        (choices.map(id=>{
          const amounts = changePreview(id), current = amounts.find(r=>r.i===st.store);
          return button('target',photo(id)+`<span><strong>${esc(dishes[id][0])}</strong><small>${minutes[id]} мин · ${current.missing?'нет цены':adjustment(current.diff)}</small></span>`+tick(id===target),
            'fm-choice fm-option',`data-i="${id}" ${selected(target===id)}`);
        }).join('') || (mine?'':'<p class="fm-info">Подходящих блюд нет. Добавь рецепт в коллекцию или измени настройки меню.</p>'));
    }
    function previewAmounts() {
      if (target===null) return '';
      const rows = changePreview(target).sort((a,b)=>Number(b.i===st.store)-Number(a.i===st.store));
      return '<h3>Неделя после замены</h3>' + rows.map(row=>
        `<div><span>${row.shop}</span><strong>${row.amount}</strong><small class="${row.diff<0?'less':'more'}">${row.missing?'':adjustment(row.diff)}</small></div>${row.warning}`).join('');
    }
    function purchaseId(row, part) {
      return [row.locations?.[part]??st.store,part,row.k,part ? row.next : row.first].join('-');
    }
    function shoppingRow(row) {
      if(row.packs)row={...row,pack:row.packs[trip]};
      const {k,pack = {},required,used,remaining,excess,missing,issue} = row;
      const item = items[k], n = trip ? row.next : row.first, cost = trip ? row.b : row.a;
      const label = pack.size ? `${n} × ${qty(pack.size,item.unit)}` : qty(n,item.unit);
      const id = purchaseId(row,trip), done = checked.has(id);
      const shown = missing ? 'Нет цены' : price(cost);
      const packUnit = pack.size===0 ? '1 кг' : pack.size ? qty(pack.size,item.unit) : '';
      const amount = pack.cost && (!issue || issue==='size') ?
        `<p>${price(pack.cost)}${packUnit?' за '+packUnit:''}${pack.min?' · от '+pack.min+(pack.size?' шт.':' кг')+' по '+price(pack.rate):''}</p>` : '';
      return `<article class="fm-product">
        ${button('check',tick(done)+`<span>${esc(item.name)}<small>${label}</small>${pack.stale?`<small>Цена устарела · ${esc(pack.age)}</small>`:''}</span>`,'fm-check',`data-key="${esc(id)}" ${selected(done)}`)}
        <details data-open="${k}"><summary aria-label="${esc(item.name)} — ${shown}. Подробнее">${shown}${ico('down')}</summary>
          <div class="fm-line-detail"><strong>${esc(pack.label || item.name)}</strong>
              <p>На неделю нужно ${qty(required,item.unit)}${used?', дома есть '+qty(used,item.unit):''}. Не хватает ${qty(remaining,item.unit)}.${excess?' После покупки останется '+qty(excess,item.unit)+'.':''}</p>
              ${pack.minQty?`<p>Минимальный вес покупки — ${qty(pack.minQty,item.unit)}.</p>`:''}
            ${amount}${personal?button('lookup','Проверить в магазинах','um-lookup',`data-name="${esc(item.name)}"`):''}${issue?`<p class="fm-line-issue">${sourceIssue[issue]}. В расчёт не включено.</p>`:''}
            </div>
        </details></article>`;
    }
    function shopping() {
      if(unified&&!planned&&emptyWeek)return (personal?button('lookup','Найти продукт в магазинах','um-find'):'')+(unified.count?'':'<p class="fm-info">Добавь продукты кнопкой «+» или составь меню на неделю.</p>')+unified.extra();
      const b = currentBasket();
      const unknown=(b.unknown||[]).map((row,i)=>{
        let hash=0;for(const c of row.key+'|'+i+'|'+row.name+'|'+row.text)hash=(Math.imul(hash,31)+c.charCodeAt(0))>>>0;
        return {...row,id:st.store+'-'+row.part+'-other_'+hash+'-1'};
      });
      const unpriced=unknown.filter(row=>row.part===trip);
      if(unified)unified.share([0,1].map(part=>[part?'К пятнице':'Сейчас',...unknown.filter(row=>row.part===part).map(row=>row.name+' — '+row.text+(checked.has(row.id)?' (куплено)':'')),...b.rows.filter(r=>part?r.next:r.first).map(r=>{
        const pack=r.packs?.[part]||r.pack, amount=part?r.next:r.first;
        const label=pack?.size?amount+' × '+qty(pack.size,items[r.k].unit):qty(amount,items[r.k].unit);
        return stores[r.locations?.[part]??st.store]+' · '+items[r.k].name+' — '+label+(checked.has(purchaseId(r,part))?' (куплено)':'');
      })].join('\n')).join('\n\n'));
      const rows = b.rows.filter(r=>trip ? r.next : r.first);
      const done = rows.filter(r=>checked.has(purchaseId(r,trip))).length+unpriced.filter(r=>checked.has(r.id)).length;
      const total=rows.length+unpriced.length;
      const atHome = b.rows.filter(r=>r.used);
      return storePills() + scopeNote() + warning(b) + coverageNote(b) +
        `<div class="fm-trips">${[b.a,b.b].map((v,i)=>button('trip',`<span>${i?'К пятнице':'Сейчас'}</span>${b.missing?'':`<strong>${price(v)}</strong>`}`,'',`data-i="${i}" ${selected(trip===i)}`)).join('')}</div>
        ${total?`<div class="fm-shopping-progress"><p aria-live="polite">Куплено ${done} из ${total}</p><progress value="${done}" max="${total}"></progress></div>`:'<p class="fm-info">Для этой закупки ничего не нужно.</p>'}
        ${personal?button('lookup','Найти продукт в магазинах','um-find'):''}
        ${unpriced.length?`<section class="fm-aisle"><h3>Уточнить цену или количество</h3>${unpriced.map(row=>`<article class="fm-product">
          ${button('check',tick(checked.has(row.id))+`<span>${esc(row.name)}<small>${esc(row.text)}</small></span>`,'fm-check',`data-key="${row.id}" ${selected(checked.has(row.id))}`)}
          ${button('lookup','Найти','um-lookup',`data-name="${esc(row.name)}"`)}</article>`).join('')}</section>`:''}
        ${b.stores?b.stores.map(i=>{
          const group=rows.filter(r=>r.locations[trip]===i);
          const subtotal=group.reduce((n,r)=>n+(trip?r.b:r.a),0);
          return group.length?`<section class="fm-aisle"><h3>${esc(stores[i])}<small>${price(subtotal)}</small></h3>${group.map(shoppingRow).join('')}</section>`:'';
        }).join(''):(personal?[...groups,['Другие продукты',Object.keys(MenuProducts.supplemental)]]:groups).map(([name,keys])=>{
          const group = rows.filter(r=>keys.includes(r.k));
          const marked = group.filter(r=>checked.has(purchaseId(r,trip))).length;
          return group.length?`<section class="fm-aisle"><h3>${name}<small>${marked} / ${group.length}</small></h3>${group.map(shoppingRow).join('')}</section>`:'';
        }).join('')}
        ${atHome.length ? `<details class="fm-details" data-open="home"><summary>Уже есть дома${ico('down')}</summary>
        ${atHome.map(r=>`<p>${esc(items[r.k].name)} · ${qty(r.used,items[r.k].unit)}</p>`).join('')}</details>` : ''}
        ${b.original?'<p class="fm-fine">'+(b.staleDates.length?'Расчёт на ':'Цены на ')+esc(bundle.date)+'. В магазине они могут отличаться.</p>':note}${offerLink()}${unified?.extra()||''}`;
    }
    function calculate() {
      if(!estimating||busy)return;
      estimateFlow??=start('estimate');
      const now=Date.now();
      try {
        estimate.settings=copy({state:st,adults,kids});delete estimate.report;
        if(!prices?.asOf||!hasPrices)throw Error('Сейчас нет подтверждённых цен. Попробуй обновить цены.');
        const planner=FamilySavings({...prices,asOf:new Date(now).toISOString()},now);
        // Keep private calendar entries, notes and product marks out of the order.
        const {counts,limit,home,excluded,noOven,style,devices,store}=st;
        const shops=[store,...st.shops.filter(i=>i!==store)];
        const request={...planner.engine.fresh(),counts,limit,home,excluded,noOven,style,devices,store,shops};
        report=planner.calculate(copy(request));
        const quote=planner.quote(report);
        if(!quote)throw Error('В «'+stores[store]+'» не хватает цен для четырёх недель. Выбери другой основной магазин.');
        const state={...report.weeks[0].plan,shops};
        const data={state,adults,kids,comparison:1,quote,basketCost:quote[0][1],offerRub:unified.priceRub,
          checkoutMode:unified.testQuote?'test':'live'};
        const same=JSON.stringify(data)===JSON.stringify(estimate.purchase);
        if(!same){delete estimate.key;delete estimate.pending;}
        Object.assign(estimate,{settings:copy({state:request,adults,kids}),purchase:data,report});
        purchase=data;
      }catch(e){
        A?.end(estimateFlow,'error');estimateFlow=null;
        error=e.message||'Не удалось рассчитать стоимость. Проверь магазины и настройки.';
        page='offer';report=null;purchase=null;draw();return;
      }
      showEstimate();
    }
    function showEstimate(){
      page='offer';
      const offerFlow=start('offer');
      draw();
      visible(estimateFlow,main.querySelector('.um-estimate strong'));estimateFlow=null;
      visible(offerFlow,main.querySelector('.um-terms'));
    }
    function estimateView(){
      if(!report)return question('Не хватает данных для расчёта',esc(error))+
        button('revise','Изменить настройки','fm-primary')+button('refresh-prices','Обновить цены','fm-text');
      const {weeks,amount}=report, first=weeks[0].chosen;
      const total=weeks.reduce((n,w)=>n+w.chosen.cost,0), limit=st.limit*100;
      const shop=cart=>[cart.id,cart.other].filter(Number.isInteger).map(i=>esc(stores[i])).join(' + ');
      const difference=n=>n>limit?'Сверх бюджета на '+price(n-limit):n===limit?'Ровно по бюджету':'Останется '+price(limit-n);
      const cost=unified.priceRub, test=unified.testQuote;
      return `<div class="um-estimate"><span>Продукты на первую неделю</span><strong>${price(first.cost)}</strong>${warning(report)}
        <p>${shop(first)}</p><p>Бюджет ${qty(st.limit,'₽')} · ${difference(first.cost)}</p></div>
        <div class="um-weeks">${weeks.map(({chosen},i)=>`<div><span>Неделя ${i+1}<small>${shop(chosen)}</small></span><b>${price(chosen.cost)}${chosen.cost>limit?`<small>+${price(chosen.cost-limit)} к бюджету</small>`:''}</b></div>`).join('')}
        <div><b>За 4 недели</b><b>${price(total)}</b></div></div>
        ${amount>0?`<p class="fm-info">За 4 недели можно сэкономить ${price(amount)} по сравнению с покупкой тех же продуктов только в «${esc(stores[st.store])}». Доставка, дорога и доступ в расчёт не входят.</p>`:''}
        <p class="fm-fine">Москва · ${esc(date)}. Цены и наличие зависят от адреса. Учли указанные запасы. Личные записи в календаре считаются отдельно.</p>${scopeNote()}
        ${button('revise','Изменить расчёт','fm-text')}
        <section class="um-terms"><h2 class="fm-title">Меню на 4 недели</h2>
        <p>Рецепты с порциями, замены блюд и список покупок. В доступ входят импорт рецептов, подбор по продуктам и личная книга.</p>
        <p>После подтверждения оплаты меню откроется в этом аккаунте ${me.platform==='max'?'MAX':'Telegram'}. Продукты оплачиваются отдельно.</p>
        <label><input id="fm-consent" type="checkbox" autocomplete="off"><span>${test?'Тестовая оплата в этом аккаунте. 200 ₽ за 30 дней, без списания и автопродления.':
          'Принимаю <a href="/offer.html#family-menu" target="_blank" rel="noopener noreferrer">условия доступа и публичную оферту</a>. '+cost+' ₽ за 30 дней, без автопродления. Доступ в этом аккаунте.'}</span></label>
        ${button('done',unified.cameFromProfile?'К профилю':'К меню на неделю','fm-text')}
        ${helpContact}
        <div data-payment-status role="status"></div>
        ${button('payment-status','Проверить оплату','fm-text',estimate.pending?'':'hidden')}</section>`;
    }
    async function pay(){
      if(!purchase||busy||disposePayment||page!=='offer')return;
      const consent=main.querySelector('#fm-consent');
      if(!consent?.checked){
        main.querySelector('.um-terms')?.scrollIntoView?.({block:'start'});
        consent?.focus({preventScroll:true});return alertUser('Подтверди условия доступа.');
      }
      const payButton=main.querySelector('[data-fm="pay"]'),status=main.querySelector('[data-payment-status]');
      busy=true;payButton.disabled=true;consent.disabled=true;
      status.textContent='Открываем кассу…';
      checkoutFlow=start('checkout');
      try{
        estimate.key??=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
        estimate.pending=true;
        const result=await unified.checkout({...purchase,consent:true,checkoutKey:estimate.key});
        if(!status.isConnected)return;
        if(result.active){A?.end(checkoutFlow,'cancelled');checkoutFlow=null;return unified.activate();}
        disposePayment=unified.pay(result.fields,{
          opened:el=>{visible(checkoutFlow,el);checkoutFlow=null;},
          close:outcome=>{
            disposePayment=null;
            if(!status.isConnected)return;
            A?.end(checkoutFlow,outcome==='error'?'error':'cancelled');checkoutFlow=null;
            status.textContent=outcome==='error'?'Касса не открылась. Попробуй ещё раз.':'';
            if(outcome!=='error')void checkPayment(outcome==='success');
          }
        });
        status.textContent='';
      }catch(e){
        A?.end(checkoutFlow,'error');checkoutFlow=null;
        if(status.isConnected)status.textContent=e.status===400||e.status===409?
          'Проверь условия и обнови расчёт перед оплатой.':'Касса недоступна. Проверь оплату перед повтором.';
        if(status.isConnected&&(e.status===400||e.status===409)){
          const refresh=document.createElement('button');
          refresh.type='button';refresh.className='fm-text';refresh.textContent='Обновить цены';
          refresh.dataset.fm='refresh-prices';status.append(refresh);
        }
      }finally{
        busy=false;payButton.disabled=false;consent.disabled=false;
        if(status.isConnected){
          main.querySelector('[data-fm="payment-status"]').hidden=false;
          status.scrollIntoView({block:'center'});
        }
      }
    }
    async function checkPayment(wait=false){
      if(busy||page!=='offer')return;
      const status=main.querySelector('[data-payment-status]');
      busy=true;status.textContent='Проверяем оплату…';
      try{
        for(let i=0;i<(wait?6:1)&&status.isConnected;i++){
          if(i)await new Promise(resolve=>setTimeout(resolve,2000));
          if(!status.isConnected)return;
          const result=await unified.checkout();
          if(result.active&&status.isConnected)return unified.activate();
        }
        status.textContent='Подтверждения пока нет. Если деньги списались, проверь ещё раз через минуту.';
      }catch{status.textContent='Нет связи. Проверь оплату ещё раз.';}
      finally{busy=false;}
    }
    function offer() {
      if(estimating)return estimateView();
      return cover() + question('200 ₽ за семью в месяц', 'Предварительные условия. Стоимость продуктов оплачивается отдельно в магазине.') +
        `<ul class="fm-benefits">${['Меню на каждую неделю для всей семьи','Рецепты с порциями и заменами блюд','Список покупок по отделам магазина','Расчёт стоимости с учётом домашних запасов'].map(s=>`<li>${ico('check')}${s}</li>`).join('')}</ul>
        <p class="fm-info">Сейчас это демонстрация. Подключить подписку и оплатить её пока нельзя.</p>`;
    }
    let fromOffer = 'week', fromSwap = 'week';
    function footer() {
      if (['week','budget','groceries'].includes(page)) {
        const nav = [['week',ico('calendar'),'Меню'], ['budget',art('budget'),'Бюджет'],
          ['groceries',ico('basket'),'Покупки'], ['edit',ico('settings'),'Настройки']];
        const revert = page==='week' && undo ? `<div class="fm-undo" role="status"><span>${esc(undo.label)}</span>${button('undo','Отменить','fm-text')}</div>` : '';
        if(unified)return `<div class="um-status"><p role="alert" ${error?'':'hidden'}>${esc(error)}</p>${revert}</div>`;
        return `<footer class="fm-dock"><p role="alert" ${error?'':'hidden'}>${esc(error)}</p>${revert}<nav aria-label="Семейное меню">${
          nav.map(([name,icon,label])=>button(name,icon+`<span>${label}</span>`,'',name===page?'aria-current="page"':'')).join('')
        }</nav></footer>`;
      }
      const current = page === 'setup' ? ['next', step===6 ? (estimating?'Рассчитать бесплатно':'Составить меню') : 'Дальше']
        : page==='offer' && estimating && report ? ['pay',(unified.testQuote?'Тестовая оплата':'Меню на 4 недели')+' за '+unified.priceRub+' ₽']
        : page==='offer' && estimating ? ['done',unified.cameFromProfile?'К профилю':'К меню на неделю']
        : page === 'recipe' ? ['swap','Заменить блюдо']
        : page === 'swap' ? ['confirm','Заменить блюдо']
        : ['back',unified?.cameFromProfile?'К профилю':fromOffer==='groceries' ? 'К покупкам' : fromOffer==='budget' ? 'К бюджету' : 'К меню на неделю'];
      return `<footer class="fm-footer"><p role="alert" ${error&&!(page==='offer'&&!report)?'':'hidden'}>${esc(error)}</p>
        ${page==='swap'?`<div class="fm-preview" aria-live="polite">${previewAmounts()}</div>`:''}
        ${button(current[0],current[1],'fm-primary',page==='swap' && target===null ? 'disabled' : '')}</footer>`;
    }
    function draw(reset = true) {
      const open = reset ? [] : [...main.querySelectorAll('details[open]')].map(el=>el.dataset.open);
      const focus = reset ? null : document.activeElement?.dataset;
      const markup = (['week','budget','groceries'].includes(page)?weekPicker():'')+
        ({setup,week:weekView,recipe,swap,groceries:shopping,budget:budgetView,offer})[page]();
      main.dataset.page = page;
      if(unified)main.classList.toggle('mp-view',page==='week');
      main.innerHTML = header() + `<section class="fm-panel">${markup}${storageFailed ? '<p class="fm-fine">Браузер не сохранил эту неделю. Она доступна до закрытия страницы.</p>':''}</section>` + footer();
      if(unified){
        if(personal){
          clearTimeout(undoTimer);
          if(undo&&page==='week')undoTimer=setTimeout(()=>{undo=null;main.querySelector('.fm-undo')?.remove();},6500);
        }
        if(personal&&page==='week'){
          const b=currentBasket();
          unified.context({store:st.store,shops:st.shops,byEntry:b.byEntry||{},planned,picks:st.picks,counts:st.counts});
        }
        unified.drawn(page,trip);
        tracker?.draw(page,trip);
      }
        if (page==='budget' && st.shops.length>2) {
          const options = main.querySelector('.fm-store-options');
          const active = options?.querySelector?.('[aria-pressed=true]');
          if (active) options.scrollTop=active.offsetTop-(options.clientHeight-active.offsetHeight)/2;
        }
      if (reset) {
        window.scrollTo(0,0);
      } else {
        for (const el of main.querySelectorAll('details[data-open]')) el.open = open.includes(el.dataset.open);
        if (focus?.fm) {
          const btn = [...main.querySelectorAll('[data-fm]')].find(el=>['fm','field','key','i','day'].every(k=>el.dataset[k]===focus[k]));
          btn?.focus({preventScroll:true});
        }
      }
    }
    function alertUser(message) {
      error = message;
      const el = main.querySelector('[role="alert"]');
      el.textContent = message;
      el.hidden = !message;
    }
    function beginSetup() {
      if(estimating){
        if(!editing){editing=snapshot();returnSettings=page==='setup'||page==='estimate'?'week':page;}
        if(estimate.settings){
          ({state:st,adults,kids}=copy(estimate.settings));
          if(estimate.report){report=estimate.report;purchase=estimate.purchase;return showEstimate();}
        }else{
          st=E.fresh();adults=2;kids=1;
        }
        estimateFlow=start('estimate');
      }else planFlow=start('plan');
      const flow = start('setup');
      pausedDays.clear(); lunchBefore = null;
      const regular = menus.map((_,j)=>Math.max(...st.counts.map(row=>row[j])));
      st.counts.forEach((row,i)=>{ if (!row.some(Boolean)) pausedDays.set(i,regular.slice()); });
      page = 'setup'; step = 0; draw();
      visible(flow,main.querySelector('.fm-steps'));
    }
    function generate(redo) {
      if (busy || estimating) return;
      const flow = start('generate'), source=personal?start('source_'+(st.sourceMode||'mix')):null;
      busy = true;
      try {
        const previous = redo ? snapshot() : editing;
        const offset=redo?++seed:0;
        const next = personal?personal.generate(copy(st),offset):E.recommend(copy(st),offset);
        st = next; planned=true; page = 'week'; day = Math.max(0,st.counts.findIndex(row=>row.some(Boolean)));
        if (previous) undo = { value:previous, label:'Меню обновлено' };
        editing = null; trip = 0;
        remember(); draw();
        const header = main.querySelector('.fm-range');
        visible(flow,header); visible(source,header); visible(planFlow,header); planFlow = null;
      } catch (reason) {
        if (flow) A.end(flow,'error');
        if (source) A.end(source,'error');
        alertUser(reason.message || 'Не удалось составить меню. Проверь настройки.');
      } finally { busy = false; }
    }
    function nextStep() {
      if (!step && !st.shops.length) return alertUser('Выбери хотя бы один магазин.');
      if (step===2 && !st.counts.flat().some(Boolean)) return alertUser('Выбери хотя бы один приём пищи.');
      if (step===3 && !valid(st.limit,1,999999)) return alertUser('Укажи сумму от 1 до 999 999 ₽ без копеек.');
      if (step===4 && !E.validDevices(E.devices(st))) return alertUser('Выбери хотя бы один прибор.');
      if (step===6) {
        const bad = [...main.querySelectorAll('[data-stock]')].find(el=>!el.checkValidity());
        if (bad) { const details = bad.closest('details'); if (details) details.open = true; bad.focus(); return alertUser('Введи целое число от 0 до '+bad.max+'.'); }
        return estimating?calculate():generate(false);
      }
      step++; draw();
    }
    function cancelSetup() {
      closePlan();
      if(estimateFlow)A?.end(estimateFlow,'cancelled');
      estimateFlow=null;
      if (!editing) return leave();
      if(unified?.cameFromProfile)return leave();
      apply(editing); editing = null; page = returnSettings; draw();
      if (page==='week') window.scrollTo(0,weekScroll);
    }
    function back() {
      if(personal&&document.querySelector('.overlay,dialog[open]'))return;
      error = '';
      if (page==='setup') {
        if (!step) return cancelSetup();
        step--; draw(); return;
      }
      if (page==='week') {
        if (unified && main.querySelector('#fm-weekdays')?.hidden!==false)return;
        if (main.querySelector('#fm-weekdays')?.hidden===false) return toggleCalendar(false);
        return leave();
      }
      const last = page;
      if(last==='offer' && estimating){
        if(disposePayment){disposePayment();disposePayment=null;return;}
        return cancelSetup();
      }
      if(last==='offer' && unified?.cameFromProfile)return leave();
      if (last==='swap') closeSwap();
      page = last==='offer' ? fromOffer : last==='swap' ? fromSwap : 'week';
      draw();
      if (page==='week') window.scrollTo(0,last==='recipe'||last==='swap'?beforeDetail:weekScroll);
    }
    function setMealCount(j,n) {
      st.counts.forEach((row,i)=>{
        const values = pausedDays.get(i) || row;
        if (j===1 && i<5 && lunchBefore) lunchBefore[i]=n;
        else values[j]=n;
      });
    }
    function setCount(field,diff) {
      if (field==='adults' || field==='kids') {
        const n = household()+diff;
        if (field==='adults') adults+=diff; else kids+=diff;
        st.counts = st.counts.map(row=>row.map(q=>q ? n : 0));
        for (const [i,row] of pausedDays) pausedDays.set(i,row.map(q=>q ? n : 0));
        if (lunchBefore) lunchBefore=lunchBefore.map(q=>q ? n : 0);
      } else {
        const j = Number(field.split('-')[1]);
        const n = Math.max(...st.counts.map(row=>row[j]))+diff;
        setMealCount(j,n);
      }
      draw(false);
    }
    function openSwap(id = null) {
      swapFlow = start('swap');
      if (page==='week' || page==='budget') beforeDetail = window.scrollY;
      fromSwap = page; target = id; page = 'swap'; draw();
      if (id!==null) main.querySelector('[data-fm="target"][aria-pressed="true"]')?.scrollIntoView({block:'center'});
    }
    function confirmSwap() {
      if (target===null || (typeof target==='string'?!personal?.alternatives(st,day,meal).some(r=>r.id===target):!E.choices(st,day,meal).includes(target))) return;
      const flow = swapFlow;
      swapFlow = null;
      const current = changePreview(target).find(r=>r.i===st.store);
      undo = { value:snapshot(), label:current.missing ? 'Блюдо заменено' : 'За неделю · '+adjustment(current.diff) };
      if(personal)personal.choose(st,day,meal,target);else st.plan[day][meal] = target;
      page='week'; remember(); draw();
      const row = main.querySelector(`[data-fm="recipe"][data-day="${day}"][data-i="${meal}"]`)?.closest('.fm-dish');
      if (fromSwap==='budget') row?.scrollIntoView({block:'center'});
      else {
        window.scrollTo(0,beforeDetail);
        const bounds=row?.getBoundingClientRect?.();
        if (bounds && (bounds.top < 0 || bounds.bottom > window.innerHeight-145)) row.scrollIntoView({block:'center'});
      }
      if(flow&&typeof flow==='object'&&paidWeek)flow.menu=contextFor('swap');
      visible(flow,row);
    }
    function toggleCalendar(open) {
      main.querySelector('#fm-weekdays').hidden = !open;
      main.querySelector('[data-fm="calendar"]').setAttribute('aria-expanded',String(open));
    }
    function openSection(name) {
      if (name===page) { window.scrollTo(0,0); return; }
      if (page==='week') weekScroll=window.scrollY;
      const flow = name==='week' ? null : start(name);
      page=name; draw();
      if (page==='week') window.scrollTo(0,weekScroll);
      else visible(flow,main.querySelector(name==='budget'?'.fm-cost-card':'.fm-trips, .um-find'));
    }
    function onClick(event) {
      const el = event.target.closest('button[data-fm]');
      if (!el || el.disabled || !main.contains(el)) return;
      if (error) alertUser('');
      const {fm,field,key} = el.dataset, i = Number(el.dataset.i);
      switch(fm) {
        case 'done':return back();
        case 'revise':
          if(!estimating||page!=='offer'||busy)return;
          estimateFlow=start('estimate');page='setup';step=0;
          pausedDays.clear();lunchBefore=null;
          st.counts.forEach((row,i)=>{if(!row.some(Boolean))pausedDays.set(i,[household(),household(),household()]);});
          return draw();
        case 'refresh-prices':return unified.refresh();
        case 'pay':return pay();
        case 'payment-status':return checkPayment();
        case 'paid-week': case 'restore-week': {
          if(unified && fm==='paid-week'){if(bundle&&valid(i,0,3)&&i!==slot)unified.choose(i);return;}
          if(!bundle||!['week','budget','groceries'].includes(page))return;
          if(fm==='paid-week'){
            if(!valid(i,0,3)||slot===i)return;
            remember();slot=i;draftKey=storageKey(slot);
          }
          const flow=start(page==='week'?'plan':page);
          const previous=fm==='restore-week'?snapshot():null;
          apply((!previous&&draftKey&&restore(draftKey))||originalWeek(slot));
          trip=0;weekScroll=0;day=Math.max(0,st.counts.findIndex(row=>row.some(Boolean)));
          undo=previous?{value:previous,label:'Возвращён первоначальный расчёт'}:null;
          remember();draw();if(previous)tracker?.action('restore');visible(flow,main.querySelector('.fm-month'));return;
        }
        case 'back': return back();
        case 'cancel': return cancelSetup();
        case 'next': return nextStep();
        case 'all-shops':
          st.shops=st.shops.length===stores.length ? [] : stores.map((_,idx)=>idx);
          if (!st.shops.includes(st.store)) st.store=0;
          break;
        case 'shop':
          if (!valid(i,0,stores.length-1)) return;
          st.shops = st.shops.includes(i) ? st.shops.filter(n=>n!==i) : [...st.shops,i].sort((a,b)=>a-b);
          if (!st.shops.includes(st.store)) st.store = st.shops[0] ?? 0;
          break;
        case 'add': case 'subtract': return setCount(field, fm==='add'?1:-1);
        case 'cook-day':
          if (pausedDays.has(i)) {
            st.counts[i]=pausedDays.get(i);pausedDays.delete(i);
          } else {
            pausedDays.set(i,st.counts[i]);st.counts[i]=[0,0,0];
          }
          break;
        case 'meal-toggle':
          if (i===1) lunchBefore=null;
          setMealCount(i,st.counts.some(row=>row[i])?0:household());
          break;
        case 'lunch': {
          const weekdays = st.counts.slice(0,5).map((row,idx)=>pausedDays.get(idx) || row);
          if (st.counts.slice(0,5).some(row=>row[1])) {
            lunchBefore=weekdays.map(row=>row[1]);
            weekdays.forEach(row=>{row[1]=0;});
          } else {
            weekdays.forEach((row,idx)=>{row[1]=lunchBefore?.[idx]??household();});
            lunchBefore=null;
          }
          break;
        }
        case 'limit': st.limit=i; break;
        case 'allow-incomplete':st.allowIncomplete=!st.allowIncomplete;break;
        case 'source': {
          if(!personal||!sourceModes.some(([k])=>k===key)||key===(st.sourceMode||'mix'))return;
          st.sourceMode=key;return draw(false);
        }
        case 'style': st.style=key; break;
        case 'device': E.toggleDevice(st,key);break;
        case 'clear-avoid': st.excluded=[];break;
        case 'avoid':
          st.excluded = st.excluded.includes(key) ? st.excluded.filter(k=>k!==key) : [...st.excluded,key];
          if (st.excluded.includes(key)) delete st.home[key];
          break;
        case 'calendar': return toggleCalendar(main.querySelector('#fm-weekdays').hidden);
        case 'day': {
          day=i;toggleCalendar(false);
          const title=main.querySelector(`[data-group="${day}"] h2`);
          title?.focus({preventScroll:true});title?.scrollIntoView({block:'start'});return;
        }
        case 'lookup':return unified?.lookup(el.dataset.name||'',st.shops);
        case 'week': case 'budget': case 'groceries': return openSection(fm);
        case 'store': {
          if (!st.shops.includes(i)) return;
          const dropdown = main.querySelector('.fm-switch-shop');
          if (dropdown) dropdown.open=false;
          st.store=i; remember();
          if (dropdown?.scrollIntoView) dropdown.scrollIntoView({block:'nearest'});
          break;
        }
        case 'edit':
          if(unified&&!planned){editing=null;return beginSetup();}
          returnSettings=page;
          if (page==='week') weekScroll=window.scrollY;
          editing=snapshot();return beginSetup();
        case 'redo': return generate(true);
        case 'recipe': {
          beforeDetail=window.scrollY; day=Number(el.dataset.day??day); meal=i;
          const flow=start('recipe');
          if(personal){
            linkedRecipe(day,meal);
            return visible(flow,document.querySelector('.overlay .rc-heading'));
          }
          recipePane='ingredients';page='recipe';draw();
          return visible(flow,main.querySelector('.fm-title'));
        }
        case 'ingredients': case 'instructions': {
          if (recipePane===fm) return;
          const flow=fm==='instructions'?start(fm):null;
          recipePane=fm;draw(false);
          const first=main.querySelector(fm==='instructions'?'.fm-guide li':'.fm-ingredients');
          first?.scrollIntoView?.({block:'nearest'});
          return visible(flow,first);
        }
        case 'swap':
          if (page==='week') {day=Number(el.dataset.day??day);meal=i;}
          return openSwap();
        case 'cheaper': {
          const rec=E.pickDinner(st,st.store);
          if (!rec) return;
          day=rec.i; meal=2; return openSwap(rec.meal);
        }
        case 'target': {
          target=el.dataset.recipe||i;
          main.querySelectorAll('[data-fm="target"]').forEach(option=>{
            const yes=(option.dataset.recipe||Number(option.dataset.i))===target;
            option.setAttribute('aria-pressed',String(yes));
            option.querySelector('.fm-tick').innerHTML=yes?ico('check'):'';
          });
          main.querySelector('.fm-preview').innerHTML=previewAmounts();
          main.querySelector('[data-fm="confirm"]').disabled=false;
          return;
        }
        case 'confirm': return confirmSwap();
        case 'undo': if (undo) {const y=window.scrollY;apply(undo.value);undo=null;remember();draw();tracker?.action('undo');window.scrollTo(0,y);} return;
        case 'trip': trip=i; break;
        case 'check': {
          const flow=start('check',{trip,checked:!checked.has(key)});
          if (checked.has(key)) checked.delete(key); else checked.add(key);
          remember();draw(false);
          return visible(flow,main.querySelector(`[data-fm="check"][data-key="${key}"]`));
        }
        case 'offer': {
          const flow=start('offer');
          fromOffer=page;page='offer';draw();return visible(flow,main.querySelector('.fm-title'));
        }
        default: return;
      }
      draw(false);
    }
    function onInput({target:el}) {
      if (error) alertUser('');
      if (el.id==='fm-limit' || el.id==='fm-budget-range') {
        st.limit=el.valueAsNumber;
        const range = main.querySelector('#fm-budget-range');
        if (el.id==='fm-budget-range') main.querySelector('#fm-limit').value=st.limit;
        else range.value=Math.min(30000,Math.max(500,st.limit||500));
        range.style?.setProperty('--fm-amount',((Number(range.value)-500)/295)+'%');
        main.querySelector('.fm-display-amount').textContent=st.limit?st.limit.toLocaleString('ru-RU'):'0';
        main.querySelector('[data-fm-budget-error]').hidden=valid(st.limit,1,999999);
        for (const chip of main.querySelectorAll('[data-fm="limit"]')) chip.setAttribute('aria-pressed',String(Number(chip.dataset.i)===st.limit));
      }
      if (el.dataset.stock) {
        if (!el.value) delete st.home[el.dataset.stock];
        else if (el.checkValidity()) st.home[el.dataset.stock]=el.valueAsNumber*Number(el.dataset.factor||1);
      }
    }
    function onChange({target:el}) {
      if(el.matches('select[data-primary-shop]')&&st.shops.includes(Number(el.value))){
        st.store=Number(el.value);draw(false);return;
      }
      if (!el.matches('select[data-day]')) return;
      st.counts[Number(el.dataset.day)][Number(el.dataset.meal)]=Number(el.value);
      if (Number(el.value)>0) pausedDays.delete(Number(el.dataset.day));
      if (el.dataset.meal==='1' && Number(el.dataset.day)<5) lunchBefore=null;
      draw(false);
      main.querySelector(`select[data-day="${el.dataset.day}"][data-meal="${el.dataset.meal}"]`)?.focus({preventScroll:true});
    }
    function onKey(event) {
      if(unified && document.querySelector('dialog[open],.overlay'))return;
      if (event.key==='Escape') {event.preventDefault();back();}
      if (event.key==='Enter' && event.target.id==='fm-limit') {event.preventDefault();nextStep();}
    }
    main.addEventListener('click',onClick);
    main.addEventListener('input',onInput);
    main.addEventListener('change',onChange);
    document.addEventListener('keydown',onKey);
    const native = window.RecipePlatform?.sdk?.BackButton;
    try { native?.onClick?.(back); native?.show?.(); } catch { /* Older clients keep the inline button. */ }
    if(unified){
      if(!unified.value&&local?.week===week)unified.save(snapshot());
      if(page==='setup'||page==='estimate'){editing=planned?snapshot():null;beginSetup();}
      else if(page==='groceries'&&unified.opening){page='week';openSection('groceries');}
      // Rebuilding an already open list (e.g. after a version conflict) is not navigation.
      else if(page==='groceries'&&unified.opening===false)draw(false);
      else draw();
    }else if (saved) draw(); else beginSetup();
    return () => {
      tracker?.stop();
      page='disposed';
      disposePayment?.();disposePayment=null;
      if(estimateFlow)A?.end(estimateFlow,'cancelled');if(checkoutFlow)A?.end(checkoutFlow,'cancelled');
      if(personal)clearTimeout(undoTimer);
      closePlan();
      closeSwap();
      main.removeEventListener('click',onClick);
      main.removeEventListener('input',onInput);
      main.removeEventListener('change',onChange);
      document.removeEventListener('keydown',onKey);
      try { native?.offClick?.(back); native?.hide?.(); } catch { /* Already detached. */ }
    };
  }
  window.FamilyMenu = Object.freeze({ mount });
})();
