import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogSearch,catalogPreview} from '../src/web-catalog.js';
import {catalogIntent,isRefinement} from '../src/catalog-intent.js';
import {matchesDiscovery} from '../src/catalog-discovery.js';
const find=(q,params={})=>catalogSearch(new URLSearchParams({q,...params}));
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
