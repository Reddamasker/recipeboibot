import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import prices from '../src/family-web/moscow-20261218.json' with {type:'json'};
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';
import '../public/family-menu-options.js';

const E=FamilyMenuEngine.withPrices(prices,Date.parse(prices.asOf));
const source=readFileSync(new URL('../src/family-web/quiz.js',import.meta.url),'utf8');
// Exercise the same delegated actions and checkout callback as the browser.
// No external requests, payment SDK, contact, browser identity or bot token.
function form(options={}){
  const events=[],orders=[],listeners={},nodes={};
  const get=selector=>nodes[selector]??={value:'',style:{setProperty(){}},dataset:{},focus(){},querySelector:get,querySelectorAll:()=>[]};
  const dialog={
    dataset:{},querySelector:get,querySelectorAll:()=>[],setAttribute(){},removeAttribute(){},
    addEventListener(name,fn){listeners[name]=fn;},showModal(){this.open=true;},
    close(){this.open=false;listeners.close();},remove(){}
  };
  const ctx={FamilyOptions,FamilyMenuData,FamilyMenuEngine,snapshot:prices,pictures:{},setupShopMark:()=>'',familyTrack:name=>events.push(name),
    document:{body:{append(){}},getElementById:()=>null,createElement:()=>dialog}};
  ctx.window=ctx;
  runInNewContext(source,ctx);
  ctx.startFamilyQuiz({onPay:async data=>{orders.push(data);},...options});
  const click=fq=>listeners.click({target:{closest:()=>({dataset:{fq}})}});
  const next=n=>{for(let i=0;i<n;i++)click('next');};
  const change=i=>listeners.change({target:{id:'fq-choice',value:String(i)}});
  const input=(id,n)=>listeners.input({target:{id,valueAsNumber:n,dataset:{}}});
  return {events,orders,click,next,input,change,dialog,body:get('.fq-body'),footer:get('.fq-bottom'),consent:get('#fq-consent')};
}

test('family website requires consent and transfers exactly the generated Lenta week once',async()=>{
  const q=form();
  assert.equal(q.body.innerHTML.match(/data-fq="shop:/g).length,13);
  q.next(7);
  assert.match(q.body.innerHTML,/4\s744 ₽/);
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
  assert.equal(E.basket(state).cost,474400);
  assert.deepEqual(q.events,['calculated']);
  assert.equal(q.dialog.open,false);
});
test('live offer has one-off terms, no fake payment labels and still needs affirmative consent',async()=>{
  const q=form({live:true,prices:{...prices,maxAvailable:true}});
  q.next(7);
  assert.match(q.footer.innerHTML,/Оплатить 349 ₽/);
  assert.match(q.footer.innerHTML,/href="\/offer.html"/);
  assert.match(q.footer.innerHTML,/href="\/family-menu\/terms"/);
  assert.match(q.footer.innerHTML,/349 ₽ за 30 дней, без автопродления/);
  assert.doesNotMatch(q.footer.innerHTML+q.body.innerHTML,/тестов|без списания/i);
  q.click('platform:max');q.click('pay');
  assert.equal(q.orders.length,0);
  q.consent.checked=true;q.click('pay');q.click('pay');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(q.orders.length,1);
  assert.equal(q.orders[0].platform,'max');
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
  assert.deepEqual(q.events,['calculated']);
});
test('impossible exclusions keep the questionnaire open and produce an error, then cancellation',()=>{
  const q=form();
  q.next(5);
  for(const key of ['o','m','e','s','r','g'])q.click('avoid:'+key);
  q.next(2);
  assert.equal(q.dialog.dataset.step,'Запасы');
  q.click('close');
  assert.deepEqual(q.events,['error','cancel']);
  assert.deepEqual(q.orders,[]);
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
