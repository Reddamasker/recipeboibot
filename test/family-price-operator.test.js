import { bundlePaths, requiredFiles } from '../scripts/release-bundle.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {supplement} from '../deploy/family-extra.mjs';
import {buildPrices} from '../src/family-prices.js';
import {parseComparison} from '../src/family-price-parser.js';
import {loginTarget} from '../scripts/samokat-login.mjs';
import {catalogTools} from '../scripts/samokat-catalog.mjs';

test('test release ships the supplemental price operator used by the isolated suite',async()=>{
  const wrapper=await readFile(new URL('../scripts/deploy-test.js',import.meta.url),'utf8');
  assert.ok(wrapper.includes('createBundle(revision, archive)'));
  assert.ok(bundlePaths.includes('deploy') && requiredFiles.includes('deploy/family-extra.mjs'));
});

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

test('official client only allows a catalog grant and PKCE callback to the same computer',()=>{
  const url=new URL('https://auth.samokat.ru/oauth2/authorize');
  url.search=new URLSearchParams({scope:'mcp.samokat.showcase:view',redirect_uri:'http://127.0.0.1:39147/samokat/return',code_challenge_method:'S256',state:'test'});
  assert.equal(loginTarget(url).origin,'https://auth.samokat.ru');
  for(const [key,value] of [['scope','mcp.samokat.cart:checkout'],['redirect_uri','https://example.com/'],['code_challenge_method','plain'],['state','']]) {
    const other=new URL(url);
    other.searchParams.set(key,value);
    assert.throws(()=>loginTarget(other));
  }
  url.hostname='example.com';
  assert.throws(()=>loginTarget(url));
});
test('operator discovery exposes product schemas and no personal or checkout tools',async()=>{
  const client={request:async method=>{
    assert.equal(method,'mcpServerStatus/list');
    return {data:[{name:'samokat',authStatus:'oAuth',tools:{search_products:{inputSchema:{properties:{query:{}}}},search_address:{},add_product_to_cart:{},checkout:{}}}]};
  }};
  const result=await catalogTools(client);
  assert.deepEqual(result.tools.map(t=>t.name),['search_products']);
});
