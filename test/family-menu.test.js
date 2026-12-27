import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { workspaceEventFields, workspaceInteractionReport, validWorkspaceInteractions } from '../src/workspace-analytics.js';
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';

const { fresh, basket, generate, choices, pickDinner } = globalThis.FamilyMenuEngine;
const { items, dishes, photos, guide, minutes } = globalThis.FamilyMenuData;
const { stores, withPrices } = globalThis.FamilyMenuEngine;
const now = Date.UTC(2026,11,18,12);
function feed() {
  const all = Object.fromEntries(Object.entries(items).map(([k,item])=>[k,{...item.s[0],age:'18.12.2026'}]));
  return {region:'Москва',asOf:'2026-12-18T12:00:00Z',stores:stores.map((name,i)=>({name,items:i===12?all:{}}))};
}

test('switching from an unpriced store yields the same week and amount when checkout recalculates',()=>{
  const live=withPrices(feed(),now);
  for(const style of ['any','simple','quick','variety']){
    const request={...fresh(),shops:[0,12],store:0,limit:99999,excluded:['m'],style};
    const displayed=live.generate(request),validated=live.generate({...request,store:displayed.store});
    assert.equal(displayed.store,12);
    assert.deepEqual(displayed.shops,[0,12]);
    assert.deepEqual(displayed.plan,validated.plan);
    assert.equal(live.basket(displayed).cost,live.basket(validated).cost);
    assert.ok(live.basket(displayed).cost>0);
    assert.equal(live.basket({...displayed,store:0}).cost,null);
  }
});

test('budget boundaries use kopecks, keep a matching plan and never manufacture a purchase',()=>{
  const E=FamilyMenuEngine,st=E.fresh();
  assert.deepEqual(E.budgetRange(7000),{low:630000,high:665000,cap:700000});
  assert.deepEqual(E.budgetRange(123),{low:11070,high:11685,cap:12300});
  const home=Object.fromEntries(Object.keys(items).map(k=>[k,99999]));
  const covered=E.recommend({...st,limit:7000,home});
  assert.equal(basket(covered).cost,0);
  // Price that exact varied week without pantry stock and place it in the
  // middle of the target band. A matching basket must keep the same meals.
  const cost=basket({...covered,home:{}}).cost;
  const limit=Math.round(cost/92.5);
  const varied=E.recommend({...st,limit});
  assert.equal(new Set(varied.plan.flat().map(id=>photos[id])).size,21);
  assert.ok(cost>=limit*90 && cost<=limit*95);
  assert.deepEqual(covered.plan,varied.plan);
  const offline=withPrices(null,now);
  assert.equal(offline.basket(offline.recommend({...st,limit:7000})).cost,null);
});

test('rebalancing respects active slots, allergies, appliances, stock, freshness and per-trip rounding',()=>{
  const data=feed(),e=withPrices(data,now);
  for(const limit of [750,3200,5400,7300,21000]){
    const state={...fresh(),limit,store:12,shops:[12],home:{p:1150,m:400},excluded:['f','k'],
      devices:['stove'],noOven:true,counts:[[0,0,0],[1,0,2],[4,2,4],[3,3,3],[2,1,2],[3,0,4],[0,0,4]]};
    const original=structuredClone(state);
    const x=e.recommend(state),b=e.basket(x);
    assert.deepEqual(state,original);
    assert.deepEqual(x.counts,original.counts);
    assert.deepEqual(x.home,original.home);
    assert.ok(!b.missing && b.rows.every(r=>!state.excluded.includes(r.k)));
    assert.equal(b.a+b.b,b.cost);
    assert.equal(e.mealShares(x).flat().reduce((a,b)=>a+b),b.cost);
    for(const [i,row] of x.plan.entries()){
      const active=row.filter((_,j)=>state.counts[i][j]);
      assert.equal(new Set(active).size,active.length);
      assert.ok(active.every(id=>e.cooking(x,id)));
    }
    assert.deepEqual(e.generate(x).plan,x.plan);
  }
});

