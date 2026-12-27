import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { buildMiniAppDocument } from '../src/web-document.js';

const source = name => fs.readFileSync(new URL('../public/'+name,import.meta.url),'utf8');

test('both Mini Apps ship the family planner in the existing menu, before the workspace loads', () => {
  for (const botPlatform of ['telegram','max']) {
    const html = buildMiniAppDocument(path.resolve('public'), { botPlatform }).bytes.toString();
    const parts = ['globalThis.FamilyMenuData =', 'globalThis.FamilyMenuEngine =', 'window.FamilyMenuAnalytics =', 'window.FamilyMenu =', 'window.FamilyMenu.mount('];
    let last = -1;
    for (const part of parts) {
      const current = html.indexOf(part);
      assert.ok(current > last, part);
      last = current;
    }
  }
  const context = {window:{}};
  vm.runInNewContext(source('review/recime-20261109/meal-plan-view.js'),context);
  for (const entries of [[],[{kind:'note',date:'2026-12-21',note:'Пример',id:'1'}]]) {
    const html = context.window.MealPlanReference.render({days:[{key:'2026-12-21'}], entries});
    for (const name of ['plan-add','plan-magic','family-menu']) assert.match(html,new RegExp('data-review="'+name+'"'));
    assert.equal(html.match(/data-review="family-menu"/g).length,1);
  }
  assert.doesNotMatch(source('index.html'),/family-menu/);
});

// Drive the shipped event handlers without a platform token or a DOM dependency.
function ui({ platform='telegram', id=12, storage=new Map(), prices, access, unified, now, scrollTo=()=>{} }={}) {
  const events=[], handlers={}, controls={}, back={};
  const empty = {focus(){},scrollIntoView(){},closest(){return this;},setAttribute(){}};
  const main={
    dataset:{}, innerHTML:'', classList:{toggle(){}},
    addEventListener(name,fn){handlers[name]=fn;}, removeEventListener(name){delete handlers[name];},
    contains:()=>true, querySelectorAll:()=>[], querySelector:s=>controls[s]??={...empty}
  };
  const ctx=vm.createContext({
    document:{addEventListener(){},removeEventListener(){}},
    scrollTo, scrollY:0, URL,
    ...(now?{Date:class extends Date {static now(){return now;}}}:{}),
    RecipePlatform:{sdk:{BackButton:{
      show(){back.visible=true;},hide(){back.visible=false;},
      onClick(fn){back.fn=fn;},offClick(fn){assert.equal(back.fn,fn);back.fn=null;}
    }}},
    sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},
    FamilyMenuAnalytics:{
      start(kind){events.push([kind,'started']);return kind;},
      end(kind,outcome){events.push([kind,outcome]);},
      visible(kind,el){assert.ok(el);events.push([kind,'visible']);}
    }
  });
  ctx.window=ctx;
  for (const name of ['family-menu-data.js','family-menu-engine.js','family-savings.js','family-menu-options.js','family-store-marks.js','family-menu.js']) vm.runInContext(source(name),ctx);
  const destroy=ctx.FamilyMenu.mount(main,{me:{platform,id},prices,access,unified,esc:String,num:(n,forms)=>n+' '+forms[0],ico:()=>'',leave:()=>events.push(['left'])});
  const click=(fm,props={})=>handlers.click({target:{closest:()=>({dataset:{fm,...props}})}});
  const advance=n=>{for(let i=0;i<n;i++)click('next');};
  const read=()=>JSON.parse(storage.get('family-menu:1:'+platform+':'+id));
  const input=(props)=>handlers.input({target:{dataset:{},checkValidity:()=>true,...props}});
  return {main,events,click,advance,input,back,destroy,controls,storage,read};
}

