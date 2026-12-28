// Same code on the landing and the order server. Shift menu rotation only,
// never the age of an offer. All money is in integer kopecks.
globalThis.FamilySavings = function familySavings(prices,now=Date.now()) {
  const D=globalThis.FamilyMenuData;
  const weekly=Array.from({length:4},(_,i)=>globalThis.FamilyMenuEngine.withPrices(prices,now,i));
  const engine=weekly[0];
  const shops=[6,0,1,2,7,3,4,8,5,10,9,11,12];
  const keep=new Set('o h v flour r g q l f pinkSalmon peas'.split(' '));
  function portion(pack,need,store,trip){
    if(need<=0)return null;
    const n=pack.size?Math.ceil(need/pack.size):Math.max(need,pack.minQty||0);
    const rate=pack.min&&n>=(pack.size?pack.min:1000*pack.min)?pack.rate:pack.cost;
    const cost=pack.size?n*rate:Math.round(n*rate/1000);
    if(!Number.isSafeInteger(cost)||cost<=0)return null;
    return {n,qty:n*(pack.size||1),cost,store,trip,pack};
  }
  function line(row,start,early,late) {
    const first=portion(early.pack,start,early.id,0);
    const rest=row.remaining-(first?.qty||0);
    const next=portion(late.pack,rest,late.id,1);
    if((start>0&&!first)||(rest>0&&!next))return null;
    const purchases=[first,next].filter(Boolean);
    return {k:row.k,used:row.used,required:row.required,purchases,
      excess:purchases.reduce((s,p)=>s+p.qty,0)-row.remaining,
      cost:purchases.reduce((s,p)=>s+p.cost,0)};
  }
  const total=rows=>rows.reduce((s,r)=>s+r.cost,0);
  function routes(plan,home,ids) {
    const state={...plan,home}, demand=engine.need(state);
    const baskets=new Map(ids.map(i=>[i,engine.basket(state,i)]));
    const base=ids[0], basket=baskets.get(base);
    const coverage=ids.map(id=>{const b=baskets.get(id);return {id,cost:b.cost,found:b.found,required:b.required,staleDates:b.staleDates}});
    if(basket.missing)return {missing:true,coverage,rows:basket.rows.filter(r=>r.missing)};
    const rows=basket.rows.map(r=>{
      const start=D.items[r.k].split?Math.max(0,demand[r.k][0]-r.used):r.remaining;
      const at=id=>({id,pack:baskets.get(id).rows.find(x=>x.k===r.k).pack});
      const normal=line(r,start,at(base),at(base));
      if(normal.cost!==r.a+r.b)throw Error('Не удалось сверить стоимость упаковок.');
      return {r,normal,start,at};
    });
    const main={id:base,cost:basket.cost,rows:rows.map(x=>x.normal)};
    const singles=[main], pairs=[];
    for(const id of ids.slice(1)){
      const second=baskets.get(id);
      if(!second.missing){
        const alt=rows.map(({r,start,at})=>line(r,start,at(id),at(id)));
        if(total(alt)!==second.cost)throw Error('Проверьте цены второго магазина.');
        singles.push({id,cost:second.cost,rows:alt});
      }
      for(const when of [0,1]){
        const mix=rows.map(({r,normal,start,at},n)=>{
          if(!r.remaining||second.rows[n].missing)return normal;
          const split=line(r,start,at(when?base:id),at(when?id:base));
          return split && split.cost<normal.cost?split:normal;
        });
        const stores=new Set(mix.flatMap(r=>r.purchases.map(p=>p.store)));
        if(stores.size===2)pairs.push({id:base,other:id,when,rows:mix,cost:total(mix)});
      }
    }
    const byCost=(a,b)=>a.cost-b.cost;
    const single=singles.sort(byCost)[0];
    const winner=[single,...pairs].sort(byCost)[0];
    for(const cart of new Set([main,single,winner])){
      cart.staleDates=engine.staleDates(cart.rows.flatMap(r=>r.purchases.map(p=>p.pack)));
    }
    return {main,single,winner,coverage,missing:false};
  }
  function carry(previous,cart){
    const stock={...previous};
    for(const r of cart.rows){
      stock[r.k]=Math.max(0,(stock[r.k]||0)-r.used)+(keep.has(r.k)?r.excess:0);
    }
    return stock;
  }
  function planWeeks(state) {
    const primary=state.store;
    const request={...state,shops:[primary]};
    const plans=[];
    for(const [n,e] of weekly.entries()){
      const plan=e.generate({...request,home:n?{}:{...state.home}},0,plans);
      plans.push({...plan,home:{},store:primary,shops:[primary]});
    }
    return plans;
  }
  function compare(plans,home,ids) {
    let a={...home},b={...home};
    const weeks=[];
    for(const plan of plans){
      const simple=routes(plan,a,[ids[0]]);
      const result=routes(plan,b,ids);
      if(simple.missing||result.missing){
        if(!weeks.length)return {...result,missing:true,plan};
        break;
      }
      const baseline=simple.main, chosen=result.winner;
      weeks.push({...result,plan:{...plan,home:{...b}},baseline,chosen,delta:baseline.cost-chosen.cost});
      a=carry(a,baseline); b=carry(b,chosen);
    }
    const amount=weeks.length===4?weeks.reduce((s,w)=>s+w.delta,0):null;
    // Only the two actual routes enter the four-week difference.
    const staleDates=[...new Set(weeks.flatMap(w=>[...w.baseline.staleDates,...w.chosen.staleDates]))];
    return {weeks,amount,missing:false,staleDates};
  }

  function calculate(state) {
    const ids=[state.store,...state.shops.filter(i=>i!==state.store)];
    return compare(planWeeks(state),state.home,ids);
  }
  function quote(report) {
    if(report.missing||report.weeks.length!==4)return null;
    return report.weeks.map(({baseline,chosen})=>[baseline.cost,chosen.cost,chosen.id,chosen.other??null,chosen.when??null]);
  }
  // Store the server's receipt, never a client-provided list. Keep dated product
  // descriptions so a catalogue refresh cannot change a paid order on reopening.
  function pack(report){
    const products=[], ids=new Map();
    const weeks=report.weeks.map(({plan,chosen,baseline})=>{
      const list=chosen.rows.flatMap(row=>row.purchases.map(p=>{
        const key=row.k+'-'+p.store;
        if(!ids.has(key)){
          ids.set(key,products.length);
          const {size,label,cost,min,rate,minQty,age,stale}=p.pack;
          products.push([row.k,p.store,{size,label,cost,min,rate,minQty,age,stale}]);
        }
        return [ids.get(key),p.trip,p.n,p.cost];
      }));
      return {plan:plan.plan,home:plan.home,base:baseline.cost,list};
    });
    return {version:1,date:engine.info.date,products,weeks};
  }
  return {engine,shops,planWeeks,compare,calculate,quote,pack,routes,carry};
};