test('real prices are isolated between mounts and drive every calculation including generation and replacements', () => {
  assert.deepEqual(stores,['Пятёрочка','Перекрёсток','Магнит','Дикси','Чижик','Светофор','Лента','Ашан','Метро','ВкусВилл','Азбука вкуса','Яндекс Лавка','Самокат']);
  const data=feed(), st=fresh();
  assert.deepEqual(st.shops,[0,1]);
  st.shops=stores.map((_,i)=>i);
  for (const product of Object.values(data.stores[12].items)) {
    product.cost*=2;
    if (product.rate) product.rate*=2;
  }
  const live=withPrices(data,now);
  data.stores[12].items={};
  const original=live.basket(st,12);
  assert.equal(original.status,'complete');
  // Loose goods are rounded to the kopeck for each trip after multiplying.
  assert.equal(original.cost,1233690);
  assert.equal(live.basket(st,0).cost,null);
  assert.equal(basket(st,12).status,'unavailable');
  const next=live.generate({...st,limit:11800});
  assert.equal(next.store,12);
  assert.equal(live.basket(next).cost,1094309);
  const share=live.mealShares(next).flat().reduce((a,b)=>a+b,0);
  assert.equal(share,live.basket(next).cost);
  const suggestion=live.pickDinner(next);
  assert.ok(suggestion.save>0);
  const changed=structuredClone(next);
  changed.plan[suggestion.i][2]=suggestion.meal;
  assert.equal(share-live.basket(changed).cost,suggestion.save);
  assert.equal(withPrices(null,now).basket(next).cost,null);
  assert.equal(withPrices(data,now).basket(next).cost,null);
  assert.equal(live.basket(next).cost,share);
  assert.equal(withPrices(undefined,now).basket(st,0).cost,616846);
  for (const shops of [[12,12],[13],[-1],['0'],[],[...st.shops,12]]) {
    assert.throws(()=>live.generate({...st,shops}),/Выберите магазин/);
  }
});

test('partial and dated feeds retain missing items, discard unsafe values and never produce comparisons', () => {
  const data=feed(), st={...fresh(),shops:[12],store:12};
  const catalogue=data.stores[12].items;
  delete catalogue.m;
  catalogue.y.size=null;
  catalogue.o.cost=0;
  catalogue.s.u='http://example.test/curd';
  catalogue.w.age='10.12.2026';
  catalogue.p.age='11.12.2026';
  catalogue.u.age='31.11.2026';
  catalogue.a.age='19.12.2026';
  const live=withPrices(data,now);
  const b=live.basket(st), row=k=>b.rows.find(row=>row.k===k);
  assert.equal(b.status,'partial');
  assert.equal(b.found,b.required-6);
  assert.equal(b.stale,1);
  assert.deepEqual([b.a,b.b,b.cost],[null,null,null]);
  assert.equal(row('m').issue,'unavailable');
  assert.equal(row('y').issue,'size');
  assert.equal(row('y').first+row('y').next,row('y').remaining);
  assert.equal(row('o').issue,'price');
  assert.equal(row('s').issue,'source');
  assert.equal(row('s').pack.u,'');
  assert.equal(row('w').issue,null);
  assert.equal(row('w').stale,true);
  assert.equal(row('p').stale,false);
  assert.deepEqual(b.staleDates,['10.12.2026']);
  assert.equal(row('p').issue,null);
  assert.equal(row('u').issue,'date');
  assert.equal(row('a').issue,'date');
  assert.equal(live.mealShares(st),null);
  assert.equal(live.pickDinner(st),null);
  const replacement=live.generate(st);
  const adapted=live.basket(replacement);
  assert.equal(adapted.missing,false);
  assert.ok(adapted.cost>0);
  for (const row of adapted.rows) assert.ok(!row.issue && !row.missing);
  assert.deepEqual(live.basket(st),b,'the original incomplete comparison must still show no total');
  const old=withPrices(feed(),Date.UTC(2026,11,25,21)).basket(st);
  assert.equal(old.status,'complete');
  assert.equal(old.cost,withPrices(feed(),now).basket(st).cost);
  assert.equal(old.stale,old.required);
  data.stores[12].name=stores[0];
  assert.equal(withPrices(data,now).basket(st).status,'unavailable');
  const offline=withPrices(null,now);
  for (const {k,required} of b.rows) st.home[k]=required;
  assert.equal(offline.basket(st).cost,0);
  assert.equal(offline.basket(st).required,0);
});

test('loose goods respect minimum order grams after deducting pantry stock', () => {
  const data=feed(), st={...fresh(),shops:[12],store:12};
  Object.assign(data.stores[12].items.u,{size:0,cost:3790,minQty:2000,min:undefined,rate:undefined});
  const live=withPrices(data,now);
  const onion=()=>live.basket(st).rows.find(row=>row.k==='u');
  st.home.u=onion().required-250;
  const line=onion();
  assert.equal(line.first+line.next,2000);
  assert.equal(line.excess,1750);
  assert.equal(line.a+line.b,7580);
  st.home.u+=250;
  assert.equal(onion().a+onion().b,0);
  assert.equal(onion().excess,0);
});

