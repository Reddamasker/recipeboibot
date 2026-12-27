import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import prices from '../src/family-web/moscow-20261218.json' with {type:'json'};
import {withExtraPrices} from '../src/family-prices.js';
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';
import '../public/family-menu-options.js';
import '../public/family-savings.js';

const E=FamilyMenuEngine.withPrices(prices,Date.parse(prices.asOf));
const source=readFileSync(new URL('../src/family-web/quiz.js',import.meta.url),'utf8');
// Exercise the same delegated actions and checkout callback as the browser.
// No external requests, payment SDK, contact, browser identity or bot token.
function form(options={},comparison=false,extras={}){
  const events=[],orders=[],listeners={},nodes={};
  const get=selector=>nodes[selector]??={value:'',style:{setProperty(){}},dataset:{},focus(){},addEventListener(){},insertAdjacentHTML(_,html){this.links=html;},querySelector:get,querySelectorAll:()=>[]};
  const dialog={
    dataset:{},querySelector:get,querySelectorAll:()=>[],setAttribute(){},removeAttribute(){},
    addEventListener(name,fn){listeners[name]=fn;},showModal(){this.open=true;},
    close(){this.open=false;listeners.close();},remove(){}
  };
  const ctx={FamilyOptions,FamilyMenuData,FamilyMenuEngine,snapshot:prices,pictures:{},setupShopMark:()=>'',familyTrack:name=>events.push(name),
    document:{body:{append(){}},getElementById:()=>null,createElement:()=>dialog}};
  Object.assign(ctx,extras);
  ctx.window=ctx;
  if(comparison){
    ctx.FamilySavings=FamilySavings;
    ctx.FamilyComparison={controls:()=>'',render:()=>''};
  }
  runInNewContext(source,ctx);
  ctx.startFamilyQuiz({onPay:async data=>{orders.push(data);},...options});
  const click=fq=>listeners.click({target:{closest:()=>({dataset:{fq}})}});
  const next=n=>{for(let i=0;i<n;i++)click('next');};
  const change=i=>listeners.change({target:{id:'fq-choice',value:String(i)}});
  const input=(id,n)=>listeners.input({target:{id,valueAsNumber:n,dataset:{}}});
  return {events,orders,click,next,input,change,dialog,body:get('.fq-body'),footer:get('.fq-bottom'),consent:get('#fq-consent')};
}

test('one budget input changes real dinners, with no change to portions, checkout or event count',async()=>{
  const data=withExtraPrices(prices,Date.parse(prices.asOf));
  const e=FamilyMenuEngine.withPrices(data,Date.parse(data.asOf));
  const plans=[];
  for(const limit of [3000,7000,8300]){
    const q=form({prices:data,initialShop:6,initialCount:4});
    q.next(2);q.click('meal:0');q.click('meal:1');q.next(1);
    q.input('fq-limit',limit);
    assert.doesNotMatch(q.body.innerHTML,/ориентир|90–95/i);
    q.next(4);
    assert.doesNotMatch(q.body.innerHTML,/ориентир|90–95/i);
    q.consent.checked=true;q.click('pay');
    await new Promise(resolve=>setImmediate(resolve));
    const {state}=q.orders[0],b=e.basket(state);
    assert.equal(state.limit,limit);
    assert.equal(state.store,6);
    assert.ok(state.counts.every(row=>String(row)==='0,0,4'));
    assert.ok(b.cost>=limit*90 && b.cost<=limit*95,limit+' '+b.cost);
    assert.equal(b.a+b.b,b.cost);
    assert.deepEqual(e.generate(state).plan,state.plan);
    assert.deepEqual(q.events,['calculated']);
    plans.push(state.plan.map(row=>row[2]).join());
  }
  assert.equal(new Set(plans).size,3);
});