test('Telegram and MAX allow an estimate and checkout with all 21 Samokat prices older than seven days',()=>{
  const now=Date.parse('2026-12-26T00:00:00+03:00');
  const prices=JSON.parse(fs.readFileSync(new URL('../src/family-web/moscow-20261218.json',import.meta.url)));
  let quote;
  for(const platform of ['telegram','max']){
    const unified={page:'setup',canPlan:false,priceRub:200,week:Date.UTC(2026,11,28),count:0,
      drawn(){},share(){},day:()=>'',extra:()=>'',estimate:{},testQuote:true};
    const a=ui({platform,prices,now,unified});
    for(const i of [0,1,12])a.click('shop',{i:String(i)});
    a.advance(7);
    assert.ok(a.main.innerHTML.includes('Итог ориентировочный. Есть устаревшие цены от 18.12.2026'));
    assert.ok(a.main.innerHTML.includes('data-fm="pay"'));
    const order=unified.estimate.purchase;
    assert.equal(order.state.store,12);
    assert.equal(order.basketCost,540900);
    assert.equal(order.quote.length,4);
    assert.equal(JSON.stringify(order.quote),quote??=JSON.stringify(order.quote));
    assert.deepEqual(a.events.slice(-2),[['estimate','visible'],['offer','visible']]);
    a.destroy();
  }
});

test('both calendars calculate four weeks inside the app, before a purchase, keeping personal entries intact',async()=>{
  const {moscowDate}=await import('../src/family-price-parser.js');
  const prices=JSON.parse(fs.readFileSync(new URL('../src/family-web/moscow-20261218.json',import.meta.url),'utf8'));
  prices.asOf=new Date().toISOString();
  for(const s of prices.stores)for(const item of Object.values(s.items))item.age=moscowDate();
  for(const platform of ['telegram','max']){
    const unified={page:'week',canPlan:false,priceRub:200,week:Date.UTC(2026,11,21),count:1,drawn(){},share(){},
      day:()=>'<p>Своя запись</p>',extra:()=>'<p>Свои покупки</p>',save(){assert.fail('unpaid generation');}};
    unified.estimate={};
    const a=ui({platform,unified,prices});
    assert.match(a.main.innerHTML,/Своя запись/);
    a.click('groceries');
    assert.match(a.main.innerHTML,/Свои покупки/);
    a.click('back');a.click('edit');
    assert.match(a.main.innerHTML,/Где покупаешь продукты/);
    assert.doesNotMatch(a.main.innerHTML,/на сайте|data-fm="pay"/);
    a.advance(1);a.click('subtract',{field:'kids'});a.advance(2);
    a.click('limit',{i:'4000'});a.advance(3);
    assert.match(a.main.innerHTML,/Рассчитать бесплатно/);
    a.advance(1);
    assert.match(a.main.innerHTML,/За 4 недели/);
    assert.match(a.main.innerHTML,/200 ₽ за 30 дней/);
    assert.ok(a.main.innerHTML.includes('mailto:support@dishfinder.ru'));
    assert.ok(a.main.innerHTML.includes('https://dishfinder.ru/help'));
    assert.doesNotMatch(a.main.innerHTML,/на сайте|демонстрация|data-fm="recipe"/);
    const purchase=unified.estimate.purchase;
    assert.equal(purchase.quote.length,4);assert.equal(purchase.kids,0);assert.equal(purchase.state.limit,4000);
    assert.deepEqual(a.events.slice(-2),[['estimate','visible'],['offer','visible']]);
    a.click('done');assert.match(a.main.innerHTML,/Своя запись/);
    a.click('edit');assert.match(a.main.innerHTML,/За 4 недели/);
    a.click('revise');a.advance(3);assert.match(a.main.innerHTML,/value="4000"/);
    a.click('cancel');assert.match(a.main.innerHTML,/Своя запись/);
    a.destroy();
    const b=ui({platform,unified:{...unified,page:'setup',cameFromProfile:true}});
    b.click('back');assert.deepEqual(b.events.at(-1),['left']);b.destroy();
    const c=ui({platform,prices:null,unified:{...unified,estimate:{},page:'setup',cameFromProfile:true}});
    c.advance(7);assert.match(c.main.innerHTML,/Обновить цены/);
    assert.doesNotMatch(c.main.innerHTML,/data-fm="pay"|Рассчитать на сайте/);
    assert.deepEqual(c.events.at(-1),['estimate','error']);c.destroy();
  }
});

