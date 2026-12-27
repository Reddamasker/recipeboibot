import test from 'node:test';
import assert from 'node:assert/strict';
import {withExtraPrices} from '../src/family-prices.js';
import {matches,parseComparison} from '../src/family-price-parser.js';
import sources from '../src/family-price-sources.json' with {type:'json'};
import extraOffers from '../src/family-extra-offers-20261218.json' with {type:'json'};
import fishOffers from '../src/family-fish-offers-20261219.json' with {type:'json'};
const offers=[...extraOffers,...fishOffers];
import control from '../src/family-web/moscow-20261218.json' with {type:'json'};
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';

const now=Date.parse('2026-12-18T12:00:00Z');
const data=globalThis.FamilyMenuData;
const engine=globalThis.FamilyMenuEngine;
const day=86400000;

test('extra offers are actual priced SKUs or Moscow comparison rows with no synthetic fallback',()=>{
  const keys=Object.keys(data.items).filter(k=>data.items[k].extra);
  assert.equal(keys.length,21);
  assert.equal(extraOffers.length,100);
  assert.equal(fishOffers.length,43);
  assert.equal(new Set(offers.map(({shop,k})=>shop+'-'+k)).size,offers.length);
  assert.deepEqual([...new Set(offers.map(row=>row.k).filter(k=>data.items[k].extra))].sort(),keys.sort());
  for (const {age,shop,k,label,size,cost,u,general} of offers) {
    assert.ok(matches(k,label),label);
    assert.ok(size>0 || (size===0 && ['cucumber','pepper','beef'].includes(k)));
    assert.ok(cost>0 && Number.isSafeInteger(cost));
    assert.match(age,/^1[789]\.12\.2026$/);
    if(shop===9) {
      assert.equal(general,true);
      assert.match(u,/^https:\/\/vkusvill\.ru\/goods\/[\w-]+\/$/);
    } else if (shop===11) {
      assert.match(u,/^https:\/\/lavka\.yandex\.ru\/good\/[\w-]+$/);
    } else if (shop===5) {
      assert.match(u,/^https:\/\/msk-dom\.svetoforonline\.ru\/muka-pshenichnaya-vs-ladya-2kg\//);
    } else if (shop===2 && k==='z') {
      assert.equal(u,'https://magnit.ru/product/3412080003-kabachki?shopCode=777788&shopType=1');
    } else if ([0,10].includes(shop)&&u.startsWith('https://cenza.io/')) {
      assert.match(u,/^https:\/\/cenza\.io\/ceny\/(morkov|sladkij-perec|mintaj|sol|chechevica)$/);
    } else {
      assert.ok(sources[k].some(slug=>u==='https://shopoclick.ru/items/produkty/'+slug));
    }
  }
  for (const [k,name] of [
    ['h','Соль морская для ванн 500 г'],['h','Соль с пряностями и овощами 400 г'],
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

test('dated supplements preserve the control week, prefer refreshed prices and stay usable after seven days',()=>{
  const copy=structuredClone(control);
  const feed=withExtraPrices(copy,now);
  assert.deepEqual(copy,control);
  assert.equal(feed.asOf,control.asOf);
  assert.equal(withExtraPrices(null,now),null);
  assert.deepEqual(withExtraPrices(copy,now-3*day),copy);
  const late=withExtraPrices(copy,now+9*day);
  assert.deepEqual(late.stores[6].items.cheese,feed.stores[6].items.cheese);
  const e=engine.withPrices(late,now+9*day);
  for(const row of offers){
    const value=e.offer(row.shop,row.k);
    assert.ok(!value.issue && value.stale && value.pack.cost>0,row.k);
  }
  for(const cost of [0,null,'19000']){
    copy.stores[6].items.cheese={...feed.stores[6].items.cheese,age:'19.12.2026',cost};
    assert.deepEqual(withExtraPrices(copy,now+day).stores[6].items.cheese,feed.stores[6].items.cheese);
  }
  const fresh={...feed.stores[6].items.cheese,age:'19.12.2026',cost:19900};
  copy.stores[6].items.cheese=fresh;
  assert.deepEqual(withExtraPrices(copy,now+day).stores[6].items.cheese,fresh);
  const expanded=engine.withPrices(feed,now), before=engine.withPrices(control,now);
  assert.deepEqual(expanded.info.availability.map(row=>row.found),[21,21,21,16,15,9,21,21,21,21,14,20,21]);
  assert.equal(expanded.basket(expanded.fresh(),0).cost,502488);
  assert.equal(expanded.basket(expanded.fresh(),2).cost,549962);
  for(const i of expanded.stores.keys()){
    const old=before.basket(before.fresh(),i);
    if(!old.missing)assert.deepEqual(expanded.basket(expanded.fresh(),i),old);
  }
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
