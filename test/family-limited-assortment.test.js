import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {withExtraPrices} from '../src/family-prices.js';
import control from '../src/family-web/moscow-20261218.json' with {type:'json'};
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';

const {items,dishes,week,photos,guide,minutes,extraEquipment,extraPool,fallbackPool}=FamilyMenuData;
const now=Date.parse('2026-12-18T12:00:00Z');
const ids=new Set(fallbackPool.flat());
const feed=withExtraPrices(control,now);

test('the 18 limited-assortment recipes have complete ingredients, instructions, local photos and stable IDs',()=>{
  assert.deepEqual([...ids].sort((a,b)=>a-b),Array.from({length:18},(_,i)=>42+i));
  assert.equal(fallbackPool.length,3);
  assert.ok(week.flat().every(id=>id<21));
  assert.ok(extraPool.flat().every(id=>!ids.has(id)));
  const ingredients={e:/яйц|яиц/,t:/томат|помидор/,p:/картоф/,g:/греч/,v:/масл/,q:/макарон/,
    c:/филе|куриц/,r:/рис/,w:/морков/,f:/филе|рыб/,beef:/говядин/,pepper:/перц/,u:/лук/,
    k:/капуст/,m:/молок/,z:/кабач/,flour:/мук/,a:/яблок/,s:/творог/,y:/сметан/};
  for(const id of ids){
    const [title,qty]=dishes[id];
    assert.ok(title.length>5 && guide[id].length>100 && minutes[id]>0,title);
    assert.ok(existsSync(new URL('../public'+photos[id],import.meta.url)),title);
    assert.ok(['stove','none'].includes(extraEquipment[id]));
    assert.doesNotMatch(guide[id],/соль|посол|подсол|сахар|сливочн|специ[ия]|приправ|бульон/i,title);
    for(const [k,n] of Object.entries(qty)){
      assert.ok(items[k] && Number.isInteger(n) && n>0,title);
      assert.match(guide[id].toLowerCase(),ingredients[k],title+' '+k);
    }
    for(const [k,word] of Object.entries(ingredients)){
      if(!Object.hasOwn(qty,k) && !['f','c'].includes(k))
        assert.doesNotMatch(guide[id].toLowerCase(),word,title+' '+k);
    }
  }
});

test('sparse price lists support at least three alternatives per slot without borrowing another store or assuming free staples',()=>{
  // The initial Moscow snapshot before extra feeds arrived. Exercise the
  // smaller subsets even if a future parser adds prices to the stored fixture.
  const subsets={
    3:'o m e b s r c f q g v h y t w l cheese cucumber flour',
    4:'m b f q v t z w p u k beef beet flour pepper',
    5:'k a u w r q m s y',
    10:'g r c e t p v q',
    11:'t p w k u z e m a'
  };
  for(const [storeIndex,keys] of Object.entries(subsets)){
    const shop=Number(storeIndex), allowed=new Set(keys.split(' '));
    const prices=structuredClone(feed);
    const store=prices.stores[shop];
    for(const k of Object.keys(store.items)) if(!allowed.has(k))delete store.items[k];
    const engine=FamilyMenuEngine.withPrices(prices,now);
    const state={...engine.fresh(),store:shop,shops:[shop],limit:100000};
    for(let slot=0;slot<3;slot++){
      const options=new Set(Array.from({length:7},(_,i)=>engine.choices(state,i,slot)).flat());
      assert.ok(options.size>=3,store.name+' slot '+slot);
    }
    const plan=engine.generate(state);
    const basket=engine.basket(plan);
    assert.equal(plan.store,shop);
    assert.equal(basket.missing,false,store.name);
    assert.ok(basket.cost>0);
    assert.ok(plan.plan.flat().some(id=>ids.has(id)));
    assert.ok(new Set(plan.plan.flat()).size>=7,store.name);
    for(const day of plan.plan){
      assert.equal(new Set(day).size,3);
      for(const id of day){
        const [title,qty]=dishes[id];
        for(const k of Object.keys(qty))assert.ok(allowed.has(k) && store.items[k]?.cost>0,store.name+' '+title);
      }
    }
    assert.equal(engine.mealShares(plan).flat().reduce((a,b)=>a+b),basket.cost);
  }
});
