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

test('family fixture has local photos, executable recipes and two sourced prices per item', () => {
  assert.equal(Object.keys(items).length, 21);
  for (const item of Object.values(items)) {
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
  assert.deepEqual(a.shops.map(i => basket(a,i).cost), [560209, 585020]);
  assert.deepEqual(generate({...st,limit:8000}).plan, st.plan);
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
