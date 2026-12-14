import test from 'node:test';
import assert from 'node:assert/strict';
import { createCatalogSearchIndex } from '../src/catalog-search.js';
import { catalogSearch, catalogRecipe, catalogDaily, catalogPreview } from '../src/web-catalog.js';
import { setPublicCatalogProvider } from '../src/public-catalog.js';
import { SEED_RECIPES } from '../src/dinner-seeds.js';

const search = (q, filters = {}) => catalogSearch(new URLSearchParams({ q, ...filters }));
const first = (q, filters) => search(q, filters).recipes[0]?.id;
const card = (title, overrides = {}) => ({title, ingredients: [], description: '', ...overrides});
const names = rows => rows.map(r => r.title);

test('every complete house title ranks its own card first and query metadata stays private', () => {
  for (const r of SEED_RECIPES) assert.equal(first(r.title), r.id.slice(5), r.title);
  const id = 'ru-olivier';
  const {ingredients, steps, nutrition, ...summary} = catalogRecipe(id);
  const olivier = search('оливе').recipes;
  assert.deepEqual(olivier.map(r => r.id), [id, 'ru-olivier-chicken', 'ru-olivier-beef']);
  assert.deepEqual(olivier[0], { ...summary, ingredientCount: ingredients.length });
  assert.equal(first('  САЛАТ   «Оливье»! '), id);
  assert.equal(first('оливье классический'), id);
  for (const q of ['Шуба', 'салат шуба', 'сельдь под шубой', 'СЕЛЕДКА ПОД ШУБОЙ']) {
    assert.equal(first(q), 'ru-herring-fur-coat', q);
  }
});

test('ordinary pancakes, fritters and their variants rank above incidental mentions', () => {
  const find = createCatalogSearchIndex([
    card('Картофельные драники', {description:'Картофельные оладьи', image:'photo'}),
    card('Картофельно-морковные оладьи с зирой'),
    card('Пышные оладьи на кефире'),
    card('Марокканские дрожжевые блинчики с манкой', {description:'Блинчики на молоке и воде', image:'photo'}),
    card('Блинчики на молоке и воде'),
    card('Тонкие заварные блины на кефире', {description:'Ажурные блинчики'}),
  ]);
  for (const q of ['оладьи','оладушки','оладий']) {
    assert.deepEqual(names(find(q)), ['Пышные оладьи на кефире','Картофельно-морковные оладьи с зирой','Картофельные драники']);
  }
  assert.equal(find('блинчики')[0].title, 'Блинчики на молоке и воде');
  assert.equal(find('блины на молоке')[0].title, 'Блинчики на молоке и воде');
  assert.equal(find('блины на кефире')[0].title, 'Тонкие заварные блины на кефире');
  assert.equal(find('блинчики на молоке и воде')[0].title, 'Блинчики на молоке и воде');
  assert.deepEqual(new Set(names(find('блины'))), new Set(names(find('блинчики'))));
  assert.equal(find('блины').length, 3);
  assert.equal(find('марокканские блины').length, 1);
  assert.match(search('оладьи').recipes[0].title, /оладьи/iu);
});

test('only one unambiguous title typo is repaired, never a conflicting restriction', () => {
  for (const q of ['оливе','ОЛИВЬЕЕ','олевье','оливъе','олвиье','салат оливе']) {
    assert.equal(first(q, {include:'горох'}), 'ru-olivier', q);
  }
  assert.equal(first('винегретт'), 'ru-vinegret');
  assert.equal(first('оливе', {exclude:'горох'}), undefined);
  assert.equal(first('оливе', {diet:'vegetarian'}), undefined);
  assert.equal(first('оливе', {time:10}), undefined);
  assert.equal(first('оливе', {saved:'ru-vinegret'}), undefined);
  assert.equal(first('оливе', {cuisines:'italian'}), undefined);
  assert.equal(first('блинчики', {diet:'vegetarian', method:'pan'}), 'ru-kefir-blini');
  const find = createCatalogSearchIndex([card('Пирог'),card('Творог'),card('Пирожки'),card('Пирон'),card('Суп')]);
  for (const q of ['пирок','сып','пирог ананас','пирожкиии','пирожкм тварог','???','с и на','12345']) {
    assert.deepEqual(find(q), [], q);
  }
  assert.deepEqual(names(find('пирог')), ['Пирог']);
});

test('whole words, prefixes and product synonyms keep multi-word search precise', () => {
  const find = createCatalogSearchIndex([
    card('Котлеты',{ingredients:[{name:'панировочные сухари'},{name:'картофель'}]}),
    card('Уха из трески'),card('Ириски'),card('Рис с овощами'),
    card('Рассольник',{ingredients:[{name:'рис'},{name:'картофель'}]}),
  ]);
  assert.deepEqual(names(find('уха')), ['Уха из трески']);
  assert.deepEqual(names(find('рис')), ['Рис с овощами','Рассольник']);
  assert.deepEqual(names(find('картошка рис')), ['Рассольник']);
  assert.deepEqual(names(find('рассол')), ['Рассольник']);
  assert.deepEqual(find('картошка ананас'), []);
  assert.equal(first('деруны'), 'ua-deruny-mushrooms');
  assert.ok(search('деруны').recipes.some(r => r.id === 'potato-draniki'));
  assert.equal(first('драники'), 'potato-draniki');
  assert.ok(search('курица рис').recipes.some(r => r.id === 'chicken-rice'));
});

test('explicit sorts, paging and the unfiltered catalog remain independent of relevance', () => {
  const daily = catalogDaily(new Date('2026-12-11T12:00:00Z')).recipe.id;
  const unfiltered = search('');
  const all = sort => Array.from({length:search('картошка',{sort}).pages},
    (_,i) => search('картошка',{sort,page:i+1}).recipes).flat();
  const rows = all('');
  assert.ok(rows.length > 24);
  assert.equal(new Set(rows.map(r => r.id)).size, search('картошка').total);
  const times = all('fast').map(r => r.minutes);
  assert.deepEqual(times, [...times].sort((a,b) => a-b));
  const titles = names(all('name'));
  assert.deepEqual(titles, [...titles].sort((a,b) => a.localeCompare(b,'ru')));
  assert.deepEqual(search('   '), unfiltered);
  assert.equal(catalogDaily(new Date('2026-12-11T12:00:00Z')).recipe.id, daily);
});

test('index follows republished public cards even when IDs do not change', t => {
  t.after(() => setPublicCatalogProvider(() => []));
  const id = 'community-test';
  const peas = () => catalogPreview(new URLSearchParams({ saved:id,include:'горох' }));
  let addition = { ...SEED_RECIPES[0], id:'seed:'+id, title:'Моркосуп', ingredients:[{name:'Горох'}] };
  setPublicCatalogProvider(() => [addition]);
  assert.equal(first('моркосуп'), id);
  assert.deepEqual(peas(),{total:1});
  addition = {...addition, title:'Свеклосуп',ingredients:[{name:'Свёкла'}]};
  assert.deepEqual(peas(),{total:0,suggestion:{group:'include',id:'горох',label:'Горох',total:1}});
  assert.equal(first('свеклосуп'), id);
  assert.equal(first('моркосуп'), undefined);
});
