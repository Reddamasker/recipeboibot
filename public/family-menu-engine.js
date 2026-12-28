// Calculation shared by the Telegram and MAX Mini Apps. No network or personal data.
(() => {
  const { items, dishes, week, minutes, stores, photos } = globalThis.FamilyMenuData;
  const portions=dishes.map(([,recipe])=>Object.entries(recipe));
  const fish=['f','cod','trout','pinkSalmon','salmon','hake','tuna','herring'];
  const meats=dishes.map(([,recipe])=>[
    ...['beef','pork','c'].filter(k=>recipe[k]),...(fish.some(k=>recipe[k])?['fish']:[])
  ]);
  const sharesMeat=(a,b)=>meats[a].some(k=>meats[b].includes(k));
  const menus = ['Завтрак', 'Обед', 'Ужин'];
  const days = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const pool = [[0, 1, 2, 3, 4, 16, 17], [5, 6, 7, 8, 10, 11, 13, 14, 17, 18, 19, 20], [8, 9, 10, 11, 12, 13, 14, 15, 17, 18, 19, 20]];
  for (const [j,extra] of (globalThis.FamilyMenuData.extraPool||[]).entries()) pool[j].push(...extra);
  for (const [j,extra] of globalThis.FamilyMenuData.catalogPool.entries()) pool[j].push(...extra);
  // Some legacy recipes share a cover. Treat them as one choice for variety.
  const variant=photos.map(url=>photos.indexOf(url));
  const fallback = globalThis.FamilyMenuData.fallbackPool || [[],[],[]];
  const equipment = {stove:'Плита',oven:'Духовка',airfryer:'Аэрогриль',multi:'Мультиварка',microwave:'Микроволновка',grill:'Электрогриль',steam:'Пароварка'};
  const devices = s => s.devices ?? (s.noOven?['stove']:['stove','oven']);
  const validDevices = a => Array.isArray(a) && a.length>0 && a.length<=Object.keys(equipment).length &&
    new Set(a).size===a.length && a.every(x=>typeof x==='string' && Object.hasOwn(equipment,x));
  // Each alternative has its own instructions. A selected appliance is never
  // inferred from another one, including an air fryer vs a conventional oven.
  const cookedFish='Разморозьте филе в холодильнике. Нарежьте картофель тонкими дольками.';
  const bakedChicken='Нарежьте курицу и картофель небольшими кусочками. Перемешайте с маслом, солью и сметаной.';
  const fryFish=cookedFish+' Сбрызните картофель маслом и готовьте до полуготовности. Добавьте посоленную рыбу со сметаной. Готовьте до полной готовности рыбы и картофеля.';
  const dryHeat={
    42:'Прогрейте измельчённые томаты в жаропрочной форме до загустения. Сделайте углубления, добавьте яйца и запекайте до полного схватывания белка и желтка.',
    43:'Разложите тонкие картофельные дольки в антипригарной форме. Запеките до мягкости, добавьте нарезанные томаты и прогрейте вместе.',
    55:'Тонко нарежьте капусту, морковь и яблоко. Добавьте пару ложек воды и запекайте в жаропрочной форме под подходящей крышкой до мягкости.',
    59:'Запеките тонкие ломтики картофеля в антипригарной форме до мягкости. Залейте взбитыми яйцами и запекайте до полного схватывания.',
    1:'Взбейте яйца с молоком и солью. Нарежьте томаты, выложите в смазанную маслом жаропрочную форму, влейте яичную смесь. Запекайте до полного схватывания. Подайте с хлебом.',
    4:'В смазанную маслом небольшую жаропрочную форму разбейте яйца, посолите и запекайте до полного схватывания. Подрумяньте хлеб и подайте с яйцами и томатами.',
    9:fryFish,15:bakedChicken+' Разложите в жаропрочной форме в один слой и запекайте до полной готовности курицы и картофеля.',
    12:'Натрите картофель и лук, отожмите. Смешайте с яйцом и солью. Выложите тонкими лепёшками на смазанную маслом форму. Запекайте с обеих сторон до готовности. Подайте со сметаной.',
    20:'Тонко нарежьте картофель, лук и капусту, посолите. Выложите в смазанную маслом форму с крышкой. Запекайте до мягкости овощей.'
  };
  const alternative={
    oven:dryHeat,airfryer:dryHeat,
    multi:{
      42:'В режиме «Тушение» прогрейте измельчённые томаты до загустения. Добавьте яйца и готовьте до полного схватывания белка и желтка.',
      43:'Положите в чашу дольки картофеля, измельчённые томаты и немного воды. В режиме «Тушение» доведите картофель до мягкости.',
      55:'Нашинкуйте капусту, натрите морковь. В режиме «Тушение» готовьте с небольшим количеством воды до мягкости, добавьте яблоко и прогрейте.',
      56:'Положите в чашу промытый рис, натёртую морковь и нарезанный лук. Добавьте воду по инструкции к крупе и готовьте в режиме «Крупы».',
      0:'В чашу добавьте хлопья, молоко и воду по инструкции на пачке. Выберите режим «Молочная каша». Добавьте яблоко перед подачей.',
      1:'Готовьте на режиме «Выпечка» в смазанной маслом чаше. Добавьте томаты и яйца, взбитые с молоком и солью. Дождитесь полного схватывания. Подайте с хлебом.',
      3:'Промойте рис, добавьте воду, молоко и кусочки яблока. Готовьте на режиме «Молочная каша» до мягкости риса.',
      16:'Поместите хлопья и воду в чашу по инструкции на пачке. Выберите режим «Каша». В готовую кашу добавьте тёртое яблоко.',
      8:'В режиме «Жарка» обжарьте на масле курицу с морковью и луком. Добавьте промытый рис, соль и воду. В режиме «Плов» доведите рис и курицу до готовности.',
      17:'Слегка обжарьте лук и морковь в масле на режиме «Жарка». Добавьте промытую гречку, соль и воду. Доведите до готовности на режиме «Крупы».',
      18:'Порежьте овощи, добавьте масло, промытый рис, соль и воду. Готовьте в чаше в режиме «Крупы» до мягкости.',
      13:'В режиме «Жарка» обжарьте лук, морковь и нарезанную курицу на масле. Добавьте капусту, соль и немного воды. В режиме «Тушение» готовьте до полной готовности курицы и овощей.',
      5:'Положите в чашу нарезанные курицу, картофель, лук и морковь. Залейте водой, посолите. Используйте режим «Суп» до полной готовности курицы и овощей. Подайте с хлебом.'
    },
    microwave:{
      42:'Прогрейте измельчённые томаты в глубокой посуде для СВЧ под неплотной крышкой. Влейте взбитые яйца. Готовьте короткими интервалами, перемешивая до полного схватывания.',
      43:'В посуде для СВЧ под неплотной крышкой доведите тонкие дольки картофеля с небольшим количеством воды до мягкости. Добавьте нарезанные томаты и прогрейте.',
      55:'Нашинкуйте капусту, натрите морковь и яблоко. Добавьте немного воды, готовьте в посуде для СВЧ под неплотной крышкой до мягкости, перемешивая.',
      56:'В глубокой посуде для СВЧ смешайте промытый рис, тёртую морковь, нарезанный лук и воду по инструкции к крупе. Готовьте под неплотной крышкой до мягкости, перемешивая.',
      0:'В глубокой посуде для СВЧ соедините хлопья, молоко и воду. Готовьте по инструкции на упаковке короткими интервалами, перемешивая. Добавьте яблоко.',
      16:'В глубокой посуде для СВЧ залейте хлопья водой. Готовьте по инструкции на упаковке, перемешивая. Добавьте яблоко.',
      1:'Смешайте взбитые яйца, молоко, соль и нарезанные томаты в смазанной маслом посуде для СВЧ. Готовьте короткими интервалами, перемешивая до полного схватывания. Подайте с хлебом.',
      17:'В посуде для СВЧ прогрейте лук и морковь с маслом. Всыпьте промытую гречку, залейте водой и посолите. Готовьте под неплотной крышкой до мягкости крупы, периодически перемешивая.',
      18:'Нарежьте овощи, добавьте масло и промытый рис в глубокую посуду для СВЧ. Посолите и залейте водой. Готовьте под неплотной крышкой до мягкости, периодически перемешивая.',
      20:'Тонко нарежьте овощи. Добавьте масло, соль и немного воды. Готовьте в посуде для СВЧ под неплотной крышкой до мягкости, несколько раз перемешайте.'
    },
    grill:{
      42:'На сплошной пластине с бортиками прогрейте мелко нарезанные томаты до загустения. Добавьте яйца и готовьте до полного схватывания белка и желтка.',
      43:'Тонко нарежьте картофель дольками. На антипригарных пластинах обжарьте до мягкости с двух сторон. Добавьте ломтики томатов и прогрейте.',
      55:'Нарежьте капусту, морковь и яблоко тонкими ломтиками. Обжарьте овощи на антипригарных пластинах до мягкости, прогрейте яблоко и перемешайте.',
      59:'На сплошной антипригарной пластине с бортиками готовьте тонкие ломтики картофеля до мягкости. Влейте взбитые яйца и готовьте до полного схватывания.',
      4:'Подсушите хлеб на гриле. На сплошной пластине с бортиками разогрейте масло. Готовьте яйца с солью до полного схватывания. Подайте с хлебом и томатами.',
      12:'Натрите лук и картофель, отожмите и смешайте с яйцом и солью. Смажьте пластины маслом. Обжарьте тонкие лепёшки до готовности и подайте со сметаной.',
      15:bakedChicken+' На разогретых пластинах сначала приготовьте картофель, затем курицу до полной готовности. Для готового блюда используйте чистую тарелку.',
      9:cookedFish+' Смажьте маслом, посолите и приготовьте картофель на гриле до мягкости. Затем обжарьте филе до полной готовности. Подайте со сметаной.'
    },
    steam:{
      42:'В форме для пароварки прогрейте измельчённые томаты. Добавьте яйца и готовьте на пару до полного схватывания белка и желтка.',
      43:'Выложите картофельные дольки в корзину пароварки. Готовьте до мягкости, добавьте ломтики томатов и прогрейте вместе.',
      55:'Нашинкуйте капусту, натрите морковь. Готовьте в корзине до мягкости, добавьте ломтики яблока и прогрейте на пару.',
      56:'В чаше для риса смешайте промытый рис, воду по инструкции к крупе, тёртую морковь и нарезанный лук. Готовьте на пару до мягкости риса.',
      1:'В смазанную маслом форму поместите томаты. Залейте яйцами, взбитыми с молоком и солью. Готовьте на пару до полного схватывания. Подайте с хлебом.',
      9:cookedFish+' Начните готовить картофель на пару. Когда он станет мягче, добавьте филе. Доведите до полной готовности. Добавьте масло, соль и сметану при подаче.',
      15:'Нарежьте картофель и курицу. Картофель положите в верхнюю корзину, курицу в нижнюю. Готовьте на пару до полной готовности обоих продуктов. Подавайте с маслом, солью и сметаной.',
      18:'Поместите промытый рис, воду, нарезанные овощи, соль и масло в чашу для риса. Установите в пароварку и готовьте до мягкости риса.'
    }
  };
  function cooking(s,id) {
    const original=globalThis.FamilyMenuData.guide[id];
    const type=globalThis.FamilyMenuData.extraEquipment?.[id] || (id===2?'none':[9,15].includes(id)?'oven':'stove');
    if(type==='none')return {title:'Без готовки',guide:original};
    const available=devices(s);
    // Prefer a selected specialist appliance for supported dishes, retaining
    // the original method when the family accepts the standard pair.
    const device=available.find(d=>d!=='oven'&&alternative[d]?.[id]) ||
      (available.includes(type)?type:available.find(d=>alternative[d]?.[id]));
    if(!device)return null;
    return {title:equipment[device],guide:device===type?original:alternative[device][id]};
  }
  // Home quantities are converted only at input. The original gram amounts
  // remain authoritative for legacy plans, meals, prices and package rounding.
  const pieceWeights={a:160,t:120,z:300,p:150,w:80,u:100,k:1000,b:400,cucumber:120,pepper:150,beet:120};
  function stockUnit(k,amount=0) {
    const weight=pieceWeights[k];
    if(!weight||amount%weight!==0)return {unit:items[k].unit,factor:1,value:amount,max:99999};
    return {unit:'шт.',factor:weight,value:amount/weight,max:Math.floor(99999/weight)};
  }
  function toggleDevice(s,key) {
    if(!Object.hasOwn(equipment,key))return;
    const a=devices(s);
    s.devices=a.includes(key)?a.filter(x=>x!==key):[...a,key];
    s.noOven=!s.devices.includes('oven');
  }

  function budgetRange(limit) {
    const cap=Math.round(limit*100);
    return {low:Math.ceil(cap*90/100),high:Math.floor(cap*95/100),cap};
  }

  function better(a,b){
    for(let i=0;i<a.length;i++)if(a[i]!==b[i])return a[i]<b[i];
    return false;
  }

  function fresh() {
    return { counts: week.map(() => [3, 3, 3]), plan: week.map(d => d.slice()), home: {}, limit: 5900,
      store: 0, shops: [0, 1], missing: false, excluded: [], noOven: false, style: 'any' };
  }

  function need(state) {
    const total = {};
    state.plan.forEach((day, i) => day.forEach((meal, j) => {
      const count = state.counts[i][j];
      if (!count) return;
      for (const [k, q] of Object.entries(dishes[meal][1])) {
        total[k] ??= [0, 0];
        total[k][i < 4 ? 0 : 1] += q * count;
      }
    }));
    return total;
  }

  const DAY = 86400000;
  const moscowDay = timestamp => Math.floor((timestamp + 3 * 3600000) / DAY);
  function timeForDay(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
    if (!match) return null;
    const iso = `${match[3]}-${match[2]}-${match[1]}`;
    const timestamp = Date.parse(iso+'T00:00:00Z');
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(iso) ? timestamp / DAY : null;
  }
  function dayLabel(day) {
    return day===null ? '' : new Date(day*DAY).toISOString().slice(0,10).split('-').reverse().join('.');
  }
  function sourceURL(value) {
    if (typeof value!=='string' || value.length>2048 || !/^https:\/\/[^/?#@\s]+(?:[/?#]|$)/i.test(value)) return '';
    try {
      const url = new URL(value);
      return url.protocol==='https:' && url.hostname && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  }
  const validCost = value => Number.isSafeInteger(value) && value>0 && value<=100000000;
  function normalize(item, raw, today, demo) {
    if (!raw || typeof raw!=='object') return {issue:'unavailable'};
    const label = typeof raw.label==='string' ? raw.label.trim().slice(0,200) : '';
    // asOf is a catalogue clock, never evidence of a product's observation date.
    const day = timeForDay(raw.age);
    const size = Number.isSafeInteger(raw.size) && raw.size>=0 && raw.size<=10000000 &&
      (raw.size!==0 || item.unit==='г') ? raw.size : null;
    const pack = {label, size, u:sourceURL(raw.u), age:demo ? raw.age : dayLabel(day), cost:validCost(raw.cost) ? raw.cost : null};
    if (Number.isFinite(raw.min) && raw.min>0 && validCost(raw.rate)) {
      pack.min=raw.min; pack.rate=raw.rate;
    }
    if (size===0 && Number.isSafeInteger(raw.minQty) && raw.minQty>0 && raw.minQty<=10000000) pack.minQty=raw.minQty;
    const issue = !pack.u || !label ? 'source' : !pack.cost ? 'price' :
      !demo && (day===null || day>today) ? 'date' : size===null ? 'size' : null;
    const stale = !demo && !issue && today-day>7;
    if (stale) pack.stale=true;
    return {pack:Object.freeze(pack), issue, stale};
  }
  function staleDates(packs) {
    return [...new Set(packs.filter(p=>p?.stale).map(p=>p.age))].sort((a,b)=>timeForDay(a)-timeForDay(b));
  }
  function priceWarning(result) {
    const dates=result?.staleDates;
    if(!dates?.length)return '';
    const known='Есть устаревшие цены от '+dates.join(', ')+'. Проверьте их в магазине.';
    return result.missing ? known : 'Итог ориентировочный. '+known;
  }
  function coverage(rows) {
    const required=rows.length, valid=rows.filter(r=>!r.issue), found=valid.length;
    const status = found===required ? 'complete' : found>0 ? 'partial' : 'unavailable';
    const old=valid.filter(r=>r.stale);
    return {required,found,stale:old.length,staleDates:staleDates(old.map(r=>r.pack)),status,missing:found!==required};
  }

  // Snapshot normalization belongs to one mount. Never mix live prices with
  // offline fixtures or retain references to an incoming payload.
  function withPrices(prices, now = Date.now(), weekOffset = 0, products = items) {
    const demo = prices===undefined;
    const asOf = typeof prices?.asOf==='string' ? Date.parse(prices.asOf) : NaN;
    const snapshot = demo ? timeForDay('18.12.2026') : Number.isFinite(asOf) ? moscowDay(asOf) : null;
    // Both checkout and browser use the price snapshot's Moscow week. Rolling
    // the catalogue on Mondays keeps identical inputs stable within the week.
    const firstWeek=timeForDay('14.12.2026');
    const cycle=Math.floor(((snapshot??firstWeek)-firstWeek)/7)+weekOffset;
    const rotationFor=(day,slot,seed,n)=>(day*13+slot*7+cycle*17+Math.abs(Math.trunc(seed))*29)%n;
    const today = moscowDay(now);
    const catalog = stores.map((name,i)=>{
      const store = prices?.stores?.[i];
      const available = store?.name===name ? store.items : null;
      return Object.fromEntries(Object.entries(products).map(([k,item])=>
        [k,normalize(item, demo ? item.s?.[i] : available?.[k],today,demo)]));
    });
    const availability = catalog.map(store=>{
      const values = Object.entries(store).filter(([k])=>!products[k].extra).map(([,row])=>row);
      return coverage(values);
    });
    const info = { demo, date:dayLabel(snapshot), region:typeof prices?.region==='string'?prices.region.slice(0,100):'', availability };

    function line(k, qty, shop, state) {
      const item = products[k], {pack, issue} = catalog[shop]?.[k] || {issue:'unavailable'};
      const {size, cost, min, rate, minQty=0} = pack || {};
      const [earlier, later] = qty;
      const required = earlier + later;
      const used = Math.min(state.home[k] || 0, required);
      const remaining = required - used;
      const firstNeed = item.split ? Math.max(0, earlier - used) : remaining;
      // Some loose products have a minimum weight per order. Use surplus from
      // the first trip before applying a minimum to the second one.
      const units = amount => amount<=0 ? 0 : size ? Math.ceil(amount/size) : Math.max(amount,minQty);
      const first = units(firstNeed);
      const next = units(remaining - first * (size || 1));
      const reason = issue || (state.missing && k==='m' && shop===0 ? 'price' : null);
      function sum(n) {
        if (!n) return 0;
        if (reason) return null;
        const offer = min && n >= (size ? min : min * 1000);
        const amount = offer ? rate : cost;
        const total = size ? n * amount : Math.round(n * amount / 1000);
        return Number.isSafeInteger(total) && total>0 ? total : null;
      }
      const a = sum(first), b = sum(next);
      const missing = a===null || b===null;
      return {k, pack, used, required, remaining, first, next, missing, stale:!!(remaining && !missing && pack?.stale), issue:missing ? reason || 'price' : null,
        a, b, excess: (first+next) * (size || 1) - remaining};
    }

    function basket(state, shop = state.store, groups = need(state)) {
      const rows = Object.keys(products).filter(k => groups[k]).map(k => line(k, groups[k], shop, state));
      const buy = rows.filter(r=>r.remaining>0);
      const stats = coverage(buy);
      // A missing price is unknown, even when other lines are priced. Zero is
      // reserved for a real empty trip or a week covered by the pantry.
      if (stats.missing) return {a:null,b:null,cost:null,rows,empty:!rows.length,...stats};
      let a = 0, b = 0;
      for (const row of rows) { a += row.a; b += row.b; }
      return {a,b,cost:a+b,rows,empty:!rows.length,...stats};
    }

    function allowed(state, id) {
      return !!cooking(state,id)
        && Object.keys(dishes[id][1]).every(k=>!items[k].extra || !catalog[state.store]?.[k]?.issue)
        && !state.excluded.some(k => Object.hasOwn(dishes[id][1], k));
    }
    function mealPool(state,slot) {
      // When there is no hob, also offer the compatible hot mains at lunch.
      return slot===1&&!devices(state).includes('stove')?[...pool[slot],9,12,15]:pool[slot];
    }
    function eligible(state,slot,expand=false) {
      const standard=mealPool(state,slot).filter(id=>allowed(state,id));
      return expand || standard.length<3 ? standard.concat(fallback[slot].filter(id=>allowed(state,id))) : standard;
    }
    function selection(state) {
      // Check each selected store separately. Never combine partial assortments.
      const stores=[...new Set([state.store,...state.shops])].filter(i=>state.shops.includes(i));
      let first;
      for(const store of stores) {
        const options=menus.map((_,j)=>state.counts.some(r=>r[j])?eligible({...state,store},j):null);
        const missing=menus.filter((_,j)=>options[j]?.length===0);
        const result={store,options,missing};
        if(!missing.length)return result;
        first??=result;
      }
      return first;
    }
    function unavailableMeals(state) { return selection(state).missing; }
    function choices(state, day, slot) {
      const sparse=!demo && availability[state.store]?.missing;
      return eligible(state,slot,sparse).filter(id =>
        (!sparse || Object.keys(dishes[id][1]).every(k=>!catalog[state.store][k].issue || state.home[k]>0)) &&
        !state.plan[day].some((n, j) => state.counts[day][j] && variant[n]===variant[id]));
    }

    // Keep the control basket intact for comparisons. If a family cannot buy it
    // in the chosen store, rebuild its week using only dated prices at that store.
    // Reserve missing ingredients from stock as we go, so the same apple cannot
    // cover two meals. Recheck the entire basket after rounding and before use.
    function pricedWeek(state, shop, seed) {
      const trial={...state,store:shop,plan:state.plan.map(day=>day.slice())};
      const stock={...trial.home}, used=new Map();
      const candidates=[0,1,2].map(j=>mealPool(trial,j).concat(fallback[j]).filter(id=>
        !!cooking(trial,id) && Object.keys(dishes[id][1]).every(k=>
          !trial.excluded.includes(k) && (!catalog[shop][k].issue || stock[k]>0))));
      for (let j=0;j<3;j++) {
        const slots=trial.counts.filter(r=>r[j]).length;
        if (candidates[j].length<Math.ceil(slots/3)) return null;
      }
      for (let i=0;i<7;i++) for (let j=0;j<3;j++) {
        const count=trial.counts[i][j];
        if (!count) continue;
        const options=candidates[j].filter(id => (used.get(variant[id])||0)<3 &&
          !trial.plan[i].some((n,k)=>k<j && trial.counts[i][k] && variant[n]===variant[id]) &&
          Object.entries(dishes[id][1]).every(([k,n])=>!catalog[shop][k].issue || stock[k]>=n*count));
        if (!options.length) return null;
        const rotation=rotationFor(i,j,seed,options.length);
        const score=id=>(used.get(variant[id])||0)*100 +
          (trial.style==='quick'?minutes[id]:trial.style==='simple'?Object.keys(dishes[id][1]).length:
            trial.style!=='variety'&&!seed&&trial.plan[i][j]===id?-1:0);
        const id=options.slice(rotation).concat(options.slice(0,rotation)).sort((a,b)=>score(a)-score(b))[0];
        trial.plan[i][j]=id;
        used.set(variant[id],(used.get(variant[id])||0)+1);
        for(const [k,n] of Object.entries(dishes[id][1])) if(catalog[shop][k].issue) stock[k]-=n*count;
      }
      return basket(trial).missing ? null : trial;
    }

    function cheaper(state, shop, slots) {
      const base = basket(state, shop);
      if (base.empty || base.missing) return null;
      let best = base.cost, change = null;
      for (let i = 0; i < 7; i++) for (const j of slots) {
        if (!state.counts[i][j]) continue;
        for (const meal of choices(state, i, j)) {
          if (state.plan.filter((d, n) => d[j] === meal && state.counts[n][j]).length >= 2) continue;
          if (availability[shop]?.missing && state.plan.filter((d,n)=>d.some((id,k)=>id===meal && state.counts[n][k])).length>=3) continue;
          const test = { ...state, plan: state.plan.slice() };
          test.plan[i] = state.plan[i].slice();
          test.plan[i][j] = meal;
          const q = basket(test, shop);
          if (!q.missing && q.cost < best) {
            best = q.cost;
            change = {i, j, meal, save: base.cost - best};
          }
        }
      }
      return change;
    }
    function pickDinner(state, shop = state.store) { return cheaper(state, shop, [2]); }

    // Equal servings within one trip can trade places without changing a
    // single product quantity, pack, price or delivery date.
    function spreadMeals({plan,counts}){
      for(let j=0;j<3;j++){
        const active=days.map((_,i)=>i).filter(i=>counts[i][j]);
        const conflict=(i,id)=>plan[i].some((n,s)=>s!==j && counts[i][s] && photos[n]===photos[id]);
        function penalty(){
          let score=0;
          for(let n=1;n<active.length;n++){
            const a=plan[active[n-1]][j],b=plan[active[n]][j];
            if(photos[a]===photos[b])score+=10;
            else if(sharesMeat(a,b))score++;
          }
          return score;
        }
        let score=penalty();
        for(const i of active)for(const k of active){
          if(!score || i>=k || (i<4)!==(k<4) || counts[i][j]!==counts[k][j])continue;
          const a=plan[i][j],b=plan[k][j];
          if(conflict(i,b)||conflict(k,a))continue;
          plan[i][j]=b; plan[k][j]=a;
          const next=penalty();
          if(next<score)score=next;
          else {plan[i][j]=a; plan[k][j]=b;}
        }
      }
    }

    function weekChanges(state) {
      const slots=[];
      const options=menus.map((_,j)=>eligible(state,j,true));
      const uses=new Map(), proteins=new Map();
      function record(id,delta){
        const key=variant[id];
        uses.set(key,(uses.get(key)||0)+delta);
        for(const meat of meats[id])proteins.set(meat,(proteins.get(meat)||0)+delta);
      }
      state.counts.forEach((row,i)=>row.forEach((count,j)=>{
        if(!count)return;
        slots.push({i,j,count,trip:i<4?0:1});
        const id=state.plan[i][j];
        record(id,1);
      }));
      const totals=need(state);
      const cache=new Map();
      function price(k,qty){
        const key=k+':'+qty[0]+':'+qty[1];
        if(!cache.has(key)){
          const r=line(k,qty,state.store,state);
          cache.set(key,r.missing?Infinity:r.a+r.b);
        }
        return cache.get(key);
      }
      function change(id,slot,sign){
        for(const [k,q] of portions[id]){
          totals[k]??=[0,0];
          totals[k][slot.trip]+=sign*slot.count*q;
        }
      }
      function preference(id){
        if(state.style==='quick')return minutes[id];
        if(state.style==='simple')return portions[id].length;
        return 0;
      }
      const used=id=>uses.get(variant[id])||0;
      const proteinLimit=Math.ceil(slots.length/4);
      function without(cost,slot,old){
        let subtotal=cost;
        for(const [k] of portions[old])subtotal-=price(k,totals[k]);
        change(old,slot,-1);
        for(const [k] of portions[old])subtotal+=price(k,totals[k]);
        return subtotal;
      }
      function replacing(subtotal,slot,id){
        let trial=subtotal;
        for(const [k,q] of portions[id]){
          const qty=totals[k]??=[0,0];
          trial-=price(k,qty);
          qty[slot.trip]+=slot.count*q;
          trial+=price(k,qty);
          qty[slot.trip]-=slot.count*q;
        }
        return trial;
      }
      function replace(slot,id){
        const old=state.plan[slot.i][slot.j];
        record(old,-1);
        record(id,1);
        change(old,slot,-1);
        change(id,slot,1);
        state.plan[slot.i][slot.j]=id;
      }
      return {slots,options,used,proteins,proteinLimit,preference,change,without,replacing,replace};
    }

    // The target applies to the actual grocery bill, not the sum of portions.
    // Reprice only the affected products, using the same two trips, discounts,
    // minimum quantities and pantry deductions as basket(). No extra packages.
    function fitBudget(state,previous) {
      const current=basket(state);
      const {low,high,cap}=budgetRange(state.limit);
      const distance=cost=>Math.max(0,low-cost,cost-high);
      if(current.missing || !current.cost || !distance(current.cost))return;

      const {slots,options,used,proteins,proteinLimit,preference,change,without,replacing,replace}=weekChanges(state);
      let cost=current.cost;
      // Seek distinct recipes first. Allow at most a second occurrence if
      // variety alone cannot reach the range. Never repeat within one day.
      for(const maxUses of [1,2]){
        const distinctPlan=maxUses===2 && cost<low ? state.plan.map(row=>row.slice()) : null;
        // A sparse store can need a second pass over the same slots as pack
        // rounding changes. Exhaust distinct options before allowing repeats.
        const steps=slots.length*(maxUses===1 && availability[state.store]?.missing ? 2 : 1);
        for(let step=0;step<steps;step++){
          const repair=!distance(cost);
          if(repair && !slots.some(({i,j})=>used(state.plan[i][j])>1))break;
          let best=null;
          for(const slot of slots){
            const {i,j}=slot,old=state.plan[i][j];
            if(repair && used(old)<2)continue;
            const subtotal=without(cost,slot,old);
            for(const id of options[j]){
              if(id===old || used(id)>=maxUses || state.plan[i].some((n,s)=>s!==j && state.counts[i][s] && photos[n]===photos[id]))continue;
              const trial=replacing(subtotal,slot,id);
              if(!Number.isFinite(trial) || (trial>cap && trial>=cost))continue;
              const gap=distance(trial);
              if(repair ? gap || used(id) : gap>=distance(cost) && !(cost>cap && trial<=cap))continue;
              const repeats=Number(used(id)>0)-Number(used(old)>1);
              const adjacent=[i-1,i+1].some(day=>state.counts[day]?.[j]&&photos[state.plan[day][j]]===photos[id]);
              // Prefer a change of protein and fresh choices on a redo. Keep
              // these penalties bounded so they cannot prevent a budget fit.
              const overuse=meats[id].some(k=>!meats[old].includes(k) && proteins.get(k)>=proteinLimit);
              const varietyCost=cap*(Number(overuse)+(previous.get(variant[id])||0))/10;
              const rank=[Number(trial>cap),Number(gap>0),gap+varietyCost,repeats,Number(adjacent),preference(id)-preference(old),
                Math.abs(2*trial-low-high)];
              if(!best || better(rank,best.rank))best={slot,id,cost:trial,rank};
            }
            change(old,slot,1);
          }
          if(!best)break;
          replace(best.slot,best.id);
          cost=best.cost;
        }
        // If even repeats cannot reach the target, keep the varied week.
        if(distinctPlan && cost<low)state.plan=distinctPlan;
      }
      spreadMeals(state);
    }

    // Count each recipe family once per active week. Break frequency
    // ties against the immediately preceding week. Never persist history.
    function monthHistory(weeks){
      const history=new Map();
      for(const [index,week] of weeks.entries()){
        const seen=new Set();
        week.plan.forEach((day,i)=>day.forEach((id,j)=>{
          if(week.counts[i][j])seen.add(variant[id]);
        }));
        for(const key of seen)history.set(key,(history.get(key)||0)+2+Number(index===weeks.length-1));
      }
      return history;
    }

    // Only the active meals of this quote count. Keep the first week and
    // never trade a valid budget or a distinct meal this week for novelty.
    function rotateRepeats(state,history){
      const current=basket(state);
      if(current.missing || !current.cost)return;
      const rankOf=id=>history.get(variant[id])||0;
      const {low,high,cap}=budgetRange(state.limit);
      const distance=cost=>Math.max(0,low-cost,cost-high);
      const {slots,options,used,proteins,proteinLimit,preference,change,without,replacing,replace}=weekChanges(state);
      const priority=slot=>rankOf(state.plan[slot.i][slot.j]);
      slots.sort((a,b)=>priority(b)-priority(a));
      let cost=current.cost;
      // A replacement may free up a pack for a previously blocked slot.
      for(let pass=0;pass<2;pass++)for(const slot of slots){
        const {i,j}=slot,old=state.plan[i][j];
        if(!rankOf(old))continue;
        const subtotal=without(cost,slot,old);
        let best=null;
        for(const id of options[j]){
          if(used(id) || rankOf(id)>=rankOf(old) || preference(id)>preference(old))continue;
          if(meats[id].some(k=>!meats[old].includes(k) && proteins.get(k)>=proteinLimit))continue;
          const trial=replacing(subtotal,slot,id);
          if(!Number.isFinite(trial) || trial>Math.max(cost,cap) || distance(trial)>distance(cost))continue;
          const adjacent=[i-1,i+1].some(d=>state.counts[d]?.[j] && sharesMeat(state.plan[d][j],id));
          const rank=[rankOf(id),preference(id),distance(trial),Number(adjacent),trial];
          if(!best || better(rank,best.rank))best={id,cost:trial,rank};
        }
        change(old,slot,1);
        if(best){
          replace(slot,best.id);
          cost=best.cost;
        }
      }
    }

    function generate(state, seed = 0, earlierWeeks = []) {
      if (!validDevices(devices(state))) throw Error('Выберите хотя бы один прибор для готовки.');
      if (!Array.isArray(state.counts) || state.counts.length !== 7
        || state.counts.some(r => !Array.isArray(r) || r.length !== 3 || r.some(n => !Number.isInteger(n) || n < 0 || n > 30))
        || !state.counts.some(r => r.some(Boolean))) throw Error('Выберите хотя бы один приём пищи и укажите число порций.');
      if (!Number.isFinite(state.limit) || state.limit < 0 || state.limit > 10000000) throw Error('Проверьте бюджет на неделю.');
      if (!Array.isArray(state.shops) || !state.shops.length || state.shops.length>stores.length ||
          new Set(state.shops).size!==state.shops.length ||
          state.shops.some(i=>!Number.isInteger(i) || i<0 || i>=stores.length)) throw Error('Выберите магазин для расчёта.');
      if (Object.entries(state.home).some(([k, n]) => !Object.hasOwn(items, k) || !Number.isInteger(n) || n < 0 || n > 10000000))
        throw Error('Проверьте количество продуктов дома.');
      const next = { ...state, home: {...state.home}, counts: state.counts.map(r => r.slice()),
        shops: state.shops.slice(), excluded: state.excluded.slice(), plan: week.map(d => d.slice()) };
      const selected=selection(next);
      if(selected.missing.length)throw Error('Для этих условий не хватает блюд ('+selected.missing.join(', ').toLowerCase()+'). Проверьте технику, исключения и расписание.');
      next.store=selected.store;
      const used = new Map();
      const history=monthHistory(earlierWeeks);
      // Preserve the usual priced fallback for incomplete shops and the
      // explicit time/ingredient preferences. All get the final swap pass.
      const rotateFirst=history.size && !availability[next.store].missing &&
        next.style!=='quick' && next.style!=='simple';
      const previous=new Map();
      if(rotateFirst){
        // Three prior weeks carry about the same weight as a manual redo.
        for(const [key,score] of history)previous.set(key,score/6);
      }
      if(seed)state.plan?.forEach((row,i)=>row.forEach((id,j)=>{
        if(next.counts[i][j])previous.set(variant[id],1);
      }));
      next.plan.forEach((day, i) => day.forEach((original, j) => {
        if (!next.counts[i][j]) return;
        const options=selected.options[j];
        let candidates = options.filter(id => !day.some((n, slot) => slot < j && next.counts[i][slot] && variant[id] === variant[n]));
        // A single appliance may have only one suitable meal for this slot.
        if (!candidates.length) candidates=options;
        const rotation = rotationFor(i,j,seed,candidates.length);
        const order = candidates.slice(rotation).concat(candidates.slice(0, rotation));
        const score = id => {
          const penalty=(used.get(variant[id])||0)*200 + (previous.get(variant[id])||0)*100;
          if (next.style === 'quick') return penalty + minutes[id];
          if (next.style === 'simple') return penalty + portions[id].length;
          return penalty - (!seed && (i+cycle)%2===0 && next.style==='any' && id===original ? 1 : 0);
        };
        day[j] = order.sort((a, b) => score(a) - score(b))[0];
        const key=variant[day[j]];
        used.set(key,(used.get(key)||0)+1);
      }));
      // A missing price is never treated as a saving.
      if (!demo && basket(next).missing) {
        const replacement=pricedWeek(next,next.store,seed);
        if (replacement) next.plan=replacement.plan;
      }
      if (next.shops.length>1 && basket(next).missing) {
        // Checkout regenerates from the displayed store. Rebuild under exactly
        // those conditions, even when it could price the previous store's menu.
        // A single-store call cannot enter this branch again.
        const alternatives=next.shops.filter(i=>i!==next.store);
        const complete=alternatives.filter(i=>!basket(next,i).missing);
        for(const store of new Set([...complete,...alternatives])) {
          const request={...state,store,shops:[store]};
          if(unavailableMeals(request).length)continue;
          const trial=generate(request,seed,earlierWeeks);
          if(!basket(trial).missing)return {...trial,shops:next.shops};
        }
      }
      fitBudget(next,previous);
      if(history.size){
        // A tight budget can force the solver to repeat meals. Keep the
        // normal week if it meets more of the family's constraints.
        if(rotateFirst){
          const {low,high,cap}=budgetRange(state.limit);
          const quality=week=>{
            const {cost,missing}=basket(week);
            const ids=week.plan.flatMap((day,i)=>day.filter((_,j)=>week.counts[i][j]));
            const repeats=ids.length-new Set(ids.map(id=>variant[id])).size;
            return [Number(missing),Number(cost>cap),Math.max(0,cost-cap),repeats,Math.max(0,low-cost,cost-high)];
          };
          const score=quality(next);
          if(score.some(Boolean)){
            const regular=generate(state,seed);
            if(better(quality(regular),score))next.plan=regular.plan;
          }
        }
        rotateRepeats(next,history);
      }
      return next;
    }

    // The initial recommendation may use another selected store. Repricing a
    // manual store choice and validating checkout always use generate() for
    // that store, so they cannot silently switch it back.
    function recommend(state,seed=0){
      let best=generate(state,seed);
      const {low,high,cap}=budgetRange(state.limit);
      function rank(plan){
        const {cost,missing}=basket(plan);
        return missing?[2,Infinity]:[Number(cost>cap),Math.max(0,low-cost,cost-high)];
      }
      let score=rank(best);
      if(score[0]===2 || basket(best).cost===0)return best;
      for(const store of state.shops){
        if(!score[1])break;
        if(store===best.store)continue;
        const request={...state,store,shops:[store]};
        if(unavailableMeals(request).length)continue;
        const trial=generate(request,seed), nextScore=rank(trial);
        if(better(nextScore,score)){
          best={...trial,shops:state.shops.slice()};
          score=nextScore;
        }
      }
      return best;
    }

    // Attribute each purchased product to the meals that use it, including
    // pack rounding, discounts and pantry deductions. Cumulative rounding keeps
    // the sum of all 21 cells equal to the full basket down to the last kopeck.
    function mealShares(state, shop = state.store, b = basket(state, shop)) {
      if (b.missing) return null;
      const result = week.map(() => [0, 0, 0]);
      for (const row of b.rows) {
        let units = 0, previous = 0;
        state.plan.forEach((day, i) => day.forEach((id, j) => {
          const n = state.counts[i][j];
          if (!n) return;
          const amount = dishes[id][1][row.k];
          if (!amount) return;
          units += amount * n;
          const cumulative = Math.round((row.a + row.b) * units / row.required);
          result[i][j] += cumulative - previous;
          previous = cumulative;
        }));
      }
      return result;
    }

    return Object.freeze({ staleDates, priceWarning, suitable:(id,j)=>pool[j].includes(id)||fallback[j].includes(id), offer:(shop,key)=>catalog[shop]?.[key], equipment, devices, validDevices, toggleDevice, cooking, stockUnit, fresh, need, basket, mealShares, pickDinner, choices, generate, recommend, unavailableMeals, budgetRange, days, menus, stores, info, withPrices });
  }

  globalThis.FamilyMenuEngine = withPrices();
})();
