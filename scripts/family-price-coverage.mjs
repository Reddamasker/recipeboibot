// Read a public /api/family-menu/catalog response offline. Never load a bot or the order database.
import {readFile} from 'node:fs/promises';
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';
import '../public/family-savings.js';

export function coverage(feed) {
  const {items,dishes,stores}=globalThis.FamilyMenuData;
  const keys=Object.keys(items), now=Date.parse(feed?.asOf);
  if(!Number.isFinite(now) || feed?.region!=='Москва' || feed.stores?.length!==stores.length ||
     stores.some((name,i)=>feed.stores[i]?.name!==name || !feed.stores[i]?.items))
    throw Error('Expected a dated Moscow family menu catalog');
  const S=globalThis.FamilySavings(feed,now), E=S.engine;
  const meals=dishes.map((_,id)=>{
    const slot=[0,1,2].find(j=>E.suitable(id,j));
    if(slot===undefined)throw Error('Missing meal slot for recipe '+id);
    const state=E.fresh();
    state.counts=state.counts.map(()=>[0,0,0]);
    state.plan[0][slot]=id;
    state.counts[0][slot]=3;
    return state;
  });
  const result=stores.map((name,store)=>{
    const priced=keys.filter(k=>E.offer(store,k)?.pack&&!E.offer(store,k).issue);
    const missing=keys.filter(k=>!priced.includes(k)).map(k=>items[k].name);
    const stale=priced.filter(k=>E.offer(store,k).pack.stale).length;
    const complete=meals.filter(state=>E.basket(state,store).cost>0).length;
    // The sample menu is an independent measure. Unknown weeks cannot count as zero dishes.
    const request={...E.fresh(),store,shops:[store],limit:5900};
    let distinct=null;
    if(!E.unavailableMeals(request).length && complete){
      const report=S.calculate(request);
      if(S.quote(report)?.length===4)
        distinct=new Set(report.weeks.flatMap(w=>w.plan.plan.flat())).size;
    }
    return {name,priced:priced.length,stale,complete,distinct,missing};
  });
  return {asOf:feed.asOf,ingredients:keys.length,recipes:dishes.length,stores:result};
}

if(import.meta.main) {
  if(process.argv.length!==3)throw Error('Usage: node scripts/family-price-coverage.mjs catalog.json');
  console.log(JSON.stringify(coverage(JSON.parse(await readFile(process.argv[2],'utf8'))),null,2));
}
