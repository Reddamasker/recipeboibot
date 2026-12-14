import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogSearch,catalogRecipe,catalogDaily,catalogPreview} from '../src/web-catalog.js';
import {matchesDiscovery} from '../src/catalog-discovery.js';
const search=p=>catalogSearch(new URLSearchParams(p));
const all=p=>Array.from({length:search(p).pages},(_,i)=>search({...p,page:String(i+1)}).recipes).flat();
test('draft and applied counts agree and the proposed change really restores exactly that many cards',()=>{
 const forecast=p=>catalogPreview(new URLSearchParams(p));
 const cuisine={cuisines:'belarusian'},pan={...cuisine,method:'pan'},batch={...pan,occasion:'batch'};
 assert.deepEqual([cuisine,pan,batch].map(p=>forecast(p).total),[19,7,0]);
 assert.deepEqual(forecast(batch).suggestion,{group:'occasion',id:'batch',label:'На несколько дней',total:7});
 const peas={q:'оливе',include:'горох'};
 assert.deepEqual(forecast(peas),{total:3});
 assert.equal(forecast({...peas,include:'гречка,горох'}).suggestion.id,'гречка');
 for(const p of [{},pan,batch,peas,{...peas,method:'pan'},{...peas,include:'гречка,горох'},{...peas,cuisine:'japanese'},{...peas,time:'10'},
    {...peas,method:'oven,pan'},{...peas,saved:'ru-vinegret'},{...peas,exclude:'горох'},{q:'оливье',diet:'vegetarian'},
    {q:'оливье',include:'личный-продукт'}, {q:'абракадабра',method:'pan'}, {q:'оливье',method:'pan',occasion:'batch'}]){
   const {total,suggestion}=forecast(p),result=search({...p,page:'7'});
   assert.equal(total,result.total);assert.deepEqual(suggestion,result.suggestion);
   if(!suggestion)continue;
   assert.equal(total,0);const {group,id}=suggestion;
   assert.ok(!['diet','exclude','q','saved'].includes(group));
   const copy={...p,[group]:p[group].split(',').filter(x=>x!==id).join(',')};
   assert.ok(suggestion.total>0);assert.equal(search(copy).total,suggestion.total);
 }
 for(const p of [{...peas,diet:'vegetarian'},{...peas,exclude:'горох'},{...peas,saved:''},{...peas,occasion:'batch',method:'pan'},
   {q:'оливье',method:'oven,pan'},{q:'оливье',include:'личный-продукт'},{q:'абракадабра',method:'pan'}])assert.deepEqual(forecast(p),{total:0});
});
test('discovery exposes six bounded groups with accurate availability',()=>{
 const groups=search({}).discoveryGroups;
 assert.equal(groups.length,6);assert.deepEqual(catalogDaily().discoveryGroups,groups);
 for(const g of groups)for(const c of g.choices)assert.equal(search({[g.id]:c.id}).total,c.count,g.id+':'+c.id);
 assert.ok(groups.find(g=>g.id==='include').choices.some(c=>c.id==='гречка'&&c.count>0));
});
test('cuisine alternatives union, independent groups intersect and pagination keeps conditions',()=>{
 const ru=all({cuisines:'russian'}),ge=all({cuisines:'georgian'});
 assert.equal(search({cuisines:'russian,georgian'}).total,ru.length+ge.length);
 const a=all({diet:'plant',method:'pan'});
 assert.ok(a.length);assert.ok(a.every(r=>all({diet:'plant'}).some(x=>x.id===r.id)&&all({method:'pan'}).some(x=>x.id===r.id)));
 assert.equal(new Set(all({diet:'vegetarian'}).map(r=>r.id)).size,search({diet:'vegetarian'}).total);
 assert.equal(search({meal:'not-valid'}).total,0);
 assert.equal(search({include:'курица',diet:'vegetarian'}).total,0);
});
test('product inclusions distinguish milk, cheese and curd',()=>{
 for(const r of all({include:'творог'}))assert.match(catalogRecipe(r.id).ingredients.map(i=>i.name).join(' '),/творог|творож/iu);
 assert.ok(search({include:'творог'}).total>0);
 assert.ok(search({include:'творог'}).total<search({include:'сыр'}).total);
});
test('diet and cooking conditions inspect ingredients and actual steps',()=>{
 const r={title:'Ужин',tags:[],categories:[],ingredients:[{name:'сало'}],steps:['Нарежьте'],minutes:10,servings:2};
 assert.equal(matchesDiscovery(r,new URLSearchParams({diet:'vegetarian'})),false);
 for(const name of ['тунец','куриный бульон','желатин','творожный сыр'])assert.equal(matchesDiscovery({...r,ingredients:[{name}]},new URLSearchParams({diet:'plant'})),false);
 assert.equal(matchesDiscovery({...r,ingredients:[{name:'картофель'}],steps:['Отварите картофель.']},new URLSearchParams({method:'no_cook'})),false);
 assert.equal(matchesDiscovery({...r,ingredients:[{name:'огурец'}],steps:['Нарежьте огурец.']},new URLSearchParams({method:'no_cook',diet:'plant'})),true);
});
test('no-cook never includes warming, pan cooking or a cooked tortilla from the real catalog',()=>{
 const found=all({method:'no_cook'});
 assert.ok(found.length>0);
 for(const r of found)assert.doesNotMatch(catalogRecipe(r.id).steps.join(' '),/прогре|готовьте|огне|сковород|кип|вари|жар|духов|запек/iu,r.title);
 assert.ok(found.some(r=>r.title.includes('греческий салат')));
 assert.ok(!found.some(r=>/тортилья|Пхали|Тёплый|райта|Суномоно|Капуста/iu.test(r.title)));
});
