import test from 'node:test';
import assert from 'node:assert/strict';
import feed from '../src/family-web/moscow-20261218.json' with {type:'json'};
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';
import '../public/family-savings.js';
import {withExtraPrices} from '../src/family-prices.js';
import {build} from '../src/family-web/build.mjs';
const now=Date.parse(feed.asOf);
const prices=withExtraPrices(feed,now);
const S=FamilySavings(prices,now),E=S.engine;
const state={...E.fresh(),store:6,shops:[6,7]};
const plans=S.planWeeks(state);
const sum=(items,get)=>items.reduce((s,x)=>s+get(x),0);
test('classic online page retains the actual checkout and has no demo unlock, recipes or net-access caption in the markup',()=>{
  for(const mode of ['live','preview','test']){
    const html=build({online:true,mode,ads:mode==='live',berry:false});
    const markup=html.split('<script>')[0];
    assert.ok(markup.includes('<h1>Меню на троих<br>на всю неделю<br><em>за 4 744 ₽</em></h1>'));
    const lead=markup.match(/<p class="lede">([^<]+)<\/p>/)?.[1];
    assert.ok(lead?.startsWith('Соберём завтраки, обеды и ужины для вашей семьи.'));
    assert.doesNotMatch(lead,/по ценам на|18 декабря/);
    assert.ok(markup.includes('Сравним цены в ваших магазинах'));
    assert.ok(markup.includes('href="#compare"') && markup.includes('id="ex-both"'));
    assert.match(markup,/id="payment"/);
    assert.match(markup,/id="resume-order"/);
    assert.doesNotMatch(html,/После оплаты доступа останется|Пробный просмотр|data-bought|id="unlock"|id="week-view"/);
    assert.doesNotMatch(markup,/data-dish|data-recipe|data-week|id="reader"/);
  }
});
test('mobile hero reserves the photo width for its absolutely positioned receipt in WebKit',()=>{
  const html=build({online:true,mode:'live',berry:false});
  const mobile=html.split('@media(max-width:760px){')[1].split('@media')[0];
  const visual=mobile.match(/\.visual\s*\{([^}]+)\}/)?.[1];
  assert.match(visual,/(?:^|;)\s*width:\s*100%\s*(?:;|$)/);
  assert.match(visual,/(?:^|;)\s*min-width:\s*0\s*(?:;|$)/);
  assert.match(visual,/aspect-ratio:\s*1\.2\b/);
});
test('four weeks rotate without ageing prices or spending stock repeatedly',()=>{
  const initial={...state,excluded:['f'],home:{v:1000},counts:Array.from({length:7},(_,i)=>[0,0,i<5?4:0])};
  const r=S.calculate(initial);
  assert.equal(r.weeks.length,4);
  assert.equal(r.amount,sum(r.weeks,w=>w.baseline.cost-w.chosen.cost));
  assert(new Set(r.weeks.map(w=>JSON.stringify(w.plan.plan))).size>1);
  assert(r.weeks.every(({plan})=>!E.need(plan).f&&sum(plan.counts.flat(),v=>v)===20));
  assert.equal(r.weeks[1].plan.home.v,1000-sum(E.need(r.weeks[0].plan).v||[],v=>v));
  assert.equal(S.compare(plans,{},[6]).amount,0);
  assert.equal(S.compare(plans.slice(0,3),{},[6,7]).amount,null);
  assert.equal(S.quote(S.compare(plans.slice(0,3),{},[6,7])),null);
  const home=Object.fromEntries(Object.keys(FamilyMenuData.items).map(k=>[k,99999]));
  const covered=S.compare(plans,home,[6,7]);
  assert.equal(covered.amount,0);assert(covered.weeks.every(w=>!w.chosen.cost&&w.chosen.other===undefined));
});
test('every complete pair preserves quantities, discounts, trip counts and the cheaper single option',()=>{
  let split=0,switches=0,unchanged=0;
  for(const a of S.shops){
    const weeks=S.planWeeks({...state,store:a,shops:[a]});
    for(const b of S.shops.filter(i=>i!==a)){
      const r=S.compare(weeks,{},[a,b]);
      if(r.missing){assert.equal(S.quote(r),null);continue;}
      for(const w of r.weeks){
        const c=w.chosen;
        assert(c.cost<=w.single.cost&&w.single.cost<=w.main.cost);
        if(c.other!==undefined){assert(c.cost<w.single.cost);split++}
        else if(c.id!==a)switches++;
        else unchanged++;
        const moved=new Set();
        for(const row of c.rows){
          assert(row.used+sum(row.purchases,p=>p.qty)>=row.required);
          assert.equal(sum(row.purchases,p=>p.cost),row.cost);
          for(const p of row.purchases){
            assert([a,b].includes(p.store)&&Number.isSafeInteger(p.cost)&&p.cost>0);
            if(p.store===c.other)moved.add(p.trip);
          }
        }
        assert(moved.size<=1);
        assert.equal(sum(c.rows,r=>r.cost),c.cost);
        assert.deepEqual(c.rows.map(t=>[t.k,t.required]),w.baseline.rows.map(t=>[t.k,t.required]));
      }
    }
  }
  assert(split&&switches&&unchanged);
});
test('one outdated purchase marks a mixed basket without marking unused stores or pantry stock',()=>{
  const data=structuredClone(prices),plan=plans[0];
  const k=Object.keys(E.need(plan)).find(key=>!FamilyMenuData.items[key].split);
  const old={...data.stores[6].items[k],cost:100,age:'01.01.2020'};
  data.stores[7].items={[k]:old};
  const s=FamilySavings(data,now), home={};
  const r=s.routes(plan,home,[6,7]);
  assert.equal(r.winner.other,7);
  assert.ok(r.winner.cost>0 && r.winner.cost<r.main.cost);
  assert.deepEqual(r.winner.staleDates,[old.age]);
  assert.deepEqual(r.main.staleDates,[]);
  assert.deepEqual(s.compare([plan],home,[6,7]).staleDates,[old.age]);
  assert.deepEqual(s.routes(plan,{[k]:999999},[6,7]).winner.staleDates,[]);
  data.stores[7].items[k]={...old,cost:1000000};
  assert.deepEqual(FamilySavings(data,now).compare([plan],home,[6,7]).staleDates,[]);
});