test('only entering groceries resets scroll, including after a workspace refresh in Telegram and MAX',()=>{
  for(const platform of ['telegram','max']){
    const unified={page:'groceries',week:Date.UTC(2026,11,28),count:1,drawn(){},share(){},
      extra:()=>'<p>Свои покупки</p>',day:()=>''};
    let position=1800;
    const scrollTo=(_,y)=>{position=y;};
    for(const opening of [false,true]){
      const app=ui({platform,unified:{...unified,opening},scrollTo});
      assert.equal(app.main.dataset.page,'groceries');
      assert.equal(position,opening?0:1800);
      app.destroy();
    }
  }
});

test('one menu joins the same week, personal entries and groceries across reopens',()=>{
  let saved;
  const unified={page:'week',week:Date.UTC(2026,11,21),count:1,drawn(){},share(){},
    day:date=>date.getUTCDay()===1?'<p>Своя запись</p>':'',extra:()=>'<p>Свои покупки</p>',
    save:value=>{saved=structuredClone(value);}};
  const a=ui({unified});
  assert.match(a.main.innerHTML,/Составить меню на неделю/);
  assert.match(a.main.innerHTML,/Своя запись/);
  assert.equal(a.main.innerHTML.match(/data-review="plan-add" data-date=/g).length,7);
  a.click('edit');a.advance(7);
  assert.equal(saved.week,unified.week);
  assert.match(a.main.innerHTML,/Своя запись/);
  a.click('groceries');
  assert.match(a.main.innerHTML,/Свои покупки/);
  const key=a.main.innerHTML.match(/data-fm="check" data-key="([^"]+)"/)[1];
  a.click('check',{key});assert.deepEqual(saved.checked,[key]);
  a.destroy();
  const b=ui({unified:{...unified,page:'groceries',value:saved,opening:true}});
  assert.match(b.main.innerHTML,/data-fm="check" data-key="[^"]+" aria-pressed="true"/);
  b.click('back');assert.match(b.main.innerHTML,/Своя запись/);
  b.destroy();
});

