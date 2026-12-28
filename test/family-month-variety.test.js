import test from 'node:test';
import assert from 'node:assert/strict';
import base from '../src/family-web/moscow-20261218.json' with {type:'json'};
import observed from '../scripts/price-observations-20261228.json' with {type:'json'};
import {buildPrices} from '../src/family-prices.js';
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';
import '../public/family-savings.js';

const now=Date.parse('2026-12-28T11:23:44Z');
// The 28 Dec observations plus the last recorded Samokat carrot price.
const prices=buildPrices(observed,base,now);
const S=FamilySavings(prices,now), E=S.engine, D=FamilyMenuData;
const request=(store,extra={})=>({...E.fresh(),store,shops:[store],...extra});
const active=p=>p.plan.flatMap((row,i)=>row.filter((_,j)=>p.counts[i][j]));
const covers=p=>new Set(active(p).map(id=>D.photos[id]));
const distinct=plans=>new Set(plans.flatMap(active)).size;
const independent=state=>Array.from({length:4},(_,n)=>{
  const e=FamilyMenuEngine.withPrices(prices,now,n);
  return e.generate({...state,shops:[state.store],home:n?{}:state.home});
});

test('month uses earlier weeks in both stores, preserves week one and the grocery budget',()=>{
  for(const store of [11,12]){
    const input=request(store),original=structuredClone(input);
    const prior=independent(input),plans=S.planWeeks(input),sets=plans.map(covers);
    assert.deepEqual(plans[0],prior[0]);
    assert.deepEqual(input,original);
    assert.ok(distinct(plans)>=distinct(prior)+15);
    assert.equal(sets[0].size,21);
    assert.equal([...sets[0]].filter(k=>sets.every(s=>s.has(k))).length,0);
    for(let n=0;n<4;n++){
      const basket=E.basket(plans[n]);
      assert.equal(sets[n].size,21);
      assert.ok(!basket.missing && basket.cost>=input.limit*90 && basket.cost<=input.limit*95);
      if(n)assert.ok([...sets[n]].filter(k=>sets[n-1].has(k)).length<6);
    }
    const report=S.calculate(input);
    assert.deepEqual(report.weeks.map(w=>w.plan.plan),plans.map(p=>p.plan));
    assert.ok(S.quote(report).every(([base,cost])=>cost<=base && base<=input.limit*100));
    S.calculate(request(store===11?12:11));
    assert.deepEqual(S.planWeeks(input),plans);
  }
});

test('disabled slots and unrelated previous requests never enter rotation or the receipt',()=>{
  const counts=Array.from({length:7},(_,i)=>[0,0,i===0?3:0]);
  const input=request(12,{counts,limit:1300,excluded:['c','pork'],devices:['stove']});
  const plans=S.planWeeks(input);
  // Only three eligible dinners meet the 90–95% target for this schedule.
  const feasible=D.dishes.flatMap(([,ingredients],id)=>{
    if(!E.suitable(id,2)||!E.cooking(input,id)||input.excluded.some(k=>k in ingredients))return [];
    const one=structuredClone(input);
    one.plan[0][2]=id;
    const cost=E.basket(one).cost;
    return cost>=input.limit*90 && cost<=input.limit*95?[id]:[];
  });
  assert.equal(feasible.length,3);
  assert.deepEqual(new Set(plans.slice(0,3).flatMap(active)),new Set(feasible));
  assert.notEqual(active(plans[2])[0],active(plans[3])[0]);
  assert.equal(distinct(S.planWeeks({...input,limit:600})),4);
  const a=structuredClone(plans[0]),b=structuredClone(a);
  for(const [i,row] of b.plan.entries())for(let j=0;j<3;j++)if(!counts[i][j])row[j]=plans[1].plan[0][2];
  const second=FamilyMenuEngine.withPrices(prices,now,1);
  assert.deepEqual(second.generate(input,0,[a]),second.generate(input,0,[b]));
  for(const p of plans){
    assert.deepEqual(p.counts,counts);
    const [id]=active(p);
    assert.ok(E.suitable(id,2) && E.cooking(input,id));
    assert.ok(!input.excluded.some(k=>k in D.dishes[id][1]));
  }
  assert.deepEqual(Object.keys(plans[1]).sort(),Object.keys(input).sort());
});

test('limited equipment, store, preference, portions and exclusions survive rotation',()=>{
  for(const style of ['simple','quick','variety']){
    const input=request(11,{devices:['stove'],style,excluded:['c','pork','cheese'],home:{p:730,v:500},
      counts:Array.from({length:7},(_,i)=>i===1?[0,0,0]:[i%2,0,3])});
    const old=independent(input),plans=S.planWeeks(input);
    const preference=id=>style==='quick'?D.minutes[id]:Object.keys(D.dishes[id][1]).length;
    for(const [i,p]of plans.entries()){
      assert.equal(p.store,11);
      assert.deepEqual(p.counts,input.counts);
      assert.equal(E.basket(p).missing,false);
      for(const [j,id] of active(p).entries()){
        assert.ok(E.cooking(input,id));
        assert.ok(input.excluded.every(k=>!(k in D.dishes[id][1])));
        if(style!=='variety')assert.ok(preference(id)<=preference(active(old[i])[j]));
      }
    }
  }
});

test('when only one meal fits, keep it and never buy an unavailable ingredient for variety',()=>{
  const input=request(12,{excluded:Object.keys(D.items).filter(k=>!['o','a'].includes(k)),
    counts:Array.from({length:7},()=>[2,0,0])});
  const result=S.calculate(input);
  assert.equal(result.weeks.length,4);
  assert.equal(distinct(result.weeks.map(w=>w.plan)),1);
  for(const w of result.weeks){
    assert.ok(w.chosen.cost>0);
    assert.ok(Object.keys(E.need(w.plan)).every(k=>['o','a'].includes(k)));
  }
  const empty=structuredClone(prices);
  empty.stores[12].items={};
  const demo=FamilySavings(empty,now);
  assert.equal(demo.quote(demo.calculate(input)),null);
});
test('paid weeks from the independent planner keep their plans, quantities and totals',()=>{
  const input=request(11,{shops:[11,12]});
  const old=S.compare(independent(input),{},input.shops);
  const payload=JSON.parse(JSON.stringify({state:{...old.weeks[0].plan,shops:input.shops},bundle:S.pack(old)}));
  const saved=structuredClone(payload);
  const current=S.calculate(input);
  assert.notDeepEqual(S.quote(old),S.quote(current));
  const receipt=FamilyReceipt(S,payload);
  for(const [index,w] of old.weeks.entries()){
    const s=receipt.initial(index),basket=receipt.basket(s,index);
    assert.deepEqual(s.plan,w.plan.plan);
    assert.equal(basket.original,true);
    assert.equal(basket.cost,w.chosen.cost);
    for(const row of basket.rows){
      const original=w.chosen.rows.find(p=>p.k===row.k);
      assert.equal(row.required,original.required);
      assert.equal(row.a+row.b,original.cost);
    }
  }
  assert.deepEqual(payload,saved);
});

test('a very tight budget never becomes an overrun just to rotate meals',()=>{
  for(const store of [11,12]){
    const input=request(store,{limit:3800});
    const old=independent(input),plans=S.planWeeks(input);
    for(const [i,p]of plans.entries()){
      const basket=E.basket(p);
      assert.ok(!basket.missing && basket.cost>0);
      assert.ok(basket.cost<=Math.max(input.limit*100,E.basket(old[i]).cost));
    }
  }
});
