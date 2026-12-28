import test from 'node:test';
import assert from 'node:assert/strict';
import {coverage} from '../scripts/family-price-coverage.mjs';
import rows from '../scripts/price-observations-20261228.json' with {type:'json'};
import {buildPrices,withExtraPrices} from '../src/family-prices.js';
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';

const now=Date.parse('2026-12-28T11:00:00Z');
const hosts=['shopoclick.ru','cenza.io','msk-dom.svetoforonline.ru','lavka.yandex.ru','samokat.ru'];

test('28 December observations have one public price per store and ingredient, including units',()=>{
  const prices=buildPrices(rows,null,now);
  assert.equal(new Set(rows.map(r=>r.shop+':'+r.k)).size,118);
  assert.equal(rows.length,118);
  assert.deepEqual(prices.stores.map(s=>Object.keys(s.items).length),[4,7,2,4,1,2,5,2,4,0,15,38,34]);
  const E=FamilyMenuEngine.withPrices(prices,now);
  for(const {shop,k,...p} of rows){
    const u=new URL(p.u);
    assert.equal(u.protocol,'https:');
    assert.ok(hosts.includes(u.host));
    assert.equal(u.username+u.password+u.search+u.hash,'');
    assert.equal(u.href,p.u);
    assert.deepEqual(prices.stores[shop].items[k],p);
    assert.ok(p.size>0 && E.offer(shop,k).pack && !E.offer(shop,k).issue);
    const basket=E.basket(E.fresh(),shop,{[k]:[p.size,0]});
    assert.equal(basket.cost,p.cost,shop+':'+k);
  }
});

test('a later failed collection keeps the dated offers and does not invent missing ones',()=>{
  const then=now+9*86400000;
  const prices=withExtraPrices(buildPrices(rows,null,now),now);
  const later=buildPrices([],prices,then);
  assert.deepEqual(later.stores,prices.stores);
  const E=FamilyMenuEngine.withPrices(later,then);
  for(const {shop,k,cost,size,age} of rows){
    const basket=E.basket(E.fresh(),shop,{[k]:[size,0]});
    assert.equal(basket.cost,cost);
    assert.deepEqual(basket.staleDates,[age]);
  }
  for(const shop of [11,12]){
    assert.equal(E.basket(E.fresh(),shop,{salmon:[100,0]}).cost,null);
  }
});
test('audit separates all ingredient prices, complete dishes and the four-week sample',()=>{
  const feed=buildPrices(rows,null,now);
  const report=coverage(feed);
  assert.equal(report.ingredients,42);
  assert.equal(report.recipes,183);
  const lavka=report.stores[11];
  assert.equal(lavka.priced,38);
  assert.equal(lavka.complete,179);
  assert.equal(lavka.stale,0);
  assert.ok(lavka.distinct>0 && lavka.distinct<=84);
  assert.equal(lavka.missing.length,4);
  assert.equal(report.stores[9].distinct,null);
  assert.equal(report.stores[12].priced,34);
  assert.ok(report.stores[12].missing.includes('Морковь'));
  assert.throws(()=>coverage({...feed,asOf:'bad timestamp'}));
  assert.throws(()=>coverage({...feed,stores:feed.stores.slice().reverse()}));
});
