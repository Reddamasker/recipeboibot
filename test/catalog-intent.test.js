import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogSearch,catalogPreview} from '../src/web-catalog.js';
import {catalogIntent,isRefinement} from '../src/catalog-intent.js';
import {matchesDiscovery} from '../src/catalog-discovery.js';
import {setPublicCatalogProvider,publicCatalogRecipes} from '../src/public-catalog.js';
const find=(q,params={})=>catalogSearch(new URLSearchParams({q,...params}));
test('ingredient searches keep all products, pork type and filters before and after a catalogue addition',()=>{
  const potatoRibs=['рёбра с картошкой','с картошкой и ребрами','картошка с рёбрами','из картошки и свиных ребер'];
  const featured=publicCatalogRecipes().find(r=>/свиные рёбрышки/iu.test(r.title));
  assert.ok(featured);
  const addition={...featured,id:'seed:test-ribs',title:'Тушёные рёбра с картошкой',ingredients:[{name:'картошка'},{name:'свиные рёбра'}]};
  for(const extra of [[],[addition]]){
    setPublicCatalogProvider(()=>extra);
    try{
      for(const q of potatoRibs){
        const found=find(q);
        assert.ok(found.recipes.some(r=>r.id===featured.id.slice(5)),q);
        assert.equal(found.recipes.some(r=>r.id==='test-ribs'),!!extra.length,q);
        assert.equal(found.total,catalogPreview(new URLSearchParams({q})).total);
        assert.equal(find(q,{time:1}).total,0);
        assert.equal(find(q,{diet:'plant'}).total,0);
        assert.equal(find(q,{exclude:'картофель'}).total,0);
      }
      for(const q of ['говяжьи рёбра с картошкой','картошка с ребрышками и айсбергодыней','рёбра с картошкой без свинины']){
        assert.equal(find(q).total,0,q);
      }
    }finally{setPublicCatalogProvider(()=>[]);}
  }
});
test('cooking questions preserve the chicken, time and other requirements',()=>{
  const q='Что можно сготовить из куриного филе быстро и вкусно?';
  const ids=result=>result.recipes.map(r=>r.id).sort();
  assert.deepEqual(ids(find(q)),ids(find('куриное филе',{time:30})));
  assert.ok(find(q).total>0);
  for(const text of ['что приготовить покушать быстро и вкусно','как приготовить вкусный обед из простых продуктов быстро и вкусно',
    'что приготовить на ужин быстро и вкусно из простых продуктов в домашних условиях для всей семьи дома']){
    const r=find(text);assert.ok(r.total>0,text);
    assert.ok(r.recipes.every(dish=>dish.minutes<=30));
    assert.ok(r.interpretation.includes('Горячее'));
  }
  assert.equal(find(q,{diet:'plant'}).total,0);
  assert.equal(find(q.replace('куриного филе','неизвестногофрукта')).total,0);
  assert.equal(find(q.replace('быстро','без курицы быстро')).total,0);
  assert.equal(find('как сделать соус терияки').total,0);
  assert.ok(find('Лосось терияки').recipes.some(r=>/лосось терияки/iu.test(r.title)));
});
test('winter salad and holiday mains give explicit alternatives on empty searches, never replacing the request',()=>{
  for(const q of ['Зимний салат','Салат зимний','рецепт зимнего салата','как делать салат зимний рецепт']){
    const r=find(q,{category:'salad'});
    assert.equal(r.total,0);
    assert.equal(r.alternative?.query,'оливье');
    assert.equal(r.alternative.total,find('оливье',{category:'salad'}).total);
    assert.ok(r.alternative.total>0);
    assert.equal(find(q,{time:1}).alternative,undefined);
    assert.equal(find(q,{diet:'plant'}).alternative,undefined);
  }
  for(const q of ['Что приготовить на Новый год на горячее','горячее на Новый год','новогоднее горячее','горячие блюда на новогодний стол']){
    const r=find(q);assert.equal(r.total,0,q);
    const other=find(r.alternative.query);
    assert.ok(other.total>0&&other.total===r.alternative.total);
    assert.ok(other.recipes.every(x=>x.servings>=6));
    assert.deepEqual(other.interpretation,['Горячее','В духовке','От 6 порций']);
    assert.equal(find(q,{time:1}).alternative,undefined);
  }
  for(const q of ['Зимний салат без яиц','Зимний салат из киви','Горячее на Новый год без свинины','Горячее из осетра на Новый год','Горячее на Новый год на двоих','Горячее на Новый год за 15 минут']){
    assert.equal(find(q).alternative,undefined,q);
  }
});
test('a dinner for a group keeps the time and guest filters and ranks only cooked mains',()=>{
  const q='Горячее блюдо на ужин на большую компанию';
  for(const filters of [{time:30},{time:30,occasion:'guests'}]){
    const r=find(q,filters);
    assert.ok(r.total>=2);
    assert.deepEqual(r.interpretation,['Горячее','От 6 порций']);
    assert.equal(catalogPreview(new URLSearchParams({q,...filters})).total,r.total);
    for(const recipe of r.recipes){
      assert.ok(recipe.servings>=6&&recipe.minutes<=30);
      assert.doesNotMatch(recipe.title,/морожен|заморозк|фруктовая композиция|слоёное тесто|овсянка/iu);
    }
    assert.ok(r.recipes.some(x=>/пицца/i.test(x.title)));
  }
  assert.ok(find('Что можно приготовить на ужин на 8 человек за 30 минут').recipes.every(r=>r.minutes<=30&&r.servings>=8));
  assert.ok(find('Что приготовить на ужин из курицы на четверых').total>0);
  assert.equal(find(q,{time:1}).total,0);
  assert.equal(find(q,{saved:'ru-olivier'}).total,0);
  assert.ok(find('что можно приготовить на ужин из горячего блюда на день рождения').total>0);
});
test('cold preparations and desserts are not main courses even with heated ingredients',()=>{
  for(const title of ['Домашнее мороженое','Фруктовая композиция из арбуза','Чеснок для заморозки','Быстрое слоёное тесто','Холодец из курицы']){
    const r={title,ingredients:[{name:'курица'}],steps:['Варить на слабом огне'],servings:8,categories:[],tags:[]};
    assert.equal(matchesDiscovery(r,new URLSearchParams({meal:'main'})),false,title);
  }
});
test('conversational pizza request and its refinement keep the dish and exclude dough',()=>{
  for(const q of ['рецепты пиццы на доставку что то новое','рецепты пиццы на доставку что то новое Простое','пицца попроще']){
    const r=find(q);assert.ok(r.total>=3);
    for(const row of r.recipes){assert.match(row.title,/пицц/iu);assert.doesNotMatch(row.title,/тесто для/iu);}
  }
  assert.equal(find('тесто для пиццы').recipes[0].id,'pizza-dough');
  assert.equal(isRefinement('А попроще?'),true);
  assert.equal(isRefinement('Оливье'),false);
  assert.equal(catalogIntent('Простое'),null);
});
test('alternatives are a separate search, never an exact match or a dietary override',()=>{
  const q='пицца с морепродуктами',r=find(q);
  assert.equal(r.total,0);assert.equal(r.alternative.query,'пицца');
  assert.equal(r.alternative.total,find('пицца').total);
  const alt=find(q,{time:30}).alternative;
  assert.equal(alt.total,find(alt.query,{time:30}).total);
  for(const options of [{time:1},{diet:'plant'},{exclude:'сыр'},{saved:'ru-olivier'},{include:'гречка'}]){
    assert.equal(find(q,options).alternative,undefined);
  }
  for(const more of ['без сыра','без глютена','при аллергии','не острая','на шестерых','в духовке','до 30 минут']){
    assert.equal(find(q+' '+more).alternative,undefined,more);
  }
});