// Rehydrate only the server-validated order. The catalogue can change after
// checkout. Original lists therefore use their original prices and sizes.
globalThis.FamilyReceipt = function familyReceipt(planner,payload) {
  const {bundle,state}=payload, E=planner.engine;
  const initial=index=>({...state,plan:bundle.weeks[index].plan,home:bundle.weeks[index].home});
  const same=(s,index)=>JSON.stringify([s.plan,s.home,s.shops,s.store,s.counts])===
    JSON.stringify([bundle.weeks[index].plan,bundle.weeks[index].home,state.shops,state.store,state.counts]);
  function basket(s,index){
    const needs=E.need(s);
    const rows=Object.entries(needs).map(([k,[early,late]])=>{
      const required=early+late,used=Math.min(s.home[k]||0,required);
      return {k,required,used,remaining:required-used,first:0,next:0,a:0,b:0,packs:[],locations:[],excess:used-required};
    });
    const append=(key,store,trip,pack,n,cost)=>{
      const row=rows.find(r=>r.k===key);
      row.packs[trip]=pack;row.locations[trip]=store;
      row[trip?'next':'first']=n;row[trip?'b':'a']=cost;
      row.excess+=n*(pack.size||1);
    };
    const original=same(s,index);
    if(original){
      for(const [id,trip,n,cost] of bundle.weeks[index].list){
        const [key,store,pack]=bundle.products[id];
        append(key,store,trip,pack,n,cost);
      }
    }else{
      const next=planner.routes(s,s.home,[s.store,...s.shops.filter(i=>i!==s.store)]);
      if(next.missing)return E.basket(s);
      for(const r of next.winner.rows)for(const p of r.purchases)append(r.k,p.store,p.trip,p.pack,p.n,p.cost);
    }
    const a=rows.reduce((n,r)=>n+r.a,0),b=rows.reduce((n,r)=>n+r.b,0);
    const stores=[...new Set(rows.flatMap(r=>r.locations).filter(Number.isInteger))];
    const required=rows.filter(r=>r.remaining>0).length;
    const staleDates=E.staleDates(rows.flatMap(r=>r.packs));
    return {rows,a,b,cost:a+b,original,stores,required,found:required,missing:false,status:'complete',staleDates};
  }
  return {initial,same,basket};
};
