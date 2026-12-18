// Calculation shared by the Telegram and MAX Mini Apps. No network or personal data.
(() => {
  const { items, dishes, week, minutes, stores } = globalThis.FamilyMenuData;
  const menus = ['Завтрак', 'Обед', 'Ужин'];
  const days = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const pool = [[0, 1, 2, 3, 4, 16, 17], [5, 6, 7, 8, 10, 11, 13, 14, 17, 18, 19, 20], [8, 9, 10, 11, 12, 13, 14, 15, 17, 18, 19, 20]];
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
  function normalize(item, raw, snapshot, today, demo) {
    if (!raw || typeof raw!=='object') return {issue:'unavailable'};
    const label = typeof raw.label==='string' ? raw.label.trim().slice(0,200) : '';
    const day = raw.age ? timeForDay(raw.age) : snapshot;
    const size = Number.isSafeInteger(raw.size) && raw.size>=0 && raw.size<=10000000 &&
      (raw.size!==0 || item.unit==='г') ? raw.size : null;
    const pack = {label, size, u:sourceURL(raw.u), age:demo ? raw.age : dayLabel(day), cost:validCost(raw.cost) ? raw.cost : null};
    if (Number.isFinite(raw.min) && raw.min>0 && validCost(raw.rate)) {
      pack.min=raw.min; pack.rate=raw.rate;
    }
    if (size===0 && Number.isSafeInteger(raw.minQty) && raw.minQty>0 && raw.minQty<=10000000) pack.minQty=raw.minQty;
    const issue = !pack.u || !label ? 'source' : !pack.cost ? 'price' :
      !demo && (day===null || day>today) ? 'date' : !demo && today-day>7 ? 'stale' : size===null ? 'size' : null;
    return {pack:Object.freeze(pack), issue};
  }
  function coverage(required, found, stale) {
    const status = found===required ? 'complete' : found>0 ? 'partial' : stale>0 ? 'stale' : 'unavailable';
    return { required, found, stale, status, missing:found!==required };
  }

  // Snapshot normalization belongs to one mount. Never mix live prices with
  // offline fixtures or retain references to an incoming payload.
  function withPrices(prices, now = Date.now()) {
    const demo = prices===undefined;
    const asOf = typeof prices?.asOf==='string' ? Date.parse(prices.asOf) : NaN;
    const snapshot = demo ? timeForDay('18.12.2026') : Number.isFinite(asOf) ? moscowDay(asOf) : null;
    const today = moscowDay(now);
    const catalog = stores.map((name,i)=>{
      const store = prices?.stores?.[i];
      const available = store?.name===name ? store.items : null;
      return Object.fromEntries(Object.entries(items).map(([k,item])=>
        [k,normalize(item, demo ? item.s[i] : available?.[k],snapshot,today,demo)]));
    });
    const availability = catalog.map(store=>{
      const values = Object.values(store);
      return coverage(values.length,values.filter(row=>!row.issue).length,values.filter(row=>row.issue==='stale').length);
    });
    const info = { demo, date:dayLabel(snapshot), region:typeof prices?.region==='string'?prices.region.slice(0,100):'', availability };

    function line(k, qty, shop, state) {
      const item = items[k], {pack, issue} = catalog[shop]?.[k] || {issue:'unavailable'};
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
      return {k, pack, used, required, remaining, first, next, missing, issue:missing ? reason || 'price' : null,
        a, b, excess: (first+next) * (size || 1) - remaining};
    }

    function basket(state, shop = state.store) {
      const groups = need(state);
      const rows = Object.keys(items).filter(k => groups[k]).map(k => line(k, groups[k], shop, state));
      const buy = rows.filter(r=>r.remaining>0);
      const stats = coverage(buy.length,buy.filter(r=>!r.missing).length,buy.filter(r=>r.issue==='stale').length);
      // A missing price is unknown, even when other lines are priced. Zero is
      // reserved for a real empty trip or a week covered by the pantry.
      if (stats.missing) return {a:null,b:null,cost:null,rows,empty:!rows.length,...stats};
      let a = 0, b = 0;
      for (const row of rows) { a += row.a; b += row.b; }
      return {a,b,cost:a+b,rows,empty:!rows.length,...stats};
    }

    function allowed(state, id) {
      return !(state.noOven && (id === 9 || id === 15))
        && !state.excluded.some(k => Object.hasOwn(dishes[id][1], k));
    }
    function choices(state, day, slot) {
      return pool[slot].filter(id => allowed(state, id) && !state.plan[day].some((n, j) => state.counts[day][j] && n === id));
    }

    function cheaper(state, shop, slots) {
      const base = basket(state, shop);
      if (base.empty || base.missing) return null;
      let best = base.cost, change = null;
      for (let i = 0; i < 7; i++) for (const j of slots) {
        if (!state.counts[i][j]) continue;
        for (const meal of choices(state, i, j)) {
          if (state.plan.filter((d, n) => d[j] === meal && state.counts[n][j]).length >= 2) continue;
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

    function generate(state, seed = 0) {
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
      if (!next.shops.includes(next.store)) next.store = next.shops[0];
      const used = new Map();
      next.plan.forEach((day, i) => day.forEach((original, j) => {
        if (!next.counts[i][j]) return;
        const candidates = pool[j].filter(id => allowed(next, id)
          && !day.some((n, slot) => slot < j && next.counts[i][slot] && id === n));
        if (!candidates.length) throw Error('Для выбранных условий не хватает блюд. Измените набор приёмов пищи или исключения.');
        const rotation = (i + j + Math.abs(Math.trunc(seed))) % candidates.length;
        const order = candidates.slice(rotation).concat(candidates.slice(0, rotation));
        const score = id => {
          const times = used.get(id) || 0;
          if (next.style === 'quick') return minutes[id] + times * 12;
          if (next.style === 'simple') return Object.keys(dishes[id][1]).length * 5 + times * 9;
          if (next.style === 'variety') return times * 10;
          return times * 10 - (!seed && id === original ? 40 : 0);
        };
        day[j] = order.sort((a, b) => score(a) - score(b))[0];
        used.set(day[j], (used.get(day[j]) || 0) + 1);
      }));
      // Compare complete baskets, including pack sizes and per-trip discounts.
      // Keep an over-budget result visible when no further single swap improves it.
      if (basket(next).missing) {
        const complete = next.shops.find(i=>!basket(next,i).missing);
        if (complete!==undefined) next.store=complete;
      }
      const limit = Math.round(next.limit * 100);
      for (let n = 0; n < 21; n++) {
        const total = basket(next);
        if (total.missing || total.cost <= limit) break;
        const change = cheaper(next, next.store, [2, 1, 0]);
        if (!change) break;
        next.plan[change.i][change.j] = change.meal;
      }
      return next;
    }

    // Attribute each purchased product to the meals that use it, including
    // pack rounding, discounts and pantry deductions. Cumulative rounding keeps
    // the sum of all 21 cells equal to the full basket down to the last kopeck.
    function mealShares(state, shop = state.store) {
      const b = basket(state, shop);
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

    return Object.freeze({ fresh, need, basket, mealShares, pickDinner, choices, generate, days, menus, stores, info, withPrices });
  }

  globalThis.FamilyMenuEngine = withPrices();
})();
