import test from 'node:test';
import assert from 'node:assert/strict';
import {withExtraPrices} from '../src/family-prices.js';
import {matches,parseComparison} from '../src/family-price-parser.js';
import sources from '../src/family-price-sources.json' with {type:'json'};
import offers from '../src/family-extra-offers-20261218.json' with {type:'json'};
import control from '../src/family-web/moscow-20261218.json' with {type:'json'};
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';

const now=Date.parse('2026-12-18T12:00:00Z');
const data=globalThis.FamilyMenuData;
const engine=globalThis.FamilyMenuEngine;
const day=86400000;

test('extra offers are actual priced SKUs or Moscow comparison rows with no synthetic fallback',()=>{
  const keys=Object.keys(data.items).filter(k=>data.items[k].extra);
  assert.equal(keys.length,14);
  assert.equal(offers.length,72);
  assert.equal(new Set(offers.map(({shop,k})=>shop+'-'+k)).size,offers.length);
  assert.deepEqual([...new Set(offers.map(row=>row.k))].sort(),keys.sort());
  for (const {age,shop,k,label,size,cost,u,general} of offers) {
    assert.ok(matches(k,label),label);
    assert.ok(size>0 || (size===0 && ['cucumber','pepper','beef'].includes(k)));
    assert.ok(cost>0 && Number.isSafeInteger(cost));
    assert.match(age,/^1[78]\.12\.2026$/);
    if(shop===9) {
      assert.equal(general,true);
      assert.match(u,/^https:\/\/vkusvill\.ru\/goods\/[\w-]+\/$/);
    } else {
      assert.ok(sources[k].some(slug=>u==='https://shopoclick.ru/items/produkty/'+slug));
    }
  }
  for (const [k,name] of [
    ['mushroom','Смесь 4 Сезона Шампиньон де Пари с курицей и овощами 600 г'],
    ['cheese','Сыр полутвёрдый с трюфелем 190 г'],['beans','Фасоль красная в томатном соусе консервированная 400 г'],
    ['pepper','Перец жгучий красный 100 г'],['flour','Мука ржаная 1 кг'],
    ['beet','Свёкла свежая 500 г'],['pork','Эскалоп свиной в маринаде 400 г'],
    ['broccoli','Капуста брокколи и цветная капуста замороженные 400 г']
  ])assert.equal(matches(k,name),false,name);
  const uncertain='цены в магазинах Москвы <span class="pp-date">на 18.12.2026</span>'+
    '<tbody id="productList"><tr class="instock is_purchasable pu" data-ppu="118">'+
    '<td>118 ₽/кг 118 ₽ · ~1 кг</td><td>Лента</td><td>Перец Рамиро ~1 кг</td></tr></tbody>';
  assert.equal(parseComparison(uncertain,'pepper',offers[0].u).length,0);
});

test('dated supplements preserve the control week, prefer refreshed prices and expire independently',()=>{
  const copy=structuredClone(control);
  const feed=withExtraPrices(copy,now);
  assert.deepEqual(copy,control);
  assert.equal(feed.asOf,control.asOf);
  assert.equal(withExtraPrices(null,now),null);
  assert.deepEqual(withExtraPrices(copy,now-3*day),copy);
  assert.deepEqual(withExtraPrices(copy,now+8*day),copy);
  const fresh={...feed.stores[6].items.cheese,age:'19.12.2026',cost:19900};
  copy.stores[6].items.cheese=fresh;
  assert.deepEqual(withExtraPrices(copy,now+day).stores[6].items.cheese,fresh);
  const expanded=engine.withPrices(feed,now), before=engine.withPrices(control,now);
  assert.deepEqual(expanded.info.availability,before.info.availability);
  for(const i of expanded.stores.keys())assert.deepEqual(expanded.basket(expanded.fresh(),i),before.basket(before.fresh(),i));
});

test('all additional dishes can be selected, excluded and priced without gaps in each recipe',()=>{
  const e=engine.withPrices(withExtraPrices(control,now),now);
  const s={...e.fresh(),shops:[9],store:9};
  const ids=new Set(data.extraPool.flat());
  assert.equal(ids.size,21);
  for(const [slot,meals] of data.extraPool.entries()){
    for (const id of meals){
      assert.ok(e.choices(s,0,slot).includes(id),data.dishes[id][0]);
      const key=Object.keys(data.dishes[id][1]).find(k=>data.items[k].extra);
      assert.ok(key);
      assert.ok(!e.choices({...s,excluded:[key]},0,slot).includes(id));
      const state=structuredClone(s);
      state.plan[0][slot]=id;
      const b=e.basket(state);
      assert.ok(b.cost>0 && !b.missing);
      assert.equal(e.mealShares(state).flat().reduce((a,c)=>a+c,0),b.cost);
    }
  }
  const sparse={...s,shops:[12],store:12};
  for(const j of [0,1,2])assert.ok(!e.choices(sparse,0,j).some(id=>ids.has(id)));
  assert.equal(e.basket(sparse).cost,711300);
  assert.equal(e.basket(s,6).cost,474400);
});