test('all 13 networks are selectable, while a failed feed keeps the menu, swaps and list usable without demo totals', () => {
  const a=ui({prices:null});
  assert.equal(a.main.innerHTML.match(/data-fm="shop"/g).length,13);
  assert.match(a.main.innerHTML,/Выбрано 2 из 13/);
  assert.match(a.main.innerHTML,/цены недоступны/i);
  assert.doesNotMatch(a.main.innerHTML,/18\.12\.2026/);
  a.click('all-shops');
  assert.match(a.main.innerHTML,/Выбрано 13 из 13/);
  a.click('all-shops');a.advance(1);
  assert.match(a.controls['[role="alert"]'].textContent,/хотя бы один магазин/);
  a.click('all-shops');a.advance(7);
  assert.deepEqual(a.read().state.shops,Array.from({length:13},(_,i)=>i));
  assert.equal(a.main.innerHTML.match(/data-fm="store"/g).length,13);
  assert.match(a.main.innerHTML,/Нет итога/);
  const plan=a.read().state.plan;
  assert.match(a.main.innerHTML,/7 завтраков · 7 обедов · 7 ужинов/);
  assert.equal(new Set(plan.flat()).size,21);
  assert.ok(a.main.innerHTML.includes('21 разное блюдо'));
  a.click('store',{i:'12'});
  assert.equal(a.read().state.store,12);
  a.click('store',{i:'13'});
  assert.equal(a.read().state.store,12);
  assert.deepEqual(a.read().state.plan,plan);
  a.click('swap',{day:'1',i:'2'});
  assert.match(a.main.innerHTML,/без сравнения цен/);
  a.back.fn();
  a.click('budget');
  assert.doesNotMatch(a.main.innerHTML,/Расходы по дням|data-fm="cheaper"/);
  a.click('groceries');
  assert.match(a.main.innerHTML,/data-fm="check"/);
  assert.doesNotMatch(a.main.innerHTML,/0,00 ₽|href="https:|18\.12\.2026/);
  a.destroy();
  const restored=ui({prices:null,storage:a.storage});
  assert.equal(restored.read().state.store,12);
  assert.equal(restored.main.dataset.page,'week');
  restored.destroy();
});

test('general catalog prices are marked before selection and in the week, budget and shopping list',()=>{
  const prices={asOf:new Date().toISOString(),region:'Москва',stores:[]};
  const age=new Date().toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'});
  prices.stores[9]={name:'ВкусВилл',items:{w:{size:0,cost:9800,general:true,label:'Морковь',u:'https://vkusvill.ru/goods/carrot/',age}}};
  const a=ui({prices});
  assert.match(a.main.innerHTML,/Общие цены/);
  assert.doesNotMatch(a.main.innerHTML,/1\/21|\d+ из \d+ цен/);
  a.click('shop',{i:'0'});a.click('shop',{i:'1'});a.click('shop',{i:'9'});a.advance(7);
  assert.match(a.main.innerHTML,/Регион и наличие не подтверждены/);
  a.click('budget');
  assert.match(a.main.innerHTML,/Регион и наличие не подтверждены/);
  a.click('groceries');
  assert.match(a.main.innerHTML,/Регион и наличие не подтверждены/);
  a.destroy();
});

test('shopping warns with the actual outdated date without links or dates for fresh items', () => {
  const age=new Date().toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'});
  const prices={asOf:new Date().toISOString(),region:'Москва',stores:[]};
  const pack={label:'Хлопья 400 г',size:400,cost:2699,u:'https://shop.example/oats',age};
  prices.stores[12]={name:'Самокат',items:{o:pack,
    m:{...pack,label:'Молоко неизвестный объём',size:null},
    s:{...pack,label:'Творог',age:'01.01.2000'},
    e:{...pack,label:'Яйца',u:'javascript:alert(1)'}}};
  const a=ui({prices});
  a.click('shop',{i:'0'});a.click('shop',{i:'1'});a.click('shop',{i:'12'});
  a.advance(7);
  assert.deepEqual(a.read().state.shops,[12]);
  a.click('groceries');
  assert.match(a.main.innerHTML,/Хлопья 400 г/);
  assert.match(a.main.innerHTML,/26,99 ₽/);
  const details=a.main.innerHTML.match(/<div class="fm-line-detail">[\s\S]*?<\/div>/g);
  assert.ok(details?.length);
  assert.doesNotMatch(details.join(''),/\d\d\.\d\d\.\d{4}/);
  assert.doesNotMatch(a.main.innerHTML,/shop\.example|href=/);
  assert.match(a.main.innerHTML,/Неизвестна фасовка/);
  assert.match(a.main.innerHTML,/Цена устарела · 01\.01\.2000/);
  assert.doesNotMatch(a.main.innerHTML,/javascript:|5ka\.ru|perekrestok\.ru/);
  a.destroy();
});

test('family setup can skip and restore days, switch meals and synchronize the budget controls', () => {
  const a=ui();
  a.advance(1);
  a.click('subtract',{field:'kids'});a.click('add',{field:'kids'});a.advance(1);
  a.click('cook-day',{i:'5'});
  a.click('lunch');
  a.click('cook-day',{i:'2'});a.click('cook-day',{i:'2'});
  a.click('meal-toggle',{i:'0'});
  a.click('add',{field:'meal-2'});
  a.advance(1);
  a.input({id:'fm-budget-range',valueAsNumber:7300});
  assert.doesNotMatch(a.main.innerHTML,/ориентир|90–95/i);
  assert.equal(a.controls['#fm-limit'].value,7300);
  a.input({id:'fm-limit',valueAsNumber:4800});
  assert.equal(a.controls['#fm-budget-range'].value,4800);
  a.advance(4);
  const {state,kids}=a.read();
  assert.equal(kids,1);
  assert.equal(state.limit,4800);
  assert.deepEqual(state.counts[2],[0,0,4]);
  assert.deepEqual(state.counts[5],[0,0,0]);
  assert.deepEqual(state.counts[6],[0,3,4]);
  a.destroy();
});

test('family form rejects missing shops, empty schedule and invalid budget, then respects exceptions and pantry', () => {
  const a=ui();
  a.click('shop',{i:'0'});a.click('shop',{i:'1'});a.advance(1);
  assert.match(a.controls['[role="alert"]'].textContent,/магазин/);
  a.click('shop',{i:'1'});a.advance(1);a.click('add',{field:'kids'});a.advance(1);
  for(const field of ['meal-0','meal-1','meal-2'])for(let i=0;i<4;i++)a.click('subtract',{field});
  a.advance(1);
  assert.match(a.controls['[role="alert"]'].textContent,/приём пищи/);
  a.click('add',{field:'meal-2'});a.advance(1);
  a.input({id:'fm-limit',valueAsNumber:0});a.advance(1);
  assert.match(a.controls['[role="alert"]'].textContent,/Укажи сумму/);
  a.input({id:'fm-limit',valueAsNumber:7000});a.advance(1);
  a.click('device',{key:'oven'});a.advance(1);a.click('avoid',{key:'c'});a.advance(1);
  a.input({dataset:{stock:'r'},value:'500',valueAsNumber:500});a.advance(1);
  assert.equal(a.main.dataset.page,'week');
  const {state}=a.read();
  assert.deepEqual(state.shops,[1]);assert.equal(state.store,1);
  assert.deepEqual(state.home,{r:500});assert.equal(state.noOven,true);
  assert.deepEqual(state.excluded,['c']);assert.equal(state.limit,7000);
  assert.ok(state.counts.every(row=>String(row)==='0,0,1'));
  assert.ok(state.plan.every(row=>![8,9,10,13,15].includes(row[2])));
  assert.doesNotMatch(a.main.innerHTML,/data-fm="offer"/);
  assert.ok(a.events.some(([kind,outcome])=>kind==='plan'&&outcome==='visible'));
  a.destroy();
});

test('swaps affect both baskets, undo restores the week and checks stay scoped by user, platform and store', () => {
  const a=ui();
  a.advance(7);
  const before=a.read();
  a.click('swap',{i:'2'});a.back.fn();
  assert.ok(a.events.some(([kind,outcome])=>kind==='swap'&&outcome==='cancelled'));
  assert.deepEqual(a.read(),before);
  a.click('recipe',{i:'2'});assert.match(a.main.innerHTML,/Ингредиенты/);
  a.click('swap');a.click('target',{i:'8'});
  const preview=a.controls['.fm-preview'].innerHTML;
  assert.match(preview,/Пятёрочка/);assert.match(preview,/Перекрёсток/);
  assert.deepEqual(a.read(),before);
  a.click('confirm');assert.equal(a.read().state.plan[0][2],8);
  a.click('undo');assert.deepEqual(a.read(),before);
  a.click('groceries');
  const key=a.main.innerHTML.match(/data-fm="check" data-key="([^"]+)"/)[1];
  a.click('check',{key});assert.deepEqual(a.read().checked,[key]);
  a.click('store',{i:'1'});assert.doesNotMatch(a.main.innerHTML,/data-fm="check" data-key="[^"]+" aria-pressed="true"/);
  a.click('store',{i:'0'});a.click('offer');assert.match(a.main.innerHTML,/200 ₽/);
  assert.doesNotMatch(a.main.innerHTML,/data-fm="(checkout|pay)"/);
  a.back.fn();assert.equal(a.main.dataset.page,'groceries');a.destroy();
  assert.equal(a.back.visible,false);assert.equal(a.back.fn,null);
  for(const props of [{platform:'max'},{id:13}]) {
    const other=ui({...props,storage:a.storage});
    assert.equal(other.main.dataset.page,'setup');other.destroy();
    assert.ok(other.events.some(([kind,outcome])=>kind==='plan'&&outcome==='cancelled'));
  }
  const reopened=ui({storage:a.storage});
  assert.equal(reopened.main.dataset.page,'week');
  reopened.click('groceries');
  assert.match(reopened.main.innerHTML,/data-fm="check" data-key="[^"]+" aria-pressed="true"/);
  reopened.destroy();
});

