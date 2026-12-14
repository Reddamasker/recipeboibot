import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogRecipe, catalogSearch} from '../src/web-catalog.js';
import {createCatalogSearchIndex} from '../src/catalog-search.js';

const find = (q, extra = {}) => catalogSearch(new URLSearchParams({q,...extra})).recipes.map(r=>r.id);
const cases = [
  ['Курзе с творогом', 'dag-kurze-curd'],
  ['рецепт синабонов', 'cinnamon-rolls'],
  ['тесто для пиццы рецепт в домашних условиях в духовке', 'pizza-dough'],
  ['сырный суп рецепт с плавленным сыром', 'cream-cheese-soup'],
  ['ленивые вареники с творогом рецепт очень вкусные', 'lazy-curd-dumplings'],
  ['лазанья рецепт в домашних условиях с фаршем', 'it-lasagna-mince'],
  ['тушеная капуста рецепт классический на сковороде', 'braised-cabbage-tomato'],
  ['кляр для рыбы для жарки на сковороде', 'fish-batter-milk'],
  ['плов рецепт со свининой', 'pork-pilaf'],
  ['Оливье с курицей', 'ru-olivier-chicken'],
  ['Оливье с говядиной', 'ru-olivier-beef'],
  ['шарлотка с яблоками на кефире', 'apple-charlotte-kefir'],
  ['сырники в духовке', 'baked-syrniki'],
  ['грибная солянка', 'mushroom-solyanka'],
  ['винегрет с горошком', 'vinegret-peas'],
  ['чебуреки с сыром', 'chebureki-cheese'],
  ['драники с фаршем', 'draniki-mince'],
  ['оладьи из кабачков на сковороде самый вкусный и простой рецепт', 'zucchini-fritters'],
];

test('requested dishes open distinct, attributed cards with complete portions, steps and nutrition', () => {
  const sources = new Set();
  for (const [q, id] of cases) {
    assert.equal(find(q)[0], id, q);
    const r = catalogRecipe(id);
    assert.match(r.sourceUrl, /^https:\/\//);
    assert.ok(r.sourceName && r.servings >= 1 && r.minutes > 0);
    assert.equal(r.nutrition.servings,r.servings);
    assert.equal(r.nutrition.basis,'serving');
    assert.ok(r.steps.length >= 4 && r.ingredients.every(i=>i.quantity>0 && i.unit));
    sources.add(r.sourceUrl);
  }
  assert.equal(sources.size,cases.length);
});

test('specific queries and filters keep variants distinct', () => {
  assert.deepEqual(find('Оливье',{include:'горох'}),['ru-olivier','ru-olivier-chicken','ru-olivier-beef']);
  assert.deepEqual(find('Оливье',{include:'курица'}),['ru-olivier-chicken']);
  assert.deepEqual(find('Оливье',{exclude:'говядина,курица'}),['ru-olivier']);
  assert.deepEqual(find('салат оливье',{diet:'vegetarian'}),[]);
  assert.deepEqual(find('рыба запечённая'),['fish-potato']);
  assert.deepEqual(find('Рыба запеченная',{exclude:'рыба'}),[]);
  assert.deepEqual(find('рыба запечённая с ананасом'),[]);
  assert.deepEqual(find('тесто для пельменей'),['ru-pelmeni']);
  assert.deepEqual(find('тесто для пиццы',{exclude:'глютен'}),[]);
  assert.deepEqual(find('Синнабоны',{diet:'dairy_free'}),[]);
  assert.deepEqual(find('кюрзе с творогом'),['dag-kurze-curd']);
  assert.deepEqual(find('кляр для рыбы',{diet:'vegetarian'}),[]);
});

test('dish names do not match unrelated prefixes or return missing community content', () => {
  const rows = ['Печенье песочное','Печень по-строгановски','Картофель по-деревенски'].map(title=>({title,ingredients:[]}));
  const search = createCatalogSearchIndex(rows);
  assert.deepEqual(search('Печень'),[rows[1]]);
  assert.deepEqual(search('картошка по деревенски в духовке рецепт'),[rows[2]]);
  assert.deepEqual(search('тесто для чебуреков'),[]);
});
