import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { buildMyRecipes } from '../scripts/build-my-recipes.js';
import { SUBSCRIPTION_PLANS } from '../src/plans.js';

const files = buildMyRecipes('114158743');
const html = files['index.html'];

test('standalone landing has valid local assets, targets, offers and recipe examples', () => {
  assert.throws(() => buildMyRecipes('">'));
  assert.doesNotMatch(html, /\{\{|<script>|mini-boot|telegram-web-app/i);
  assert.match(html, /name="robots" content="noindex, nofollow"/);
  assert.match(html, /name="yandex-metrika-counter" content="114158743"/);
  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  assert.equal((html.match(/data-messenger-picker/g) || []).length, 4);
  for (const plan of SUBSCRIPTION_PLANS) assert.ok(html.includes(plan.priceRub + ' ₽'));
  for (const [,id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(html.includes('id="' + id + '"'), id);
  const items = JSON.parse(readFileSync('src/dinner-catalog.json','utf8'))
    .concat(JSON.parse(readFileSync('src/cuisine-catalog.json','utf8')));
  for (const [,id] of html.matchAll(/href="\/recipes\/([a-z0-9-]+)"/g)) {
    assert.ok(html.includes('/assets/dinner/' + id + '.jpg'));
    if (id !== 'pasta-tomato') assert.ok(items.some(item => item.id === id), id);
  }
  for (const [,url] of (html + files['page.css']).matchAll(/(?:src="|href="|url\(')(\/[^"']+)/g)) {
    if (url.startsWith('/my-recipes/')) assert.ok(files[url.slice(12)]?.length, url);
    else if (!url.startsWith('/recipes')) assert.ok(existsSync('public' + url), url);
  }
  assert.ok(!readFileSync('public/index.html','utf8').includes('/my-recipes/'));
});

test('both messenger links work before analytics loads and keep the original tracking contract', () => {
  for (const [platform,url] of Object.entries({ telegram:'https://t.me/Recipeboibot', max:'https://max.ru/id500912857935_bot' })) {
    assert.equal(html.split('data-landing-platform="' + platform + '" href="' + url + '?start=collection"').length, 3);
  }
  for (const file of ['page.js','metrics.js']) new Script(files[file]);
  assert.match(files['metrics.js'], /\/api\/landing\/view/);
  assert.match(files['metrics.js'], /\/api\/landing\/click/);
  assert.doesNotMatch(files['metrics.js'], /landing-heatmap/);
  for (const file of ['landing-metrika.js','landing-metricool.js']) {
    assert.ok(files['metrics.js'].includes("import('/my-recipes/" + file + "')"));
    assert.ok(files[file].includes("location.pathname !== '/my-recipes/'"));
    assert.match(files[file], /recipe-landing-internal-until/);
  }
  assert.match(files['landing-metrika.js'], /landing_picker_dismiss/);
  assert.match(files['landing-metrika.js'], /landing_picker_select/);
});