test('week feed, day-specific swap, recipe sections and budget navigation preserve the right plan', () => {
  const a=ui();
  a.advance(7);
  const before=a.read();
  assert.equal(a.main.innerHTML.match(/class="fm-day-group"/g).length,7);
  assert.equal(a.main.innerHTML.match(/data-fm="recipe"/g).length,21);
  a.click('recipe',{day:'1',i:'2'});
  assert.equal(before.state.plan[1][2],140);
  assert.match(a.main.innerHTML,/Голубцы с гречкой и морковью/);
  a.click('instructions');
  assert.match(a.main.innerHTML,/fm-guide/);
  assert.ok(a.events.some(([kind,outcome])=>kind==='instructions' && outcome==='visible'));
  a.click('ingredients');
  assert.match(a.main.innerHTML,/fm-ingredients/);
  a.back.fn();
  a.click('swap',{day:'1',i:'2'});
  assert.match(a.main.innerHTML,/loading="lazy"/);
  a.click('target',{i:'8'});a.click('confirm');
  assert.equal(a.read().state.plan[1][2],8);
  assert.deepEqual(a.read().state.plan[0],before.state.plan[0]);
  a.click('undo');
  a.click('budget');
  assert.match(a.main.innerHTML,/Расходы по дням/);
  assert.ok(a.events.some(([kind,outcome])=>kind==='budget' && outcome==='visible'));
  a.click('groceries');a.click('edit');a.click('cancel');
  assert.equal(a.main.dataset.page,'groceries');
  a.click('week');
  assert.equal(a.main.dataset.page,'week');
  assert.deepEqual(a.read(),before);
  a.destroy();
});