test('a different selected store can fit the target, manual choices and displayed totals stay exact',async()=>{
  const data=withExtraPrices(prices,Date.parse(prices.asOf));
  const e=FamilyMenuEngine.withPrices(data,Date.parse(data.asOf));
  // Give the first shop a complete but very low price list.
  const copy=structuredClone(data);
  copy.stores[0].items=structuredClone(copy.stores[6].items);
  for(const item of Object.values(copy.stores[0].items)){item.cost=100;delete item.rate;}
  const q=form({prices:copy,initialShop:0,initialCount:4});
  q.click('shop:6');q.next(2);q.click('meal:0');q.click('meal:1');q.next(1);
  q.input('fq-limit',7000);q.next(4);
  const html=q.body.innerHTML;
  assert.match(html,/value="6" selected/);
  const firstPrice=html.match(/Пятёрочка · ([^<]+)/)[1];
  q.change(0);
  assert.ok(q.body.innerHTML.includes('<strong>'+firstPrice+'</strong>'));
  assert.match(q.body.innerHTML,/В пределах бюджета/);
  assert.doesNotMatch(q.body.innerHTML,/ориентир|90–95/i);
  q.change(6);
  assert.equal(q.body.innerHTML,html);
  q.consent.checked=true;q.click('pay');
  await new Promise(resolve=>setImmediate(resolve));
  const {state}=q.orders[0];
  assert.equal(state.store,6);
  assert.equal(String(state.shops),'0,6');
  assert.deepEqual(e.generate(state).plan,state.plan);
  assert.deepEqual(q.events,['calculated']);
});

test('all family ingredients have distinct photographs including white pollock',()=>{
  const keys=Object.keys(FamilyMenuData.items);
  assert.equal(new Set(Object.values(FamilyOptions.assets)).size,keys.length);
  for(const key of keys){
    const src=FamilyOptions.assets[key];
    assert.match(FamilyOptions.product(key),/^<img class="family-product"/);
    assert.equal(readFileSync(new URL('../public'+src,import.meta.url)).toString('ascii',8,12),'WEBP');
  }
  assert.match(FamilyOptions.assets.f,/\/pollock\.webp$/);
  assert.equal(FamilyOptions.product('unknown'),'');
});

test('active meals, portions, hidden slots and duplicate recipes are counted separately',()=>{
  const q=form({initialCount:4});
  q.next(2);
  assert.match(q.body.innerHTML,/7 завтраков · 7 обедов · 7 ужинов/);
  q.click('meal:0');q.click('meal:1');q.next(5);
  assert.match(q.body.innerHTML,/4 человека · 7 разных блюд<br>7 ужинов/);
  assert.deepEqual(q.events,['calculated']);
  const counts=[[4,0,4],[0,0,2],[0,0,0]];
  assert.equal(FamilyOptions.schedule(counts),'1 завтрак · 2 ужина');
  assert.equal(FamilyOptions.diversity({counts,plan:[[0,1,7],[2,3,7],[5,6,9]]}),'2 разных блюда');
});

