import test from 'node:test';
import assert from 'node:assert/strict';
import {collectSamokat,openCatalog} from '../scripts/samokat-catalog.mjs';
import {publicQuotes,mergeSamokat} from '../scripts/samokat-refresh.mjs';
import products from '../scripts/samokat-products.json' with {type:'json'};
import {buildPrices} from '../src/family-prices.js';
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';

const now=Date.parse('2026-12-17T22:00:00Z');
function catalog(mutator=()=>{}) {
  return async (name,args)=>{
    if(name==='user_search_addresses') {
      assert.deepEqual(args,{cityId:'msk',query:'Театральная площадь, 1'});
      return {addresses:[{isBuilding:true,lat:55.760064,lon:37.618627,gisAddressId:'public'}]};
    }
    if(name==='showcase_resolve_showcase'){
      assert.deepEqual(args,{gisAddressId:'public'});
      return {showcaseId:'moscow'};
    }
    if(name==='showcase_get_product'){
      assert.equal(args.product,products.beans.id);
      const sku=products.beans;
      const item={...sku,quantity:10,adult:false,price:177.55,attributes:[{name:'Вес',unit:'г',value:String(sku.size)}]};
      mutator(item);
      return item;
    }
    assert.equal(name,'showcase_get_products');
    assert.equal(args.showcaseId,'moscow');
    assert.ok(args.productIds.length<=10);
    return {products:args.productIds.map(id=>{
      const sku=Object.values(products).find(p=>p.id===id);
      const item={...sku,netContentUnit:sku.unit,adult:false,quantity:10,price:177.55};
      mutator(item);
      return item;
    })};
  };
}
test('Samokat uses one public storefront, fixed packages, Moscow date and kopecks',async()=>{
  const rows=await collectSamokat(catalog(),now);
  assert.equal(rows.length,35);
  assert.ok(rows.every(o=>o.shop===12 && o.age==='18.12.2026' && o.cost===17755));
  const engine=FamilyMenuEngine.withPrices(buildPrices(rows,null,now),now);
  assert.equal(engine.basket(engine.fresh(),12).found,21);
  assert.equal(rows.filter(o=>FamilyMenuData.items[o.k].extra).length,14);
  assert.equal(rows.find(o=>o.k==='beans').size,350);
  assert.equal(new Set(rows.map(o=>o.k)).size,rows.length);
  assert.equal(Object.keys(buildPrices(rows,null,now).stores[12].items).length,35);
  assert.deepEqual(publicQuotes(rows.map(o=>({...o,private:'skip'}))),rows);
  assert.throws(()=>publicQuotes([{...rows[0],u:rows[0].u+'?session=hidden'}]));
});
test('Samokat never substitutes a different address, SKU or pack, or quotes missing stock',async()=>{
  await assert.rejects(collectSamokat(async()=>({addresses:[{isBuilding:true,gisAddressId:'other',lat:55,lon:37}]})),/building/);
  const rows=await collectSamokat(catalog(item=>{
    if(item.id===products.m.id)item.name+=' modified';
    if(item.id===products.a.id)item.quantity=0;
    if(item.id===products.k.id)item.netContentUnit='ML';
    if(item.id===products.y.id)item.price=null;
    if(item.id===products.h.id)item.adult=true;
  }),now);
  assert.equal(rows.length,30);
  const engine=FamilyMenuEngine.withPrices(buildPrices(rows,null,now),now);
  assert.equal(engine.basket(engine.fresh(),12).cost,null);
});
test('Samokat bridge rejects account operations and non-test publish before I/O',async()=>{
  const call=await openCatalog({request:async method=>{
    assert.equal(method,'thread/start');
    return {thread:{id:'public'}};
  }});
  await assert.rejects(call('user_list_addresses',{}),/catalog operation/);
  await assert.rejects(mergeSamokat({config:{testContour:false},apply:true}),/Test Telegram/);
});

test('Samokat does not infer a weight from volume or a different can',async()=>{
  for(const field of [{unit:'мл',value:'350'},{unit:'г',value:'425'}]){
    const rows=await collectSamokat(catalog(item=>{
      if(item.attributes)item.attributes=[{name:'Вес',...field}];
    }),now);
    assert.ok(!rows.some(o=>o.k==='beans'));
    assert.equal(rows.length,34);
  }
});