test('an impossible edit keeps the prior plan, and native back cancels an unfinished setup', () => {
  const a=ui({platform:'max'});
  assert.equal(a.back.visible,true);
  a.advance(7);const before=a.read();
  a.click('edit');a.advance(5);
  // Exclude the ingredients of reserve breakfasts too, including potatoes and cabbage.
  for (const key of ['o','m','e','s','r','g','p','k']) a.click('avoid',{key});
  a.advance(2);
  assert.equal(a.main.dataset.page,'setup');
  assert.match(a.controls['[role="alert"]'].textContent,/не хватает блюд/);
  assert.deepEqual(a.read(),before);
  assert.ok(a.events.some(([kind,outcome])=>kind==='generate'&&outcome==='error'));
  for(let i=0;i<7;i++)a.back.fn();
  assert.equal(a.main.dataset.page,'week');assert.deepEqual(a.read(),before);
  a.destroy();
});

test('paid weeks and store groups in Telegram and MAX persist per-order checks and drafts',async()=>{
  await import('../public/family-menu-data.js');
  await import('../public/family-menu-engine.js');
  await import('../public/family-savings.js');
  const prices=JSON.parse(fs.readFileSync(new URL('../src/family-web/moscow-20261218.json',import.meta.url),'utf8'));
  const S=FamilySavings(prices,Date.parse(prices.asOf));
  const order={...S.engine.fresh(),store:6,shops:[6,7]};
  const r=S.calculate(order);
  const payload={state:{...r.weeks[0].plan,shops:order.shops},adults:2,kids:1,bundle:S.pack(r)};
  const access={id:'isolated',expiresAt:new Date(Date.now()+30*86400000).toISOString(),payload};
  for(const platform of ['telegram','max']){
    const storage=new Map();
    const a=ui({platform,storage,prices,access});
    assert.ok(a.main.innerHTML.includes('mailto:support@dishfinder.ru'));
    assert.ok(a.main.innerHTML.includes('https://dishfinder.ru/help'));
    assert.equal(a.main.innerHTML.match(/data-fm="paid-week"/g).length,4);
    a.click('groceries');
    const key=a.main.innerHTML.match(/data-fm="check"[^>]+data-key="([^"]+)"/)[1];
    a.click('check',{key});
    for(const i of [1,2,3]){
      a.click('paid-week',{i:String(i)});
      assert.match(a.main.innerHTML,/fm-aisle/);
      assert(a.main.innerHTML.includes((r.weeks[i].chosen.cost/100).toLocaleString('ru-RU',{minimumFractionDigits:2})));
    }
    a.destroy();
    const b=ui({platform,storage,prices,access});
    b.click('paid-week',{i:'0'});b.click('groceries');
    assert(b.main.innerHTML.includes('data-key="'+key+'" aria-pressed="true"'));
    b.destroy();
  }
});
