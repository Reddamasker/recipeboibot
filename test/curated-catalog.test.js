import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CURATED_RECIPES } from '../src/curated-catalog.js';
import { publicCatalogRecipes } from '../src/public-catalog.js';
import { compositionKey, normalizedTitle, publicationProblems } from '../src/generated-catalog.js';
import { catalogSearch, catalogRecipe } from '../src/web-catalog.js';
import { SEED_RECIPES } from '../src/dinner-seeds.js';

test('each imported dish has a distinct source, composition, local cover and complete card', () => {
  const sources = new Set(), covers = new Set(), titles = new Set(SEED_RECIPES.map(r=>normalizedTitle(r.title)));
  const compositions = new Set(SEED_RECIPES.map(compositionKey)), ids = new Set(publicCatalogRecipes().map(r=>r.id));
  assert.equal(CURATED_RECIPES.length, 429);
  assert.equal(ids.size, SEED_RECIPES.length + CURATED_RECIPES.length);
  for (const recipe of CURATED_RECIPES) {
    const {id,title,sourceUrl,thumbnailUrl} = recipe;
    assert.deepEqual(publicationProblems(recipe), [], title);
    assert.ok(ids.has(id));
    const key = id.slice(5);
    assert.match(key,/^vkuso-\d+$/);
    assert.equal(new URL(sourceUrl).origin, 'https://vkuso.ru');
    assert.ok(new URL(sourceUrl).pathname.startsWith('/recipe/'+key.slice(6)+'-'));
    assert.equal(thumbnailUrl, '/assets/dinner/'+key+'.jpg');
    const bytes = readFileSync(new URL('../public'+thumbnailUrl,import.meta.url));
    assert.equal(bytes.readUInt16BE(0),0xffd8);
    assert.equal(bytes.readUInt16BE(bytes.length-2),0xffd9);
    const coverHash = createHash('sha256').update(bytes).digest('hex');
    for(const [set,value] of [[sources,sourceUrl],[covers,coverHash],[titles,normalizedTitle(title)],[compositions,compositionKey(recipe)]]) {
      assert.ok(!set.has(value), title);
      set.add(value);
    }
    const card = catalogRecipe(key);
    assert.equal(card.sourceUrl,sourceUrl);
    assert.equal(card.minutes,recipe.prepMinutes+recipe.cookMinutes);
    assert.equal(card.steps.length, recipe.steps.length);
    assert.equal(card.ingredients.length,recipe.ingredients.length);
    assert.equal(card.nutrition.servings,recipe.servings);
    assert.equal(catalogSearch(new URLSearchParams({q:title})).recipes[0]?.id,key,title);
  }
});

test('named classics stay first while matching variants remain available', () => {
  const titles = q => catalogSearch(new URLSearchParams({q})).recipes.map(r=>r.title);
  assert.match(titles('Шарлотка')[0], /ябло/iu);
  assert.match(titles('рецепт шарлотки')[0], /ябло/iu);
  assert.ok(titles('суп из тыквы с креветками').some(t=>/кревет/iu.test(t)));
  assert.ok(titles('что приготовить в аэрогриле').some(t=>/крылышки/iu.test(t)));
  assert.ok(titles('печень').every(t=>!/печенье/iu.test(t)));
  assert.deepEqual(titles('шарлотка с анчоусами рецепт простой'),[]);
  assert.deepEqual(titles('оливье без гороха'),[]);
});
