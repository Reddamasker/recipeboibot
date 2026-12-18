/* Family planner is a local draft, independent of the user's saved recipes and calendar. */
(() => {
  'use strict';
  const engine = window.FamilyMenuEngine, D = window.FamilyMenuData;
  if (!engine || !D) return;
  const { items, dishes, photos, minutes, guide } = D;
  const { stores, days, menus } = engine;
  const fullDays = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
  const groups = [
    ['Овощи и фрукты', 'atzwpuk'], ['Мясо и рыба', 'cf'], ['Молочные продукты и яйца', 'mesy'],
    ['Хлеб и крупы', 'obrlqg'], ['Масло и приправы', 'vh']
  ];
  const stepNames = ['Магазины', 'Семья', 'Расписание', 'Бюджет', 'Вкусы', 'Запасы'];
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
          !Array.isArray(s.excluded) || !s.excluded.every(k => Object.hasOwn(items, k)) ||
          !Object.entries(s.home).every(([k,n]) => Object.hasOwn(items,k) && valid(n,0,99999)) ||
          !Array.isArray(row.checked) || !row.checked.every(k => typeof k === 'string') ||
          !Number.isSafeInteger(row.week) || !Number.isFinite(new Date(row.week).getTime())) return null;
      return row;
    } catch { return null; }
  }
  function nextMonday() {
    const now = new Date();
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
  function mount(main, { me, esc, ico, num, leave, prices, access }) {
    const E = engine.withPrices(prices);
    // Keep an unrelated local draft intact. Subsequent visits to this purchase
    // retain the edits and checkmarks made in this tab.
    const paid=access?.payload && Date.parse(access.expiresAt)>Date.now();
    const key = me?.id ? 'family-menu:1:' + me.platform + ':' + me.id + (paid?':'+access.id:'') : '';
    const saved = (key && restore(key)) || (paid ? access.payload : null);
    let st = saved?.state || E.fresh(), adults = saved?.adults ?? 2, kids = saved?.kids ?? 1;
    let week = saved?.week ?? nextMonday(), checked = new Set(saved?.checked);
    let page = saved ? 'week' : 'setup', step = 0, day = 0, meal = 0, trip = 0, seed = 0;
    let editing = null, undo = null, error = '', target = null, beforeDetail = 0, busy = false;
    let planFlow = null, swapFlow = null, storageFailed = false;
    const A = window.FamilyMenuAnalytics;
    const start = name => A?.start(name);
    const visible = (flow, el) => { if (flow && el) A.visible(flow,el); };
    const closePlan = () => { if (planFlow) A.end(planFlow,'cancelled'); planFlow = null; };
    const closeSwap = () => { if (swapFlow) A.end(swapFlow,'cancelled'); swapFlow = null; };
    const chosenBaskets = () => st.shops.map(i => E.basket(st,i));
    const portions = n => num(n,['порция','порции','порций']);
    const household = () => adults + kids;
    const button = (action, text, cls = '', props = '') => `<button type="button" class="${cls}" data-fm="${action}" ${props}>${text}</button>`;
    const selected = yes => `aria-pressed="${Boolean(yes)}"`;
    const tick = yes => `<span class="fm-tick" aria-hidden="true">${yes ? ico('check') : ''}</span>`;
    const photo = (n, cls = '') => `<img src="${esc(photos[n])}" alt="" class="${cls}" referrerpolicy="no-referrer">`;
    const cover = () => `<div class="fm-cover">${photo(11)}${photo(1)}${photo(7)}</div>`;
    const {demo, date, region, availability} = E.info;
    const priceScope = [region && esc(region), date].filter(Boolean).join(' · ');
    const hasPrices = availability.some(a=>a.found || a.stale);
    const general = Object.values(prices?.stores?.[9]?.items || {}).some(p=>p?.general===true);
    const generalNote = '<p class="fm-fine fm-region">ВкусВилл показывает общие цены. Регион и наличие не подтверждены.</p>';
    const scopeNote = () => general && st.shops.includes(9) ? generalNote : '';
    const caption = () => st.store===9 && general ? 'Общие цены · '+date : demo ? 'Пример на 18.12.2026' : !hasPrices ? 'Цены недоступны' : priceScope || 'Цены по магазинам';
    const note = '<p class="fm-fine">' + (demo
      ? 'Цены для примера на 18.12.2026 есть только у «Пятёрочки» и «Перекрёстка». Адрес не учитывается.'
      : !hasPrices ? 'Сейчас цены недоступны. Меню и список покупок можно составить без расчёта стоимости.'
      : (priceScope ? priceScope + '. ' : '') + 'Цена и наличие зависят от адреса. Данные старше семи дней в расчёт не входят.') + '</p>';
    const shortStatus = b => b.status==='stale' ? 'Цены устарели' : b.status==='unavailable' ? 'Нет цен'
      : b.missing ? b.found+' из '+b.required+' цен' : price(b.cost);
    const sourceIssue = {size:'Неизвестна фасовка',unavailable:'Нет данных о товаре',price:'Нет цены',
      date:'Дата цены не подтверждена',source:'Не подтверждён источник',stale:'Цена устарела'};
    function coverageNote(b) {
      if (!b.missing) return '';
      const body = b.status==='unavailable' ? 'Для этой корзины нет цен.' :
        'Актуальные цены есть у '+b.found+' из '+b.required+' позиций.' + (b.stale?' Устарело цен — '+b.stale+'.':'');
      return `<p class="fm-shortfall">${body} Итог за неделю пока неизвестен.</p>`;
    }
    function snapshot() {
      return { state:copy(st), adults, kids, week, checked:[...checked] };
    }
    function apply(value) {
      st = value.state; adults = value.adults; kids = value.kids; week = value.week; checked = new Set(value.checked);
    }
    function remember() {
      try {
        if (!key) throw new Error();
        sessionStorage.setItem(key, JSON.stringify(snapshot())); storageFailed = false;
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
      const heading = ({swap:'Замена блюда',offer:'Семейный доступ',groceries:'Список покупок',budget:'Бюджет недели'})[page] || 'Семейное меню';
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
    function setupShopMark(i) {
      // Local monochrome signs also work when the offline preview has no network.
      const petal = '<path fill="none" stroke="currentColor" stroke-width="4.3" d="M24 19 18.5 13.5A7.8 7.8 0 1 1 29.5 13.5Z"/>';
      const label = (name,size,y=32) => `<text x="24" y="${y}" fill="white" text-anchor="middle" font-family="ReviewInter,Arial,sans-serif" font-size="${size}" font-weight="900" letter-spacing="-1">${name}</text>`;
      const square = '<rect x="3" y="3" width="42" height="42" rx="8"/>';
      const circle = '<circle cx="24" cy="24" r="22"/>';
      const marks = [
        '<circle cx="23" cy="26" r="19.7"/><path d="M34 14H17.2l-3.4 14.2C19 25 27 24.7 27 30c0 3-2.4 4.7-5.8 4.7-2.8 0-5.3-1.1-7.5-3.2l-3.2 4.7c2.6 2.7 6.6 4.2 10.6 4.2 7.2 0 12.2-4.1 12.2-10.8 0-5.6-4.5-9.3-11.9-8l.6-2.5h10.2Z" fill="white"/><path d="M22 12C25 3 35 1 46 2c-4 9-11 13-24 10Z" stroke="white" stroke-width="2.4"/>',
        [0,90,180,270].map(angle=>`<g transform="rotate(${angle} 24 24)">${petal}</g>`).join(''),
        '<path d="M5 31V16Q5 6 15 6H42M43 17v15q0 10-10 10H6M15 31V17h3l6 8 6-8h3v14" fill="none" stroke="currentColor" stroke-width="5"/>',
        circle+label('Д',29,33),
        '<path d="M3 17q8 6 15 4C20 8 32 6 39 15l8 3-7 4C37 40 23 43 12 33L3 32l7-5z"/><circle cx="32" cy="16" r="3" fill="white"/><path d="M12 20q4 13 14 8l-3-7" fill="white"/>',
        '<rect x="1" y="14" width="46" height="20" rx="10"/><g fill="white"><circle cx="10" cy="24" r="5.3"/><circle cx="24" cy="24" r="5.3"/><circle cx="38" cy="24" r="5.3"/></g>',
        listBy(12,j=>`<ellipse cx="24" cy="9" rx="3.3" ry="7" transform="rotate(${30*j} 24 24)"/>`)+'<circle cx="24" cy="24" r="9" fill="white"/><circle cx="24" cy="24" r="7"/>',
        '<path d="m2 32 21-9 12-14 3 7 9-2-6 7c-5 14-13 18-21 17l-12 5 9-10Z"/><circle cx="35" cy="19" r="2" fill="white"/><path d="m7 29 24-18-8 12Z" opacity=".6"/>',
        '<rect x="0" y="9" width="48" height="30" rx="3"/>'+label('METRO',12,28),
        '<path d="M2 9h8l8 22 5-15h7L20 40h-6ZM22 9h8l6 17 6-17h6L37 40h-5Z"/>',
        square+label('АВ',22,31),
        '<path d="M12 43c9-8 24-20 24-31 0-11-17-8-22 4-5 13 6 18 23 22M8 32l29-15" stroke="currentColor" fill="none" stroke-width="6" stroke-linecap="round"/>',
        circle+'<path d="M32 17a11 11 0 1 0 0 14M26 24h15M37 18h8" stroke="white" stroke-width="5" fill="none" stroke-linecap="round"/>'
      ];
      return `<span class="fm-mark"><svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true">${marks[i]}</svg></span>`;
    }
    function setupShops() {
      example ??= E.generate(E.fresh());
      const shop = st.shops.includes(st.store) ? st.store : st.shops[0];
      const basket = shop===undefined ? null : E.basket(example,shop);
      const showPrice = basket && !basket.missing;
      const selection = st.shops.length;
      return `<aside class="fm-example">
          <div class="fm-example-food">${[0,5,11,9,10,7].map(n=>photo(n)).join('')}</div>
          <div><small>Пример на троих</small><strong>${showPrice?price(basket.cost)+' за неделю':'Меню и список покупок'}</strong>
          <p>${showPrice?stores[shop]+' · 21 приём пищи':'7 дней · 21 приём пищи'}</p></div>
        </aside>` +
        question('Где покупаешь продукты?', 'Выбери один или несколько магазинов. У каждой сети указано, сколько цен доступно.') +
        `<div class="fm-choose-all"><strong aria-live="polite">Выбрано ${selection} из ${stores.length}</strong>
          ${button('all-shops',selection===stores.length?'Снять выбор':'Выбрать все','fm-text')}</div>
        <div class="fm-setup-grid fm-shops">${stores.map((shop, i) => {
          const info = availability[i];
            const text = !info.missing ? 'Все цены' : info.found ? `${info.found} из ${info.required} цен` : info.stale ? 'Устарели' : 'Нет цен';
          return button('shop',setupShopMark(i)+`<strong>${esc(shop)}</strong><small>${i===9 && general && info.found ? 'Общие · '+info.found+'/'+info.required : text}</small>`+tick(st.shops.includes(i)),
            'fm-tile', `data-i="${i}" ${selected(st.shops.includes(i))}`);
        }).join('')}</div>` + (general ? generalNote : '') + note;
    }
    function setupPeople() {
      const n = household();
      return `<h2 class="fm-title">Для кого готовим?</h2>
        <section class="fm-setup-card fm-adults"><h3>Взрослые</h3>
          ${stepper('adults','взрослые',adults,1,6-kids)}
          <p class="fm-hint">До шести человек вместе с детьми</p>
        </section>
        <section class="fm-setup-card fm-children">
          ${button('with-kids',`<strong>Есть дети?</strong><span class="fm-switch" aria-hidden="true"></span>`,'fm-switch-row',`role="switch" aria-checked="${Boolean(kids)}" ${!kids && adults===6?'disabled':''}`)}
          ${kids?`<div><span>Сколько детей</span>${stepper('kids','дети',kids,0,6-adults)}</div>`:''}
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
        </label><p class="fm-hint" data-fm-average>${setupAverage()}</p></div>
        <input type="range" min="500" max="30000" step="100" id="fm-budget-range" aria-label="Выбрать бюджет на неделю" value="${rangeValue}" style="--fm-amount:${(rangeValue-500)/295}%">
        <div class="fm-range-label"><span>500 ₽</span><span>30 000 ₽+</span></div>
        <div class="fm-flex fm-amount-options">${[4000,5900,8000].map(n => button('limit',qty(n,'₽'),'fm-chip',`data-i="${n}" ${selected(st.limit===n)}`)).join('')}</div>
        <aside class="fm-tip">${ico('basket')}<div><strong>${range(week)} · ${portions(sum(st.counts.flat()))}</strong>
          <p>${st.shops.some(i=>availability[i].found)
            ? 'Учтём запасы дома и обе закупки. Проверим бюджет, если найдём цены на все продукты.'
            : 'По выбранным магазинам нет актуальных цен. Меню и список будут доступны без расчёта стоимости.'}</p></div></aside>`;
    }
    function setupAverage() {
      if (!valid(st.limit,1,999999)) return 'Введи сумму в рублях';
      const n = st.counts.filter(row=>row.some(Boolean)).length;
      return `Около ${qty(Math.round(st.limit/n),'₽')} на семью в день`;
    }
    function setupTaste() {
      const moods = {any:['tray','На твой вкус'],quick:['lightning','Быстро'],simple:['pan','Поменьше продуктов'],variety:['varied','Больше разнообразия']};
      const popular = ['m','e','f','c','s','b'];
      const chip = k=>button('avoid',esc(items[k].name),'fm-chip',`data-key="${k}" ${selected(st.excluded.includes(k))}`);
      return question('Какое меню хочется?', 'Выбери, что важнее на этой неделе.') +
        `<div class="fm-setup-grid fm-moods">${styles.map(([key]) => button('style',setupIcon(moods[key][0]) + `<strong>${moods[key][1]}</strong>`,
          'fm-tile',`data-key="${key}" ${selected((st.style || 'any')===key)}`)).join('')}</div>
        <h3 class="fm-subtitle">На чём готовишь?</h3>
        <div class="fm-setup-grid fm-moods">
          ${button('with-oven',setupIcon('oven')+'<strong>Плита и духовка</strong>','fm-tile',selected(!st.noOven))}
          ${button('oven',setupIcon('pan')+'<strong>Только плита</strong>','fm-tile',selected(st.noOven))}
        </div>
        <h3 class="fm-subtitle">Что исключить?</h3><p class="fm-hint">Пропустим блюда с этими продуктами.</p>
        <div class="fm-flex">${popular.map(chip).join('')}</div>
        <details class="fm-details" data-open="avoid" ${st.excluded.some(k=>!popular.includes(k))?'open':''}>
          <summary>Другие продукты${st.excluded.length?' · исключено '+st.excluded.length:''}${ico('down')}</summary>
          <div class="fm-flex">${Object.keys(items).filter(k=>!popular.includes(k)).map(chip).join('')}</div>
        </details>
        <p class="fm-fine">При аллергии проверь состав на упаковке.</p>`;
    }
    function setupHome() {
      const available = Object.entries(items).filter(([k])=>!st.excluded.includes(k));
      const row = ([k,item]) => `<label class="fm-stock"><span>${esc(item.name)}</span><input type="number" min="0" max="99999" step="1" inputmode="numeric" data-stock="${k}" value="${st.home[k]||''}" placeholder="0"><small>${item.unit}</small></label>`;
      const common = ['e','m','r','v','h'];
      const mainRows = available.filter(([k])=>common.includes(k)).map(row).join('');
      const otherRows = available.filter(([k])=>!common.includes(k)).map(row).join('');
      return question('Что уже есть дома?', 'Укажи запасы, которые можно использовать на этой неделе. Остальное оставь пустым.') +
        (mainRows?`<div class="fm-setup-card fm-pantry">${mainRows}</div>`:'') +
        (otherRows?`<details class="fm-details" data-open="stock" ${!mainRows || available.some(([k])=>!common.includes(k) && st.home[k])?'open':''}>
        <summary>Другие продукты${ico('down')}</summary><div class="fm-setup-card fm-pantry">${otherRows}</div></details>`:'') +
        `<aside class="fm-tip">${ico('calendar')}<div><strong>${range(week)} · ${qty(st.limit,'₽')}</strong><p>${portions(sum(st.counts.flat()))}. Вычтем запасы из списка покупок.</p></div></aside>`;
    }
    function setup() {
      return `<div class="fm-steps">
        <div class="fm-progress" aria-hidden="true">${listBy(stepNames.length,i=>`<i class="${i<=step?'on':''}"></i>`)}</div>
        <p><span>${stepNames[step]}</span>Шаг ${step+1} из ${stepNames.length}</p>
        </div>${[setupShops,setupPeople,setupMeals,setupLimit,setupTaste,setupHome][step]()}`;
    }
    function storeOptions() {
      return `<div class="fm-store-options">${st.shops.map(i => {
        const b = E.basket(st,i);
        return button('store',setupShopMark(i)+`<span>${stores[i]}</span><b>${shortStatus(b)}</b>`+tick(i===st.store),
          'fm-store-option',`data-i="${i}" ${selected(st.store===i)}`);
      }).join('')}</div>`;
    }
    function shopSummary() {
      const current = E.basket(st,st.store);
      const balance = current.missing ? null : st.limit * 100 - current.cost;
      const selection = st.shops.length>2 ? `<p class="fm-store-count">Магазины · ${st.shops.length}</p>` + storeOptions() :
        `<div class="fm-grid fm-totals">${st.shops.map(i => {
          const b = E.basket(st,i);
          return button('store',`<span>${stores[i]}</span><strong>${shortStatus(b)}</strong>`,
            'fm-store',`data-i="${i}" ${selected(st.store===i)}`);
        }).join('')}</div>`;
      const breakdown = current.missing ?
        coverageNote(current) + `<details class="fm-price-gaps"><summary>Без актуальной цены · ${current.required-current.found}${ico('down')}</summary>
          ${current.rows.filter(row=>row.missing).map(row=>`<p>${esc(items[row.k].name)} · ${sourceIssue[row.issue]}</p>`).join('')}</details>` :
        `<div class="fm-balance ${balance<0?'over':''}"><span>Бюджет ${qty(st.limit,'₽')}</span><strong>${balance<0?'Сверх на ':'Остаток '}${price(Math.abs(balance))}</strong></div>`;
      return selection + scopeNote() + breakdown + `<p class="fm-caption">${caption()}</p>`;
    }
    function storePills() {
      if (st.shops.length>2) {
        const b = E.basket(st);
        return `<details class="fm-switch-shop" data-open="shops"><summary>${setupShopMark(st.store)}
          <span><small>Магазины · ${st.shops.length}</small><strong>${stores[st.store]}</strong></span>
          <b>${shortStatus(b)}</b>${ico('down')}</summary>${storeOptions()}</details>`;
      }
      return `<div class="fm-chains" aria-label="Стоимость недели по магазинам">${st.shops.map(i => {
        const b = E.basket(st,i);
        return button('store',`<span>${stores[i]}</span><b>${shortStatus(b)}</b>`,
          'fm-chain',`data-i="${i}" ${selected(st.store===i)}`);
      }).join('')}</div>`;
    }
    function mealRow(id,j,n,index,cost) {
      const key = `data-day="${index}" data-i="${j}"`;
      const meta = `<span class="fm-meta"><span>${ico('clock')}${minutes[id]} мин</span><span aria-label="${portions(n)}">${ico('user')}${n}</span>${cost==null?'':`<span>${price(cost)}</span>`}</span>`;
      return `<article class="fm-dish">${button('recipe',photo(id) + `<span><strong>${esc(dishes[id][0])}</strong>
        <small class="fm-tag fm-type-${j}">${menus[j]}</small>${meta}</span>`,'fm-recipe',key)}
        ${button('swap',art('swap'),'fm-swap',`${key} title="Заменить блюдо" aria-label="Заменить — ${fullDays[index]}, ${menus[j]}"`)}</article>`;
    }
    function offerLink() {
      if(paid)return '<p class="fm-fine">Семейный доступ до '+new Date(access.expiresAt).toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'})+'</p>';
      return st.shops.length>=2 && chosenBaskets().every(b=>!b.missing && !b.empty && b.required>0)
        ? button('offer','<span><strong>Семейный доступ</strong><small>349 ₽ за месяц · условия</small></span>'+ico('chevron'),'fm-offer-link') : '';
    }
    function weekView() {
      const dates = weekDates(week), b = E.basket(st), shares = E.mealShares(st);
      const balance = b.missing ? null : st.limit*100-b.cost;
      const active = b.rows.filter(r=>r.remaining>0).length;
      const budget = b.missing ? `<span>Бюджет</span><strong>Нет итога</strong><small>Цены на ${b.found} из ${b.required} позиций</small>` :
        `<span>Бюджет</span><strong>${qty(st.limit,'₽')}</strong>
        <small>${balance<0?'Сверх на':'Остаток'} ${price(Math.abs(balance))}</small>
        <progress aria-label="Использовано из бюджета" value="${Math.min(b.cost,st.limit*100)}" max="${st.limit*100}"></progress>`;
      return storePills() +
        `${scopeNote()}<div class="fm-overview">${button('budget',budget,'fm-money'+(balance<0?' is-over':''))}
        ${button('groceries',`<span>${num(active,['продукт','продукта','продуктов'])}</span><strong>Список покупок</strong><b>${ico('basket')}Открыть</b>`,'fm-cart')}</div>
        <div class="fm-week-note"><span>${caption()}</span>
        ${button('calendar',ico('calendar')+'Выбрать день'+ico('down'),'fm-calendar-button','aria-expanded="false" aria-controls="fm-weekdays"')}</div>
        <div id="fm-weekdays" class="fm-days" hidden>${dates.map((date,i)=>button('day',`<small>${days[i]}</small><strong>${date.getUTCDate()}</strong>`,'',
          `data-i="${i}" aria-label="${fullDays[i]}, ${date.getUTCDate()}"`)).join('')}</div>` +
        st.plan.map((row,index)=>`<section class="fm-day-group" data-group="${index}">
          <h2 tabindex="-1"><span>${fullDays[index]} · ${dates[index].getUTCDate()}</span></h2>
          <div class="fm-dishes">${row.map((id,j)=>st.counts[index][j]?mealRow(id,j,st.counts[index][j],index,shares?.[index][j]):'').join('') || '<p class="fm-day-free">В этот день дома не едим</p>'}</div>
        </section>`).join('') + offerLink();
    }
    function budgetView() {
      const b = E.basket(st), rec = E.pickDinner(st), shares = E.mealShares(st);
      const top = `<div class="fm-cost-card"><h2 class="fm-title">${range(week)}</h2><p>${portions(sum(st.counts.flat()))} на неделю</p>${shopSummary()}</div>`;
      return top +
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
      const id = st.plan[day][meal], n = st.counts[day][meal], cost = E.mealShares(st)?.[day][meal];
      const [name, ingredients] = dishes[id];
      const showGuide = recipePane === 'instructions';
      return `<div class="fm-hero">${photo(id,'fm-food')}${button('back',ico('left'),'fm-round','aria-label="Назад к меню"')}</div>
        <div class="fm-dish-title"><p>${fullDays[day]} · ${menus[meal]}</p><h1 class="fm-title">${esc(name)}</h1></div>
        <div class="fm-facts">
          <div><small>Готовка</small><strong>${minutes[id]} мин</strong></div>
          <div><small>Порции</small><strong>${n}</strong></div>
          <div><small>Доля корзины</small><strong>${cost==null?'Нет цены':price(cost)}</strong></div>
        </div>
        <div class="fm-directions">
          <div class="fm-toggle-group" aria-label="Раздел рецепта">
            ${button('ingredients','Ингредиенты','',selected(!showGuide))}
            ${button('instructions','Приготовление','',selected(showGuide))}
          </div>
          ${showGuide ? `<ol class="fm-guide">${guide[id].replace(/\.\s+(?=[А-ЯЁ])/g,'.\n').split('\n').map(s=>`<li>${esc(s)}</li>`).join('')}</ol>` :
            `<div class="fm-ingredients">${Object.entries(ingredients).map(([k,q])=>`<div><span>${esc(items[k].name)}</span><strong>${qty(q*n,items[k].unit)}</strong></div>`).join('')}</div>`}
        </div>`;
    }
    function changePreview(id) {
      const candidate = copy(st); candidate.plan[day][meal] = id;
      return st.shops.map(i=>{
        const a = E.basket(st,i), b = E.basket(candidate,i);
        const missing = a.missing || b.missing;
        return { shop:stores[i], amount:shortStatus(b), diff:missing ? null : b.cost-a.cost, missing, i };
      });
    }
    function swap() {
      const old = st.plan[day][meal];
      const choices = E.choices(st,day,meal).filter(id=>id!==old);
      const help = E.basket(st).missing ? 'Замена доступна без сравнения цен.' : `Рядом с блюдами — разница в цене за неделю для магазина «${stores[st.store]}».`;
      return question(fullDays[day]+' · '+menus[meal].toLowerCase(), `Сейчас — ${esc(dishes[old][0])}. ${help}`) +
        (choices.map(id=>{
          const amounts = changePreview(id), current = amounts.find(r=>r.i===st.store);
          return button('target',photo(id)+`<span><strong>${esc(dishes[id][0])}</strong><small>${minutes[id]} мин · ${current.missing?'нет цены':adjustment(current.diff)}</small></span>`+tick(id===target),
            'fm-choice fm-option',`data-i="${id}" ${selected(target===id)}`);
        }).join('') || '<p class="fm-info">С текущими ограничениями других блюд нет. Можно изменить настройки меню.</p>');
    }
    function previewAmounts() {
      if (target===null) return '';
      const rows = changePreview(target).sort((a,b)=>Number(b.i===st.store)-Number(a.i===st.store));
      return '<h3>Неделя после замены</h3>' + rows.map(row=>
        `<div><span>${row.shop}</span><strong>${row.amount}</strong><small class="${row.diff<0?'less':'more'}">${row.missing?'':adjustment(row.diff)}</small></div>`).join('');
    }
    function purchaseId(row, part) {
      return [st.store,part,row.k,part ? row.next : row.first].join('-');
    }
    function shoppingRow(row) {
      const {k,pack = {},required,used,remaining,excess,missing,issue} = row;
      const item = items[k], n = trip ? row.next : row.first, cost = trip ? row.b : row.a;
      const label = pack.size ? `${n} × ${qty(pack.size,item.unit)}` : qty(n,item.unit);
      const id = purchaseId(row,trip), done = checked.has(id);
      const source = pack.u ? `<a href="${esc(pack.u)}" target="_blank" rel="noopener noreferrer">${esc(new URL(pack.u).hostname.replace(/^www\./,''))}</a>` : '';
      const shown = missing ? issue==='stale'?'Устарела':'Нет цены' : price(cost);
      const packUnit = pack.size===0 ? '1 кг' : pack.size ? qty(pack.size,item.unit) : '';
      const amount = pack.cost && (!issue || issue==='stale' || issue==='size') ?
        `<p>${issue==='stale'?'Было ':''}${price(pack.cost)}${packUnit?' за '+packUnit:''}${pack.min?' · от '+pack.min+(pack.size?' шт.':' кг')+' по '+price(pack.rate):''}</p>` : '';
      return `<article class="fm-product">
        ${button('check',tick(done)+`<span>${esc(item.name)}<small>${label}</small></span>`,'fm-check',`data-key="${esc(id)}" ${selected(done)}`)}
        <details data-open="${k}"><summary aria-label="${esc(item.name)} — ${shown}. Подробнее">${shown}${ico('down')}</summary>
          <div class="fm-line-detail"><strong>${esc(pack.label || item.name)}</strong>
              <p>На неделю нужно ${qty(required,item.unit)}${used?', дома есть '+qty(used,item.unit):''}. Не хватает ${qty(remaining,item.unit)}.${excess?' После покупки останется '+qty(excess,item.unit)+'.':''}</p>
              ${pack.minQty?`<p>Минимальный вес покупки — ${qty(pack.minQty,item.unit)}.</p>`:''}
            ${amount}${issue?`<p class="fm-line-issue">${sourceIssue[issue]}. В расчёт не включено.</p>`:''}
            ${st.store===9 && general ? 'Общая цена · ' : ''}${source}${pack.age?(source?' · ':'')+esc(pack.age):''}</div>
        </details></article>`;
    }
    function shopping() {
      const b = E.basket(st,st.store);
      const rows = b.rows.filter(r=>trip ? r.next : r.first);
      const done = rows.filter(r=>checked.has(purchaseId(r,trip))).length;
      const atHome = b.rows.filter(r=>r.used);
      return storePills() + scopeNote() + coverageNote(b) +
        `<div class="fm-trips">${[b.a,b.b].map((v,i)=>button('trip',`<span>${i?'К пятнице':'Сейчас'}</span>${b.missing?'':`<strong>${price(v)}</strong>`}`,'',`data-i="${i}" ${selected(trip===i)}`)).join('')}</div>
        ${rows.length?`<div class="fm-shopping-progress"><p aria-live="polite">Куплено ${done} из ${rows.length}</p><progress value="${done}" max="${rows.length}"></progress></div>`:'<p class="fm-info">Для этой закупки ничего не нужно.</p>'}
        ${groups.map(([name,keys])=>{
          const group = rows.filter(r=>keys.includes(r.k));
          const marked = group.filter(r=>checked.has(purchaseId(r,trip))).length;
          return group.length?`<section class="fm-aisle"><h3>${name}<small>${marked} / ${group.length}</small></h3>${group.map(shoppingRow).join('')}</section>`:'';
        }).join('')}
        ${atHome.length ? `<details class="fm-details" data-open="home"><summary>Уже есть дома${ico('down')}</summary>
        ${atHome.map(r=>`<p>${esc(items[r.k].name)} · ${qty(r.used,items[r.k].unit)}</p>`).join('')}</details>` : ''}
        ${note}${offerLink()}`;
    }
    function offer() {
      return cover() + question('349 ₽ за семью в месяц', 'Предварительные условия. Стоимость продуктов оплачивается отдельно в магазине.') +
        `<ul class="fm-benefits">${['Меню на каждую неделю для всей семьи','Рецепты с порциями и заменами блюд','Список покупок по отделам магазина','Сравнение цен и учёт домашних запасов'].map(s=>`<li>${ico('check')}${s}</li>`).join('')}</ul>
        <p class="fm-info">Сейчас это демонстрация. Подключить подписку и оплатить её пока нельзя.</p>`;
    }
    let fromOffer = 'week', fromSwap = 'week';
    function footer() {
      if (['week','budget','groceries'].includes(page)) {
        const nav = [['week',ico('calendar'),'Меню'], ['budget',art('budget'),'Бюджет'],
          ['groceries',ico('basket'),'Покупки'], ['edit',ico('settings'),'Настройки']];
        const revert = page==='week' && undo ? `<div class="fm-undo" role="status"><span>${esc(undo.label)}</span>${button('undo','Отменить','fm-text')}</div>` : '';
        return `<footer class="fm-dock"><p role="alert" ${error?'':'hidden'}>${esc(error)}</p>${revert}<nav aria-label="Семейное меню">${
          nav.map(([name,icon,label])=>button(name,icon+`<span>${label}</span>`,'',name===page?'aria-current="page"':'')).join('')
        }</nav></footer>`;
      }
      const current = page === 'setup' ? ['next', step===5 ? 'Составить меню' : 'Дальше']
        : page === 'recipe' ? ['swap','Заменить блюдо']
        : page === 'swap' ? ['confirm','Заменить блюдо']
        : ['back',fromOffer==='groceries' ? 'К покупкам' : fromOffer==='budget' ? 'К бюджету' : 'К меню на неделю'];
      return `<footer class="fm-footer"><p role="alert" ${error?'':'hidden'}>${esc(error)}</p>
        ${page==='swap'?`<div class="fm-preview" aria-live="polite">${previewAmounts()}</div>`:''}
        ${button(current[0],current[1],'fm-primary',page==='swap' && target===null ? 'disabled' : '')}</footer>`;
    }
    function draw(reset = true) {
      const open = reset ? [] : [...main.querySelectorAll('details[open]')].map(el=>el.dataset.open);
      const focus = reset ? null : document.activeElement?.dataset;
      const markup = ({setup,week:weekView,recipe,swap,groceries:shopping,budget:budgetView,offer})[page]();
      main.dataset.page = page;
      main.innerHTML = header() + `<section class="fm-panel">${markup}${storageFailed ? '<p class="fm-fine">Браузер не сохранил эту неделю. Она доступна до закрытия страницы.</p>':''}</section>` + footer();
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
      const flow = start('setup'); planFlow = start('plan');
      pausedDays.clear(); lunchBefore = null;
      const regular = menus.map((_,j)=>Math.max(...st.counts.map(row=>row[j])));
      st.counts.forEach((row,i)=>{ if (!row.some(Boolean)) pausedDays.set(i,regular.slice()); });
      page = 'setup'; step = 0; draw();
      visible(flow,main.querySelector('.fm-steps'));
    }
    function generate(redo) {
      if (busy) return;
      const flow = start('generate');
      busy = true;
      try {
        const previous = redo ? snapshot() : editing;
        const next = E.generate(copy(st),redo?++seed:0);
        st = next; page = 'week'; day = Math.max(0,st.counts.findIndex(row=>row.some(Boolean)));
        if (previous) undo = { value:previous, label:'Меню обновлено' };
        editing = null; trip = 0;
        remember(); draw();
        const header = main.querySelector('.fm-range');
        visible(flow,header); visible(planFlow,header); planFlow = null;
      } catch (reason) {
        if (flow) A.end(flow,'error');
        alertUser(reason.message || 'Не удалось составить меню. Проверь настройки.');
      } finally { busy = false; }
    }
    function nextStep() {
      if (!step && !st.shops.length) return alertUser('Выбери хотя бы один магазин.');
      if (step===2 && !st.counts.flat().some(Boolean)) return alertUser('Выбери хотя бы один приём пищи.');
      if (step===3 && !valid(st.limit,1,999999)) return alertUser('Укажи сумму от 1 до 999 999 ₽ без копеек.');
      if (step===5) {
        const bad = [...main.querySelectorAll('[data-stock]')].find(el=>!el.checkValidity());
        if (bad) { const details = bad.closest('details'); if (details) details.open = true; bad.focus(); return alertUser('Введи целое число от 0 до 99 999.'); }
        return generate(false);
      }
      step++; draw();
    }
    function cancelSetup() {
      closePlan();
      if (!editing) return leave();
      apply(editing); editing = null; page = returnSettings; draw();
      if (page==='week') window.scrollTo(0,weekScroll);
    }
    function back() {
      error = '';
      if (page==='setup') {
        if (!step) return cancelSetup();
        step--; draw(); return;
      }
      if (page==='week') {
        if (main.querySelector('#fm-weekdays')?.hidden===false) return toggleCalendar(false);
        return leave();
      }
      const last = page;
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
      if (target===null || !E.choices(st,day,meal).includes(target)) return;
      const flow = swapFlow;
      swapFlow = null;
      const current = changePreview(target).find(r=>r.i===st.store);
      undo = { value:snapshot(), label:current.missing ? 'Блюдо заменено' : 'За неделю · '+adjustment(current.diff) };
      st.plan[day][meal] = target;
      page='week'; remember(); draw();
      const row = main.querySelector(`[data-fm="recipe"][data-day="${day}"][data-i="${meal}"]`)?.closest('.fm-dish');
      if (fromSwap==='budget') row?.scrollIntoView({block:'center'});
      else {
        window.scrollTo(0,beforeDetail);
        const bounds=row?.getBoundingClientRect?.();
        if (bounds && (bounds.top < 0 || bounds.bottom > window.innerHeight-145)) row.scrollIntoView({block:'center'});
      }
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
      else visible(flow,main.querySelector(name==='budget'?'.fm-cost-card':'.fm-trips'));
    }
    function onClick(event) {
      const el = event.target.closest('button[data-fm]');
      if (!el || el.disabled || !main.contains(el)) return;
      if (error) alertUser('');
      const {fm,field,key} = el.dataset, i = Number(el.dataset.i);
      switch(fm) {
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
        case 'with-kids': return setCount('kids',kids?-kids:1);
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
        case 'style': st.style=key; break;
        case 'oven': st.noOven=true; break;
        case 'with-oven': st.noOven=false; break;
        case 'avoid': st.excluded = st.excluded.includes(key) ? st.excluded.filter(k=>k!==key) : [...st.excluded,key]; break;
        case 'calendar': return toggleCalendar(main.querySelector('#fm-weekdays').hidden);
        case 'day': {
          day=i;toggleCalendar(false);
          const title=main.querySelector(`[data-group="${day}"] h2`);
          title?.focus({preventScroll:true});title?.scrollIntoView({block:'start'});return;
        }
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
          returnSettings=page;
          if (page==='week') weekScroll=window.scrollY;
          editing=snapshot();return beginSetup();
        case 'redo': return generate(true);
        case 'recipe': {
          const flow=start('recipe');
          beforeDetail=window.scrollY; day=Number(el.dataset.day??day); meal=i;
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
          target=i;
          main.querySelectorAll('[data-fm="target"]').forEach(option=>{
            const yes=Number(option.dataset.i)===target;
            option.setAttribute('aria-pressed',String(yes));
            option.querySelector('.fm-tick').innerHTML=yes?ico('check'):'';
          });
          main.querySelector('.fm-preview').innerHTML=previewAmounts();
          main.querySelector('[data-fm="confirm"]').disabled=false;
          return;
        }
        case 'confirm': return confirmSwap();
        case 'undo': if (undo) {const y=window.scrollY;apply(undo.value);undo=null;remember();draw();window.scrollTo(0,y);} return;
        case 'trip': trip=i; break;
        case 'check': {
          const flow=start('check');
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
        main.querySelector('[data-fm-average]').textContent=setupAverage();
        for (const chip of main.querySelectorAll('[data-fm="limit"]')) chip.setAttribute('aria-pressed',String(Number(chip.dataset.i)===st.limit));
      }
      if (el.dataset.stock) {
        if (!el.value) delete st.home[el.dataset.stock];
        else if (el.checkValidity()) st.home[el.dataset.stock]=el.valueAsNumber;
      }
    }
    function onChange({target:el}) {
      if (!el.matches('select[data-day]')) return;
      st.counts[Number(el.dataset.day)][Number(el.dataset.meal)]=Number(el.value);
      if (Number(el.value)>0) pausedDays.delete(Number(el.dataset.day));
      if (el.dataset.meal==='1' && Number(el.dataset.day)<5) lunchBefore=null;
      draw(false);
      main.querySelector(`select[data-day="${el.dataset.day}"][data-meal="${el.dataset.meal}"]`)?.focus({preventScroll:true});
    }
    function onKey(event) {
      if (event.key==='Escape') {event.preventDefault();back();}
      if (event.key==='Enter' && event.target.id==='fm-limit') {event.preventDefault();nextStep();}
    }
    main.addEventListener('click',onClick);
    main.addEventListener('input',onInput);
    main.addEventListener('change',onChange);
    document.addEventListener('keydown',onKey);
    const native = window.RecipePlatform?.sdk?.BackButton;
    try { native?.onClick?.(back); native?.show?.(); } catch { /* Older clients keep the inline button. */ }
    if (saved) draw(); else beginSetup();
    return () => {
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