test('family fixture has local photos, executable recipes and two sourced prices per control item', () => {
  const control=Object.values(items).filter(item=>!item.extra);
  assert.equal(control.length, 21);
  for (const item of control) {
    assert.equal(item.s.length, 2);
    for (const pack of item.s) {
      assert.ok(pack.cost > 0 && pack.age.includes('2026'));
      assert.match(pack.u, /^https:\/\/(?:5ka\.ru|(?:www\.)?perekrestok\.ru)\//);
    }
  }
  for (const [id, [, ingredients]] of dishes.entries()) {
    assert.ok(guide[id] && minutes[id] > 0);
    assert.ok(existsSync(new URL('../public' + photos[id], import.meta.url)), photos[id]);
    for (const [k, amount] of Object.entries(ingredients)) assert.ok(items[k] && amount > 0);
  }
});

test('same as the Product OS control week, including two shopping trips and a changed Wednesday dinner', () => {
  const st = fresh();
  const totals = () => st.shops.map(i => { const {cost, a, b} = basket(st, i); return [cost, a, b]; });
  assert.deepEqual(totals(), [[616846, 416931, 199915], [621045, 455913, 165132]]);
  st.plan[2][2] = 12;
  assert.deepEqual(totals().map(r => r[0]), [566238, 583867]);
});

test('fit an affordable week without changing portions, generating another week or comparing shops never mutates the original', () => {
  const st = fresh(), original = structuredClone(st);
  const a = generate(st);
  assert.deepEqual(st, original);
  assert.deepEqual(a.counts, st.counts);
  assert.deepEqual(a.shops.map(i => basket(a,i).cost), [547157, 524565]);
  const higher=generate({...st,limit:8000});
  assert.notDeepEqual(higher.plan,st.plan);
  assert.ok(basket(higher).cost>=720000 && basket(higher).cost<=760000);
  assert.notDeepEqual(generate(st, 1).plan, a.plan);
  assert.deepEqual(generate(st).plan, a.plan);
  const only = generate({...st, shops:[1]});
  assert.equal(only.store, 1);
  assert.ok(basket(only).cost <= st.limit * 100);
  const cheap = pickDinner(a);
  const changed = structuredClone(a);
  changed.plan[cheap.i][2] = cheap.meal;
  assert.equal(basket(a).cost - basket(changed).cost, cheap.save);
  assert.ok(basket(generate({...st, limit: 1})).cost > 100);
});

test('family planner respects exclusions, no oven and days off in every suggestion', () => {
  const st = fresh();
  st.noOven = true;
  st.excluded = ['m','e','s','y','c'];
  st.counts[0] = [0,0,0];
  for (const style of ['any','simple','quick','variety']) {
    const next = generate({...st, style});
    assert.ok(basket(next).rows.every(row => !st.excluded.includes(row.k)));
    for (let day=1;day<7;day++) {
      assert.equal(new Set(next.plan[day]).size, 3);
      for (let slot=0;slot<3;slot++) {
        const ids=choices(next,day,slot);
        assert.ok(!ids.includes(next.plan[day][slot]));
        for (const id of [...ids, next.plan[day][slot]]) {
          assert.ok(![9,15].includes(id));
          assert.ok(st.excluded.every(k => !dishes[id][1][k]));
        }
      }
    }
  }
  assert.throws(() => generate({...st,excluded:Object.keys(items)}), /не хватает блюд/);
  assert.throws(() => generate({...st,home:{m:-1}}), /количество/);
  assert.throws(() => generate({...st,counts:st.counts.map(()=>[0,0,0])}), /приём пищи/);
});

test('stock offsets need before rounding whole packs and a missing price never counts as a complete basket', () => {
  const st = fresh();
  st.missing = true;
  assert.ok(basket(st,0).missing);
  assert.equal(pickDinner(st,0),null);
  assert.ok(!basket(st,1).missing);
  for (const r of basket(st,0).rows) st.home[r.k]=r.required;
  assert.equal(basket(st).cost,0);
  assert.ok(!basket(st).missing);
  st.home.m -= 1;
  st.missing=false;
  const milk = basket(st).rows.find(r=>r.k==='m');
  assert.equal(milk.first+milk.next,1);
  assert.equal(milk.excess,items.m.s[0].size-1);
  assert.equal(basket(st).cost, items.m.s[0].cost);
});

test('meal shares match the whole basket at both stores, including stock, discounted packs and skipped days', () => {
  const { mealShares } = globalThis.FamilyMenuEngine;
  for (const style of ['any','simple','quick','variety']) {
    const sample = fresh();
    sample.style = style;
    sample.home = {m:350, e:3, p:600, a:115, r:1000, v:750};
    sample.counts[0] = [0,0,0];
    sample.counts[5] = [1,0,4];
    for (const seed of [0,1,7]) {
      const state = generate(sample,seed);
      for (const shop of state.shops) {
        const parts = mealShares(state,shop);
        assert.deepEqual(parts[0],[0,0,0]);
        assert.equal(parts[5][1],0);
        assert.ok(parts.flat().every(n=>Number.isSafeInteger(n) && n>=0));
        assert.equal(parts.flat().reduce((a,b)=>a+b,0),basket(state,shop).cost);
      }
    }
  }
  const other = fresh();
  other.missing = true;
  assert.equal(mealShares(other,0),null);
  assert.ok(mealShares(other,1));
  for (const r of basket(other).rows) other.home[r.k]=r.required;
  assert.ok(mealShares(other).flat().every(n=>n===0));
});

test('family metrics count only first matched outcomes after start and preserve old MAX bridge versions', () => {
  const since='2026-12-01T00:00:00Z', date='2026-12-18T10:00:00Z', flow_id=randomUUID();
  const row = outcome=>({event:'workspace_interaction',user_id:1,step:'other',created_at:date,flow_id,
    duration_ms:outcome==='started'?null:500,detail_json:JSON.stringify({kind:'family_generate',outcome})});
  const events=[{...row('started'),created_at:since,flow_id:randomUUID()},row('started'),row('visible'),row('visible'),{...row('visible'),user_id:2}];
  for(const old of [workspaceInteractionReport(events,since),workspaceInteractionReport(events,since,since)]) {
    assert.ok(validWorkspaceInteractions(old));
    assert.ok(!Object.hasOwn(old.kinds,'family_generate'));
  }
  const report=workspaceInteractionReport(events,since,since,date);
  assert.ok(validWorkspaceInteractions(report));
  assert.deepEqual(report.kinds.family_generate,{started:1,visible:2,matchedVisible:1,cancelled:0,errors:0,unmatchedOutcomes:1,visibleTiming:{samples:1,p50:500,p95:500}});
  assert.equal(validWorkspaceInteractions({...report,familyMenuSince:'?'}),false);
  assert.equal(validWorkspaceInteractions({...report,kinds:{...report.kinds,unknown:{}}}),false);
  const client={event:'workspace_interaction',kind:'family_check',step:'other',outcome:'started',flowId:flow_id};
  for (const key of ['budget','products','excluded','home','phone','names']) assert.throws(()=>workspaceEventFields({...client,[key]:'private'}));
  assert.throws(()=>workspaceEventFields({...client,kind:'family_other'}));
});

test('two flows can complete on the same visible result without counting hidden elements or duplicate events', () => {
  const rows=[], callbacks={}, window={addEventListener:(name,fn)=>{callbacks[name]=fn;},RecipeAnalytics:{
    event:(event,step,extra)=>{const row={event,step,...extra};workspaceEventFields(row);rows.push(row);},
    visible:el=>el.shown
  }};
  runInNewContext(readFileSync(new URL('../public/family-menu-analytics.js',import.meta.url),'utf8'),{window,crypto:{randomUUID},requestAnimationFrame:fn=>fn()});
  const a=window.FamilyMenuAnalytics, el={isConnected:true,shown:false};
  const flow=a.start('plan');
  a.visible(flow,el);a.visible(a.start('generate'),el);
  assert.equal(rows.length,2);
  el.shown=true;callbacks.visibilitychange();callbacks.scroll();
  a.end(flow,'cancelled');
  assert.deepEqual(rows.map(r=>r.outcome),['started','started','visible','visible']);
  a.end(a.start('swap'),'cancelled');a.end(a.start('setup'),'error');
  assert.deepEqual(rows.slice(-4).map(r=>r.outcome),['started','cancelled','started','error']);
  assert.equal(a.start('unknown'),null);
});