test('an absent price is never a free purchase, even in a mixed cart',()=>{
  const data=structuredClone(prices),k=Object.keys(E.need(plans[0]))[0];
  delete data.stores[7].items[k];
  const s=FamilySavings(data,now);
  assert(s.routes(plans[0],{},[7,6]).missing);
  const r=s.routes(plans[0],{},[6,7]);
  assert.equal(r.coverage[1].cost,null);
  assert(r.winner.rows.find(v=>v.k===k).purchases.every(p=>p.store===6));
});
test('a pre-change paid list without observation dates never picks up new prices, dates or warnings',()=>{
  const report=S.calculate(state), bundle=S.pack(report);
  for(const [,,p] of bundle.products){delete p.age;delete p.stale;}
  const payload=JSON.parse(JSON.stringify({state:{...report.weeks[0].plan,shops:state.shops},bundle}));
  const original=JSON.stringify(payload);
  const newer=structuredClone(prices);
  for(const shop of newer.stores)for(const p of Object.values(shop.items))p.cost+=11111;
  const reader=FamilyReceipt(FamilySavings(newer,now+45*86400000),payload);
  for(const [i,w] of report.weeks.entries()){
    const b=reader.basket(reader.initial(i),i);
    assert.equal(b.cost,w.chosen.cost);
    assert.deepEqual(b.staleDates,[]);
    assert.ok(b.rows.every(r=>r.packs.every(p=>!p.age)));
  }
  assert.equal(JSON.stringify(payload),original);
});

test('a paid quote survives catalogue loss with the original amounts, packs and per-meal shares',()=>{
  const report=S.calculate(state);
  const payload=JSON.parse(JSON.stringify({state:{...report.weeks[0].plan,shops:state.shops},bundle:S.pack(report)}));
  const reader=FamilyReceipt(FamilySavings(null,now+14*86400000),payload);
  assert(Buffer.byteLength(JSON.stringify(payload))<65536);
  for(const [i,w] of report.weeks.entries()){
    const s=reader.initial(i),b=reader.basket(s,i);
    assert.equal(b.cost,w.chosen.cost);assert.equal(b.a+b.b,b.cost);
    assert.equal(sum(E.mealShares(s,s.store,b).flat(),x=>x),b.cost);
    for(const r of b.rows){
      assert(r.excess>=0);
      for(const p of w.chosen.rows.find(x=>x.k===r.k).purchases){
        assert.equal(r.locations[p.trip],p.store);
        assert.equal(r.packs[p.trip].label,p.pack.label);
        assert.equal(p.trip?r.next:r.first,p.n);
      }
    }
  }
});
