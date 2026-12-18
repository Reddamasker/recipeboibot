import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {supplement} from '../deploy/family-extra.mjs';
import {buildPrices} from '../src/family-prices.js';
import {parseComparison} from '../src/family-price-parser.js';
import {authorize} from '../scripts/samokat-login.mjs';

test('daily supplemental prices are test-only, atomic and cannot postpone another scheduled refresh',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'family-extra-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=path.join(directory,'family-menu-prices.json');
  const snapshot=buildPrices([],null,Date.parse('2026-01-02T03:00:00Z'));
  await writeFile(file,JSON.stringify(snapshot));
  const read=async u=>u.includes('slavyanochka')?'<h2>цены в магазинах Москвы <span class="pp-date">на 02.01.2026</span></h2><tbody id="productList"><tr class="instock is_purchasable"><td>13 ₽</td><td>Перекресток</td><td>Соль поваренная 1 кг</td></tr></tbody>':'';
  const options={directory,read,parse:parseComparison,build:buildPrices};
  const check=await supplement({...options,dryRun:true});
  assert.equal(check.offers,1);
  assert.deepEqual(JSON.parse(await readFile(file)),snapshot);
  await supplement(options);
  const updated=JSON.parse(await readFile(file));
  assert.equal(updated.asOf,snapshot.asOf);
  assert.equal(updated.stores[1].items.h.cost,1300);
  await assert.rejects(supplement({...options,read:async()=>''}));
  assert.deepEqual(JSON.parse(await readFile(file)),updated);
});

test('operator login only requests catalog access, uses PKCE and an exact loopback callback',()=>{
  const url=authorize('state','verifier');
  assert.equal(url.origin,'https://auth.samokat.ru');
  assert.equal(url.searchParams.get('scope'),'mcp.samokat.showcase:view');
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  assert.equal(url.searchParams.get('state'),'state');
  assert.equal(url.searchParams.get('redirect_uri'),'http://127.0.0.1:39147/samokat/return');
  assert.ok(!url.href.includes('verifier'));
});
