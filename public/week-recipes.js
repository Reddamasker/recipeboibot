// Personal recipe IDs stay separate from the numbered, immutable store
// calculation. Every view projects the same choices and dated calendar entries.
(() => {
  const D=globalThis.FamilyMenuData,P=globalThis.MenuProducts;
  const slots=['breakfast','lunch','dinner'],norm=P.normalize;
  const titleOf=r=>norm(r.title);
  const familyId=r=>/^dinner-choice:weekdish-(\d+)$/.exec(r.sourceKey||'')?.[1];
  function familyRecipe(id,engine,state){
    const [title,values]=D.dishes[id],guide=engine.cooking(state,id)?.guide||D.guide[id];
    return {id:'weekdish-'+id,title,totalMinutes:D.minutes[id],servings:1,thumbnailUrl:D.photos[id],sourceName:'Меню на неделю',
      ingredients:Object.entries(values).map(([k,quantity])=>({name:D.items[k].name,quantity,unit:D.items[k].unit})),
      steps:guide.split(/\.\s+(?=[А-ЯЁ])/),tags:[],warnings:[]};
  }
  function amounts(recipe,n){
    const known={},unknown=[],estimates=new Set();
    const ok=Number(recipe.servings)>0&&Number(n)>0;
    for(const row of recipe.ingredients||[]){
      const value=P.convert(row);
      if(value.water)continue;
      if(ok&&value.amount){
        if(value.approx)estimates.add(value.key);
        const q=value.amount*n/recipe.servings;
        known[value.key]=(known[value.key]||0)+q;
      }else{
        const amount=Number(String(value.quantity).replace(',','.'));
        const qty=ok&&amount>0?+(amount*n/recipe.servings).toFixed(2):value.quantity;
        const text=[qty,value.unit].filter(Boolean).join(' ');
        unknown.push({name:value.name||'Уточни продукт',text:!ok?'Уточни порции':!text?'По вкусу':text});
      }
    }
    if(!Object.keys(known).length&&!unknown.length)unknown.push({name:recipe.title,text:'Проверь состав'});
    return {known,unknown,estimates};
  }
  function create({recipes,metadata,entries,dates,engine,catalog=[]}){
    const library=recipes.filter(r=>r.status==='ready'&&!r.previewOnly&&Array.isArray(r.ingredients));
    const byId=new Map(library.map(r=>[r.id,r]));
    const authored=new Map(library.filter(r=>r.sourceKey?.startsWith('dinner-choice:seed:')).map(r=>[r.sourceKey.slice(14),r]));
    for(const recipe of catalog)byId.set(recipe.id,authored.get(recipe.id)||recipe);
    const pinned=r=>!!metadata[r.id]?.pinned;
    const savedFamily=new Map(library.filter(r=>familyId(r)!==undefined).map(r=>[Number(familyId(r)),r]));
    const ownTitles=new Set(library.map(titleOf));
    const fixed=new Set(), manual=[];
    for(const entry of entries){
      const i=dates.indexOf(entry.date),j=slots.indexOf(entry.meal);
      if(i<0)continue;
      if(j>=0)fixed.add(i+'-'+j);
      if(entry.kind==='recipe'){
        const r=byId.get(entry.recipeId);
        manual.push({entry,i,j,recipe:r,n:entry.servings||r?.servings,amounts:r?amounts(r,entry.servings||r.servings):null});
      }
    }
    const custom=s=>!!(fixed.size||manual.length||Object.keys(s.picks||{}).length||s.manualOnly);
    function cell(s,i,j){
      const key=i+'-'+j, n=s.counts[i][j];
      if(!n||s.manualOnly||fixed.has(key))return null;
      if(Object.hasOwn(s.picks||{},key)){
        const id=s.picks[key],r=byId.get(id);
        return r?{recipe:r,n,i,j,personal:true,fromCatalog:r.id.startsWith('seed:')}:null;
      }
      const id=s.plan[i][j];
      return {id,n,i,j};
    }
    function details(s,i,j){
      const c=cell(s,i,j);
      if(!c)return null;
      if(c.personal)return c.recipe.id.startsWith('seed:')?{...c,catalogId:c.recipe.id.slice(5)}:c;
      const canonical=familyRecipe(c.id,engine,s);
      const saved=savedFamily.get(c.id);
      // The order's original recipe remains stable until a user chooses the
      // edited personal version. Link metadata only while contents still match.
      const linked=saved&&JSON.stringify(saved.ingredients.map(r=>[r.name,r.quantity,r.unit]))===
        JSON.stringify(canonical.ingredients.map(r=>[r.name,r.quantity,r.unit]))&&saved.title===canonical.title&&Number(saved.servings)===1;
      return {...c,recipe:linked?{...canonical,...saved,steps:canonical.steps}:canonical,catalogId:linked?null:canonical.id};
    }
    function project(s,shop=s.store){
      const groups={},parts=[],unknown=[],estimates=new Set();
      function add(i,j,key,data){
        for(const k of data.estimates||[])estimates.add(k);
        for(const [k,q] of Object.entries(data.known)){
          const amount=Math.round(q*100000)/100000;
          if(!amount)continue;
          const part=i<4?0:1;
          (groups[k]??=[0,0])[part]+=amount;
          parts.push({k,i,j,key,amount});
        }
        for(const row of data.unknown)unknown.push({...row,key,part:i<4?0:1});
      }
      for(const row of manual)if(row.amounts)add(row.i,row.j,row.entry.id,row.amounts);
      s.counts.forEach((row,i)=>row.forEach((_,j)=>{
        const c=cell(s,i,j);
        if(c)add(i,j,i+'-'+j,c.personal?amounts(c.recipe,c.n):
          {known:Object.fromEntries(Object.entries(D.dishes[c.id][1]).map(([k,q])=>[k,q*c.n])),unknown:[]});
      }));
      for(const [k,row] of Object.entries(groups)){
        for(let i=0;i<2;i++)row[i]=+row[i].toFixed(5);
        if(P.catalog[k].unit==='шт.')for(let i=0;i<2;i++)row[i]=Math.ceil(row[i]);
      }
      const b=engine.basket(s,shop,groups);
      b.unknown=unknown;b.estimates=[...estimates];
      b.partial=b.rows.reduce((total,row)=>total+(row.a||0)+(row.b||0),0);
      if(unknown.length){
        b.a=b.b=b.cost=null;b.missing=true;b.required+=unknown.length;b.empty=false;
        b.status=b.found?'partial':'unavailable';
      }
      if(!b.missing){
        const shares=s.counts.map(()=>[0,0,0]),byEntry={};
        for(const row of b.rows){
          const matches=parts.filter(p=>p.k===row.k);
          const total=matches.reduce((v,p)=>v+p.amount,0);
          let used=0,previous=0;
          for(const p of matches){
            used+=p.amount;
            const cost=Math.round((row.a+row.b)*used/total);
            shares[p.i][Math.max(p.j,0)]+=cost-previous;
            byEntry[p.key]=(byEntry[p.key]||0)+cost-previous;previous=cost;
          }
        }
        b.shares=shares;b.byEntry=byEntry;
      }
      return b;
    }
    const recipesRanked=library.slice().sort((a,b)=>Number(pinned(b))-Number(pinned(a))||
      (metadata[b.id]?.rating||0)-(metadata[a.id]?.rating||0)||String(b.createdAt||'').localeCompare(String(a.createdAt||'')));
    function compatible(r,s,j,auto){
      const name=titleOf(r),description=[name,...(r.tags||[])].join(' ').toLowerCase();
      const info=amounts(r,1);
      if(s.excluded.some(k=>Object.hasOwn(info.known,k)||r.ingredients.some(x=>P.convert(x).key===k)))return false;
      if(!auto)return true;
      if(!r.steps?.length||!(r.servings>0)||!r.ingredients.length||metadata[r.id]?.rating===1)return false;
      if(info.unknown.length&&(!s.allowIncomplete||s.excluded.length))return false;
      const original=familyId(r);
      if(original!==undefined&&(!engine.suitable(Number(original),j)||!engine.cooking(s,Number(original))))return false;
      if(s.style==='quick'&&(!(r.totalMinutes||r.cookMinutes)||(r.totalMinutes||r.cookMinutes)>30))return false;
      if(s.style==='simple'&&r.ingredients.length>7)return false;
      if(original!==undefined&&r.title===D.dishes[original]?.[0])return true;
      if(/десерт|коктейл|лимонад|напиток|заготовк|маринад|варенье|соус$|заправка|приправа|смузи|компот|печенье|пирожное|торт(?: |$)/.test(description))return false;
      const breakfast=/завтрак|каша|овсянк|омлет|яичниц|сырник|оладь|блин|бутерброд|гранола|скрэмбл/.test(description);
      if(breakfast!==(j===0)||j===2&&/суп|борщ|щи |обед/.test(description))return false;
      if(j===1&&/ужин/.test(description)&&!/обед/.test(description))return false;
      const text=norm(r.steps.map(x=>x.text||x).join(' '));
      const tools={oven:/духов|выпека|запека|противен/,stove:/сковород|кастрюл|жарьте|обжар|на огне|варите|вскипят|плит[аеу]/,
        microwave:/микроволн|свч/,multi:/мультивар/,grill:/грил/,steam:/паровар/,airfryer:/аэрогрил/};
      const devices=engine.devices(s);
      if(Object.entries(tools).some(([d,pattern])=>!devices.includes(d)&&pattern.test(text)))return false;
      if(!devices.includes('stove')&&!/салат|бутерброд|без готовки/.test(description)&&!Object.values(tools).some(p=>p.test(text)))return false;
      return true;
    }
    function alternatives(s,i,j,auto=false){
      const previous=details(s,i,j)?.recipe?.id;
      return recipesRanked.filter(r=>r.id!==previous&&compatible(r,s,j,auto));
    }
    function choose(s,i,j,id){
      const key=i+'-'+j;
      if(typeof id==='string'){(s.picks??={})[key]=id;}
      else {s.plan[i][j]=id;if(s.picks)delete s.picks[key];}
    }
    function generate(s,seed){
      const mode=s.sourceMode||'mix';
      const next={...s,picks:{},sourceMode:mode,manualOnly:false,plan:s.plan.map(row=>row.slice())};
      const free=[];
      for(let i=0;i<7;i++)for(let j=0;j<3;j++)if(s.counts[i][j]&&!fixed.has(i+'-'+j))free.push([i,j]);
      if(!free.length)return next;
      if(mode==='mine'){
        for(const [i,j] of free)choose(next,i,j,'');
      }else{
        const counts=s.counts.map((row,i)=>row.map((n,j)=>fixed.has(i+'-'+j)?0:n));
        const generated=engine.recommend({...next,counts},seed);
        next.plan=generated.plan;next.store=generated.store;
      }
      const occupied=new Set(manual.filter(x=>x.recipe).map(x=>titleOf(x.recipe)));
      // Reserve manual titles and avoid recommending a saved dish in discovery mode.
      const used=new Set(occupied);
      for(const [i,j] of free){
        const id=next.plan[i][j],title=norm(D.dishes[id][0]);
        if(mode==='mine')continue;
        if(occupied.has(title)||mode==='new'&&ownTitles.has(title)){
          const alt=engine.choices(next,i,j).find(k=>{
            const t=norm(D.dishes[k][0]);return !occupied.has(t)&&!used.has(t)&&!ownTitles.has(t);
          });
          choose(next,i,j,alt??'');
        }
        if(next.picks[i+'-'+j]!=='')used.add(norm(D.dishes[next.plan[i][j]][0]));
      }
      const cap=s.limit*100;
      let current=project(next);
      const extras=mode==='mine'?[]:catalog.filter(r=>!ownTitles.has(titleOf(r))&&!used.has(titleOf(r)));
      // Vary catalogue suggestions by week/redo, and leave space for the
      // family selection. Personal recipes always have first choice.
      const offset=extras.length?Math.abs(Math.trunc(Date.parse(dates[0])/604800000)+seed*13)%extras.length:0;
      const candidates=[...(mode==='new'?[]:recipesRanked),...extras.slice(offset),...extras.slice(0,offset)];
      let added=0;
      for(const recipe of candidates){
        const fromCatalog=recipe.id.startsWith('seed:');
        if(fromCatalog&&added>=4)break;
        const name=titleOf(recipe);
        if(occupied.has(name))continue;
        const eligible=[];
        const fitting=free.filter(([i,j])=>!next.picks[i+'-'+j]&&(eligible[j]??=compatible(recipe,next,j,true)));
        if(!fitting.length)continue;
        const same=fitting.find(([i,j])=>norm(D.dishes[next.plan[i][j]][0])===name);
        const options=mode==='mine'?fitting.slice(0,1):same?[same]:fitting;
        let best;
        for(const [i,j] of options){
          const trial={...next,picks:{...next.picks,[i+'-'+j]:recipe.id}};
          let b=project(trial),store=trial.store;
          if(b.missing||b.cost>cap)for(const shop of trial.shops){
            if(shop===trial.store)continue;
            const candidate=project(trial,shop);
            if(!candidate.missing&&(b.missing||candidate.cost<b.cost)){b=candidate;store=shop;}
          }
          if(b.missing&&!s.allowIncomplete)continue;
          const cost=b.cost??b.partial;
          if(cost>cap&&(!current.cost||cost>=current.cost))continue;
          if(!best||best.b.missing&&!b.missing||b.missing===best.b.missing&&cost<best.cost)best={i,j,cost,b,store};
        }
        if(best){
          if(fromCatalog)added++;
          choose(next,best.i,best.j,recipe.id);
          next.store=best.store;occupied.add(name);current=best.b;
        }
      }
      return next;
    }
    function clean(s){
      for(const [k,id] of Object.entries(s.picks||{}))if(id&&!byId.has(id))s.picks[k]='';
    }
    return {byId,fixed,manual,custom,project,cell,details,generate,choose,alternatives,ownTitles,clean};
  }
  globalThis.WeekRecipes=Object.freeze({create,amounts,familyRecipe});
})();