test('family website requires consent and transfers exactly the generated Lenta week once',async()=>{
  const q=form();
  assert.equal(q.body.innerHTML.match(/data-fq="shop:/g).length,13);
  q.next(7);
  assert.match(q.body.innerHTML,/5\s460 ₽/);
  assert.match(q.body.innerHTML,/data-family-result/);
  assert.doesNotMatch(q.footer.innerHTML,/Условия доступа/);
  assert.match(q.footer.innerHTML,/href="\/family-menu\/terms"/);
  assert.match(q.footer.innerHTML,/без списания и автопродления/);
  q.click('pay');
  assert.equal(q.orders.length,0);
  q.consent.checked=true;
  q.click('pay');q.click('pay');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(q.orders.length,1);
  const {state,adults,kids,consent}=q.orders[0];
  assert.deepEqual([state.store,adults,kids,consent],[6,2,1,true]);
  assert.equal(E.basket(state).cost,546000);
  assert.deepEqual(q.events,['calculated']);
  assert.equal(q.dialog.open,false);
});
test('live offer has one-off terms, no fake payment labels and still needs affirmative consent',async()=>{
  const q=form({live:true,prices:{...prices,maxAvailable:true}});
  q.next(7);
  assert.match(q.footer.innerHTML,/Оплатить 200 ₽/);
  assert.match(q.footer.innerHTML,/href="\/offer.html"/);
  assert.match(q.footer.innerHTML,/href="\/family-menu\/terms"/);
  assert.match(q.footer.innerHTML,/200 ₽ за 30 дней, без автопродления/);
  assert.doesNotMatch(q.footer.innerHTML+q.body.innerHTML,/тестов|без списания/i);
  q.click('platform:max');q.click('pay');
  assert.equal(q.orders.length,0);
  q.consent.checked=true;q.click('pay');q.click('pay');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(q.orders.length,1);
  assert.equal(q.orders[0].platform,'max');
});
test('the highlighted messenger in the comparison footer matches checkout without resetting consent',async()=>{
  const data=withExtraPrices(prices,Date.parse(prices.asOf));
  for(const target of ['max','telegram']){
    const q=form({live:true,prices:{...data,maxAvailable:true},nearby:[6,7]},true);
    q.next(7);
    assert.doesNotMatch(q.body.innerHTML,/data-fq="platform:/);
    const buttons=[...q.footer.innerHTML.matchAll(/data-fq="(platform:\w+)"[^>]*aria-pressed="(true|false)"/g)]
      .map(([,fq,pressed])=>({dataset:{fq},pressed,setAttribute(k,v){if(k==='aria-pressed')this.pressed=v;}}));
    assert.deepEqual(buttons.map(b=>[b.dataset.fq,b.pressed]),[['platform:telegram','true'],['platform:max','false']]);
    q.dialog.querySelectorAll=selector=>selector==='[data-fq^="platform:"]'?buttons:[];
    q.consent.checked=true;
    for(const key of ['max','telegram',target]){
      q.click('platform:'+key);
      assert.deepEqual(buttons.filter(b=>b.pressed==='true').map(b=>b.dataset.fq),['platform:'+key]);
      assert.equal(q.consent.checked,true);
    }
    q.click('pay');q.click('pay');
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(q.orders.map(o=>o.platform),[target]);
  }
  const unavailable=form({live:true,prices:{...data,maxAvailable:false}},true);
  unavailable.next(7);
  assert.doesNotMatch(unavailable.footer.innerHTML,/data-fq="platform:/);
  assert.match(unavailable.footer.innerHTML,/После оплаты откроется Telegram/);
});
test('incomplete prices block the offer and a changed network recomputes budget replacements',async()=>{
  const incomplete=structuredClone(prices);
  incomplete.stores[0].items={};
  const q=form({initialShop:0,initialCount:4,prices:incomplete});
  q.next(7);
  assert.match(q.footer.innerHTML,/Выбрать другой магазин/);
  q.next(1);
  assert.equal(q.dialog.dataset.step,'Магазины');
  q.click('shop:6');q.click('shop:1');q.next(3);
  q.input('fq-limit',100);q.next(4);
  assert.match(q.body.innerHTML,/Изменить бюджет/);
  q.change(0);
  assert.match(q.footer.innerHTML,/Выбрать другой магазин/);
  q.change(6);
  q.consent.checked=true;q.click('pay');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(q.orders.length,1);
  const {state,adults,kids}=q.orders[0];
  assert.deepEqual([adults+kids,state.store,state.limit],[4,6,100]);
  assert.deepEqual(E.generate(state).plan,state.plan);
  assert.deepEqual(q.events,['unpriced','calculated','unpriced']);
});
test('compatible reserves are available before pricing when all regular breakfasts are excluded',async()=>{
  const q=form();
  q.next(5);
  for(const key of ['o','m','e','s','r','g'])q.click('avoid:'+key);
  q.next(2);
  assert.equal(q.dialog.dataset.step,'result');
  q.consent.checked=true;q.click('pay');
  await new Promise(resolve=>setImmediate(resolve));
  const {state}=q.orders[0];
  assert.deepEqual(state.plan,E.generate(state).plan);
  for(const id of state.plan.flat())assert.ok(!state.excluded.some(k=>k in FamilyMenuData.dishes[id][1]));
  assert.deepEqual(q.events,['calculated']);
});
test('impossible exclusions stay editable before pantry, with links back and no technical error',()=>{
  const q=form();
  q.next(5);
  for(const key of Object.keys(FamilyMenuData.items))q.click('avoid:'+key);
  q.next(1);
  assert.equal(q.dialog.dataset.step,'Исключения');
  const alert=q.footer.querySelector('[role=alert]');
  assert.match(alert.textContent,/завтрак, обед, ужин/);
  assert.match(alert.links,/change-devices/);
  assert.match(alert.links,/change-schedule/);
  q.click('change-devices');q.next(2);
  assert.equal(q.dialog.dataset.step,'Исключения');
  q.click('change-schedule');q.next(3);
  assert.equal(q.dialog.dataset.step,'Исключения');
  q.click('close');
  assert.deepEqual(q.events,['menu_conflict','menu_conflict','cancel']);
  assert.deepEqual(q.orders,[]);
});

test('one excluded ingredient never breaks a single appliance or reappears in a meal',()=>{
  for(const device of Object.keys(E.equipment))for(const key of Object.keys(FamilyMenuData.items)){
    const request={...E.fresh(),store:6,shops:[6],limit:100000,devices:[device],excluded:[key]};
    assert.deepEqual(E.unavailableMeals(request),[]);
    const state=E.generate(request);
    for(const id of state.plan.flat()){
      assert.ok(E.cooking(state,id)?.guide);
      assert.ok(!(key in FamilyMenuData.dishes[id][1]));
    }
    assert.equal(E.basket(state).missing,false);
  }
});
test('salt-free menu across all stores respects restrictions and blocks checkout on missing prices',()=>{
  for(let store=0;store<E.stores.length;store++){
    const state=E.generate({...E.fresh(),store,shops:[store],limit:100000,excluded:['h']});
    assert.equal(state.store,store);
    for(const id of state.plan.flat())assert.ok(!('h' in FamilyMenuData.dishes[id][1]));
    const b=E.basket(state);
    if(b.missing)assert.equal(b.cost,null);
    else assert.ok(b.cost>0);
  }
});

test('the result is the paywall, including messenger selection when the MAX bridge is ready',async()=>{
  const q=form({prices:{...prices,maxAvailable:true}});
  assert.doesNotMatch(q.body.innerHTML,/\d+ из \d+ цен/);
  q.next(1);
  assert.match(q.body.innerHTML,/minus:kids/);
  assert.doesNotMatch(q.body.innerHTML,/Есть дети/);
  q.click('minus:kids');q.next(3);
  assert.equal(q.body.innerHTML.match(/data-fq="device:/g).length,7);
  q.click('device:airfryer');q.click('device:oven');q.click('device:stove');
  q.next(1);
  assert.equal(q.dialog.dataset.step,'Исключения');
  assert.equal(q.body.innerHTML.match(/data-fq="avoid:/g).length,Object.keys(FamilyMenuData.items).length);
  assert.match(q.body.innerHTML,/family-product/);
  q.click('avoid:f');q.next(1);
  assert.doesNotMatch(q.body.innerHTML,/data-stock="f"/);
  assert.match(q.body.innerHTML,/data-stock="a" data-factor="160"/);
  q.next(1);
  assert.match(q.body.innerHTML,/data-fq="platform:max"/);
  assert.match(q.footer.innerHTML,/data-fq="pay"/);
  assert.doesNotMatch(q.footer.innerHTML,/data-fq="next"/);
  q.click('platform:max');q.consent.checked=true;q.click('pay');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(q.orders.length,1);
  assert.equal(q.orders[0].platform,'max');
  assert.deepEqual([...q.orders[0].state.devices],['airfryer']);
  for(const id of q.orders[0].state.plan.flat())assert.ok(!FamilyMenuData.dishes[id][1].f);
  const telegramOnly=form();telegramOnly.next(7);
  assert.doesNotMatch(telegramOnly.body.innerHTML,/data-fq="platform:max"/);
});

test('each appliance alone yields supported instructions for all cooked dishes',()=>{
  for(const [device,title] of Object.entries(E.equipment)){
    const state=E.generate({...E.fresh(),store:6,shops:[6],devices:[device],noOven:device!=='oven'});
    const methods=state.plan.flat().map(id=>E.cooking(state,id));
    assert.ok(methods.some(m=>m.title===title),device);
    for(const m of methods)assert.ok(m.guide && [title,'Без готовки'].includes(m.title),device);
    for(const id of E.choices(state,0,2))assert.ok(E.cooking(state,id));
  }
  assert.throws(()=>E.generate({...E.fresh(),devices:[]}),/прибор/);
  assert.ok(!E.validDevices(['oven','oven']));
  assert.ok(!E.validDevices(['unexpected']));
});

test('pantry pieces offset actual recipe grams once, including a legacy gram entry',()=>{
  const state={...E.fresh(),store:6,shops:[6]};
  for(const key of ['a','t','z','p','w','u','k','b','cucumber','pepper','beet']){
    const unit=E.stockUnit(key);
    assert.equal(unit.unit,'шт.');
    assert.equal(E.stockUnit(key,unit.factor*2).value,2);
  }
  assert.deepEqual(E.stockUnit('a',257),{value:257,unit:'г',factor:1,max:99999});
  assert.equal(E.stockUnit('e').factor,1);
  assert.equal(E.stockUnit('r').unit,'г');
  assert.equal(E.stockUnit('m').unit,'мл');
  state.home.a=E.stockUnit('a').factor*2;
  const line=E.basket(state).rows.find(r=>r.k==='a');
  assert.equal(line.used,320);
  assert.equal(line.remaining,line.required-320);
});

test('existing monthly and weekly assignments survive the transition to blocks and a change of stores',()=>{
  const data=withExtraPrices(prices,Date.parse(prices.asOf));
  for(const variant of ['month','week']){
    const saved=JSON.stringify({variant,expires:Date.now()+60000});
    const context={localStorage:{getItem:k=>k==='family-price-v2'?saved:null}};
    const q=form({prices:data,live:true,nearby:[6]},true,context);
    q.next(7);
    assert.match(q.body.innerHTML,/План закупок/);
    assert.doesNotMatch(q.body.innerHTML,/<details|Экономия за неделю|Возможная экономия|пример из меню/);
    assert.ok(q.footer.innerHTML.includes('data-variant="'+variant+'" data-scenario="single"'));
    assert.equal(q.footer.innerHTML.includes('50 ₽'),variant==='week');
    assert.equal(q.footer.innerHTML.includes('200 ₽</strong> за месяц'),variant==='month');
    assert.match(q.footer.innerHTML,/Оплатить 200 ₽/);
    const second=form({prices:data,live:true,nearby:[6,7]},true,context);
    second.next(7);
    assert.ok(second.footer.innerHTML.includes('data-variant="'+variant+'"'));
    assert.doesNotMatch(second.body.innerHTML,/<details|Вернитесь|вернитесь|пример из меню/);
  }
});
test('an outdated Samokat quote remains actionable on the test and both live screens',async()=>{
  const now=Date.parse('2026-12-26T00:00:00+03:00');
  const data={...withExtraPrices(prices,now),asOf:new Date(now).toISOString()};
  for(const variant of ['test','shopping','calendar']){
    const q=form({prices:data,initialShop:12,live:variant!=='test'},true,{
      familyPageMode:variant==='test'?'test':'live',familyPaywall:{shopping:'BASKET',calendar:'WEEK'},
      localStorage:{getItem:()=>JSON.stringify({variant,expires:Date.now()+60000})}
    });
    q.next(7);
    assert.ok(q.body.innerHTML.includes('Итог ориентировочный. Есть устаревшие цены от 18.12.2026'));
    assert.equal(q.events.filter(x=>x==='calculated').length,1);
    q.consent.checked=true;q.click('pay');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(q.orders.length,1);
    assert.equal(q.orders[0].quote[0][1],540900);
  }
});

test('test site always shows Shopping, keeps sandbox wording and ignores any stored A/B choice',async()=>{
  const data={...withExtraPrices(prices,Date.parse(prices.asOf)),maxAvailable:true};
  let reads=0;
  const q=form({prices:data,initialCount:4,nearby:[6,7]},true,{
    familyPageMode:'test',familyPaywall:{shopping:'BASKET'},
    localStorage:{getItem(){reads++;return JSON.stringify({variant:'calendar',expires:Date.now()+60000});}}
  });
  q.next(7);
  assert.equal(q.dialog.dataset.wall,'shopping');
  assert.equal(reads,0);
  assert.match(q.body.innerHTML,/BASKET.*четверых/s);
  assert.match(q.footer.innerHTML,/Где открыть приложение\?/);
  assert.match(q.footer.innerHTML,/Доступ на 30 дней · Без списания/);
  assert.match(q.footer.innerHTML,/disabled>Тестовая оплата · 200 ₽/);
  assert.doesNotMatch(q.footer.innerHTML,/автопродлен|>Оплатить|checked/);
  assert.equal(q.events.filter(x=>x==='calculated').length,1);
  q.click('pay');
  assert.equal(q.orders.length,0);
  q.click('platform:max');q.consent.checked=true;q.click('pay');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(q.orders[0].platform,'max');
  assert.equal(q.orders[0].consentVersion,'paywall-v1');
  assert.equal(q.orders[0].comparison,1);
  assert.ok(!q.events.some(x=>x.startsWith('price_')));
});

test('both live paywalls use the actual household and quote, ignore old price framing and require consent',async()=>{
  const data={...withExtraPrices(prices,Date.parse(prices.asOf)),maxAvailable:true};
  for(const arm of ['shopping','calendar']){
    const context={familyPaywall:{shopping:'BASKET',calendar:'WEEK'},localStorage:{getItem:k=>
      JSON.stringify({variant:k==='family-paywall-v1'?arm:'week',expires:Date.now()+60000})}};
    const q=form({prices:data,initialCount:2,live:true,nearby:[6]},true,context);
    q.next(7);
    assert.equal(q.dialog.dataset.wall,arm);
    assert.ok(q.body.innerHTML.includes(context.familyPaywall[arm]));
    assert.match(q.body.innerHTML,/двоих/);
    assert.match(q.body.innerHTML,/Продукты на неделю/);
    assert.doesNotMatch(q.body.innerHTML,/777,05|троих|Можно сэкономить|Возможная экономия|пример из меню/);
    assert.match(q.footer.innerHTML,/Где открыть приложение\?/);
    assert.match(q.footer.innerHTML,/Доступ на 30 дней/);
    assert.match(q.footer.innerHTML,/disabled>Оплатить 200 ₽/);
    assert.doesNotMatch(q.footer.innerHTML,/автопродлен|платёж|50 ₽|checked/);
    q.click('pay');
    assert.equal(q.orders.length,0);
    q.click('platform:max');q.consent.checked=true;q.click('pay');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(q.orders[0].platform,'max');
    assert.equal(q.orders[0].consentVersion,'paywall-v1');
    const one=form({prices:{...data,maxAvailable:false},initialCount:1,live:true,nearby:[6]},true,context);
    one.next(7);
    assert.match(one.body.innerHTML,/одного/);
    assert.doesNotMatch(one.footer.innerHTML,/platform:max/);
  }
});
test('equally priced stores and over-budget menus show truthful totals and never a false saving',()=>{
  const data=structuredClone(withExtraPrices(prices,Date.parse(prices.asOf)));
  data.stores[7].items=structuredClone(data.stores[6].items);
  const q=form({prices:data,live:true,nearby:[6,7]},true);
  q.next(3);q.input('fq-limit',1);q.next(4);
  assert.match(q.body.innerHTML,/Выше бюджета/);
  assert.match(q.body.innerHTML,/План закупок/);
  assert.doesNotMatch(q.body.innerHTML,/укладываются|Возможная экономия/);
  assert.match(q.footer.innerHTML,/data-scenario="flat"/);
});
