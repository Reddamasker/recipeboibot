import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import prices from '../src/family-web/moscow-20261218.json' with {type:'json'};
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';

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
  const ctx={FamilyMenuData,FamilyMenuEngine,snapshot:prices,pictures:{},setupShopMark:()=>'',familyTrack:name=>events.push(name),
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
  q.next(6);
  assert.match(q.body.innerHTML,/4\s744 ₽/);
  assert.match(q.body.innerHTML,/data-family-result/);
  q.next(1);
  assert.match(q.body.innerHTML,/href="\/family-menu\/terms"/);
  assert.match(q.body.innerHTML,/без списания и автопродления/);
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
test('incomplete prices block the offer and a changed network recomputes budget replacements',async()=>{
  const q=form({initialShop:0,initialCount:4});
  q.next(6);
  assert.match(q.footer.innerHTML,/Выбрать другой магазин/);
  q.next(1);
  assert.equal(q.dialog.dataset.step,'Магазины');
  q.click('shop:6');q.click('shop:1');q.next(3);
  q.input('fq-limit',100);q.next(3);
  assert.match(q.body.innerHTML,/Изменить бюджет/);
  q.change(0);
  assert.match(q.footer.innerHTML,/Выбрать другой магазин/);
  q.change(6);q.next(1);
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
  q.next(4);
  for(const key of ['o','m','e','s','r','g'])q.click('avoid:'+key);
  q.next(2);
  assert.equal(q.dialog.dataset.step,'Запасы');
  q.click('close');
  assert.deepEqual(q.events,['error','cancel']);
  assert.deepEqual(q.orders,[]);
});
