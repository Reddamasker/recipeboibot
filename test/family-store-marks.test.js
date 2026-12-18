import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('all stores have distinct local marks in both the Mini App and the web selector', () => {
  const context = {};
  const webMark = runInNewContext([
    source('public/family-menu-data.js'),
    source('public/family-store-marks.js'),
    source('src/family-web/marks.js'),
    'setupShopMark'
  ].join('\n'), context);
  assert.equal(webMark, context.FamilyStoreMark);
  const stores = context.FamilyMenuData.stores;
  assert.equal(stores.length, 13);
  const icons = new Set();
  for (const [i, name] of stores.entries()) {
    const mark = webMark(i);
    assert.match(mark, /class="fm-mark" aria-hidden="true"/, name);
    assert.doesNotMatch(mark, /https?:|<text|currentColor|<script/, name);
    const data = mark.match(/<image [^>]+href="data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)"/);
    assert.ok(data, name);
    const bytes = Buffer.from(data[2], 'base64');
    assert.ok(bytes.length > 500, name);
    assert.equal(bytes.subarray(0, 3).toString('hex'), {png:'89504e', jpeg:'ffd8ff', webp:'524946'}[data[1]], name);
    icons.add(data[2]);
  }
  assert.equal(icons.size, stores.length);
  for (const unknown of [-1, 13, null, '1']) assert.equal(webMark(unknown), '');
  const lenta = webMark(stores.indexOf('Лента'));
  const lavka = webMark(stores.indexOf('Яндекс Лавка'));
  context.FamilyMenuData = {stores:['Яндекс Лавка', 'Лента', 'Неизвестный магазин']};
  assert.equal(webMark(0), lavka);
  assert.equal(webMark(1), lenta);
  assert.equal(webMark(2), '');
});
