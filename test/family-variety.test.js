import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import raw from '../src/family-web/moscow-20261218.json' with {type:'json'};
import {withExtraPrices} from '../src/family-prices.js';
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';

const D=FamilyMenuData;
const now=Date.parse(raw.asOf);
const prices=withExtraPrices(raw,now);
const E=FamilyMenuEngine.withPrices(prices,now);
const week=(limit,all=false,style='any')=>({...E.fresh(),store:6,shops:[6],devices:['stove','oven'],limit,style,
  counts:Array.from({length:7},()=>all?[4,4,4]:[0,0,4])});
const covers=s=>s.plan.flatMap((row,i)=>row.filter((_,j)=>s.counts[i][j]).map(id=>D.photos[id]));

test('appended catalogue is reachable, priced by known keys, and has independent recipes and pictures',()=>{
  const ids=new Set(D.catalogPool.flat());
  assert.ok(ids.size>=114);
  assert.deepEqual([...ids].sort((a,b)=>a-b),Array.from({length:D.dishes.length-60},(_,i)=>60+i));
  assert.equal(new Set(D.dishes.map(([name])=>name)).size,D.dishes.length);
  const pictures=new Set(),recipes=new Set(),steps=new Set();
  for(const [id,[name,qty]] of D.dishes.entries()){
    const digest=createHash('sha256').update(readFileSync(new URL('../public'+D.photos[id],import.meta.url))).digest('hex');
    const recipe=JSON.stringify(Object.entries(qty).sort());
    if(ids.has(id)){
      assert.ok(!pictures.has(digest) && !recipes.has(recipe) && !steps.has(D.guide[id]),name);
      assert.ok(D.guide[id].length>=100 && D.minutes[id]>0,name);
      for(const [key,n] of Object.entries(qty))assert.ok(D.items[key] && Number.isInteger(n) && n>0,name);
      const device=D.extraEquipment[id];
      assert.ok(E.cooking({devices:[device==='none'?'stove':device]},id),name);
    }
    pictures.add(digest);recipes.add(recipe);steps.add(D.guide[id]);
  }
});

test('four people in Lenta get different dinners in the target range, redo avoids the previous week',()=>{
  for(const limit of [7000,8300]){
    const x=E.recommend(week(limit)),next=E.recommend(x,1);
    assert.ok(E.choices(x,0,2).length>=50);
    for(const state of [x,next]){
      assert.equal(new Set(covers(state)).size,7);
      assert.ok(state.plan.some(d=>d[2]>=60));
      const b=E.basket(state);
      assert.ok(b.cost>=limit*90 && b.cost<=limit*95,String(b.cost));
      assert.equal(b.cost,b.a+b.b);
    }
    assert.ok(covers(next).filter(src=>!covers(x).includes(src)).length>=5);
    assert.deepEqual(E.generate(x).plan,x.plan);
  }
});

test('all thirteen stores can offer seven distinct dinners for four on the Moscow snapshot',()=>{
  assert.equal(E.stores.length,13);
  for(const [store,name] of E.stores.entries()){
    const state=E.recommend({...week(7000),store,shops:[store]});
    assert.equal(state.store,store);
    assert.equal(new Set(covers(state)).size,7,name);
    const b=E.basket(state);
    assert.ok(!b.missing && b.cost>0 && b.cost<=700000,name);
  }
});

test('three daily meals remain distinct across the whole week with each preference',()=>{
  for(const style of ['any','simple','quick','variety']){
    const s=E.recommend(week(8300,true,style));
    assert.equal(new Set(covers(s)).size,21,style);
    assert.equal(E.basket(s).missing,false);
  }
});

test('the same Moscow price week is stable and a new week rotates the selection',()=>{
  const at=day=>{
    const stamp='2026-12-'+day+'T12:00:00Z';
    const feed=structuredClone(prices);
    feed.asOf=stamp;
    for(const store of feed.stores)for(const item of Object.values(store.items))item.age=day+'.12.2026';
    const e=FamilyMenuEngine.withPrices(feed,Date.parse(stamp));
    const s=e.generate(week(7000));
    assert.equal(e.basket(s).missing,false);
    return covers(s);
  };
  assert.deepEqual(at(18),at(19));
  assert.notDeepEqual(at(19),at(21));
});
