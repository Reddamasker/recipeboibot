import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {moscowDate, parseCenza, parseComparison, parseHistory, parseLavka, stores} from '../src/family-price-parser.js';
import {buildPrices, readFamilyPrices, readOfferPage, refreshFamilyPrices} from '../src/family-prices.js';
import {vkusvillOffer, vkusvillOffers} from '../src/family-vkusvill.js';
import {samokatMetadata} from '../src/samokat-client.js';
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';

const now = Date.parse('2026-12-18T10:00:00Z');
const url = 'https://shopoclick.ru/items/produkty/ovoshchi/kartofel/kartofel';
const table = row => `цены в магазинах Москвы <span class="pp-date">на 18.12.2026</span><tbody id="productList">${row}</tbody>`;
const tr = (name,price,title='Картофель мытый') => `<tr class="instock is_purchasable pu" data-ppu="53.9800"><td>${price}</td><td>${name}</td><td>${title}</td></tr>`;
const pack = tr('Самокат','87,6&nbsp;₽/кг <span>219 ₽ · 2,5 кг</span>');
const loose = tr('Пятерочка','54 ₽/кг на вес <span style="display:none">32 ₽</span>');

test('Moscow price rows use the actual pack or kg amount and distinguish similar stores', () => {
  const html = table(pack+loose+tr('Перек Впрок','54 ₽/кг на вес')+tr('Магнит','15 ₽/кг на вес','Картофель фри'));
  const rows = parseComparison(html,'p',url);
  assert.deepEqual(rows.map(({shop,cost,size})=>[shop,cost,size]),[[12,21900,2500],[0,5398,0]]);
  assert.equal(parseComparison(html.replace('Москвы','Казани'),'p',url).length,0);
  assert.equal(parseComparison(html.replaceAll('instock','outofstock'),'p',url).length,0);
  assert.equal(parseComparison(table(tr('Дикси','140 ₽','Чечевица зелёная 450 г')),'l',url).length,0);
  assert.equal(parseComparison(table(tr('Дикси','140 ₽','Молоко 930 г')),'m',url).length,0);
  assert.deepEqual(stores,globalThis.FamilyMenuData.stores);
  assert.deepEqual(parseComparison(table(stores.map(s=>tr(s,'99 ₽','Молоко 930 мл')).join('')),'m',url).map(row=>row.shop),stores.map((_,i)=>i));
});

test('history and comparison rows keep their own date, city, currency, pack and shop', () => {
  const history = '<h1>Лук репчатый 1кг</h1><strong>Магазин:</strong> ВкусВилл vkusvill.ru, Москва<br><tr><td>2026-11-17</td><td>55.00 ₽</td></tr>';
  const [onion] = parseHistory(history,'u','https://inflationindex.ru/product/416');
  assert.equal(onion.age,'17.11.2026');
  assert.equal(onion.shop,9);
  assert.equal(parseHistory(history.replace('Москва','Тверь'),'u',url).length,0);
  const cenza = 'Цены в Москве. Цены проверены 17 декабря 2026.<tr><th>Азбука Вкуса</th><td>192 ₽</td><td>344 ₽</td><td>6</td><td>Крупа гречневая Мистраль ядрица, 900г 173 ₽ · 19,22 ₽ за 100 г</td></tr>';
  const [grain] = parseCenza(cenza,'g','https://cenza.io/ceny/grechka');
  assert.deepEqual([grain.shop,grain.cost,grain.size,grain.age],[10,17300,900,'17.12.2026']);
  const card = '"address":"г. Москва, " <a data-type="product-card-link" href="/good/a"></a><h3>Яйцо С1 <span>10 шт.</span></h3><span data-testid="price-text">69 ₽</span><span data-testid="price-old-text">139 ₽</span>';
  assert.equal(parseLavka(card,'em','18.12.2026')[0].cost,13900);
  assert.equal(parseLavka(card.replace('Москва','Тверь'),'em','18.12.2026').length,0);
  assert.equal(moscowDate(Date.parse('2026-12-17T21:00:00Z')),'18.12.2026');
});

test('a failed refresh preserves the last valid price and date without inventing missing prices', async () => {
  const [item] = parseComparison(table(loose),'p',url);
  const old = buildPrices([item],null,now);
  const next = buildPrices([{...item,age:'17.12.2026',cost:3},{...item,age:'31.02.2026'},{...item,age:'31.12.2027'}],old,now+8*86400000);
  assert.equal(next.stores[0].items.p.age,'18.12.2026');
  const engine=globalThis.FamilyMenuEngine.withPrices(next,now+8*86400000);
  assert.equal(engine.info.availability[0].status,'partial');
  assert.equal(engine.info.availability[0].stale,1);
  const oldOnly=engine.basket(engine.fresh(),0,{p:[1000,0]});
  assert.equal(oldOnly.cost,item.cost);
  assert.deepEqual(oldOnly.staleDates,['18.12.2026']);
  assert.equal(engine.basket(engine.fresh()).missing,true);
  await assert.rejects(readOfferPage('https://localhost/private'),/Unsupported/);
});

test('a later valid observation replaces a price, invalid observations cannot overwrite it or manufacture dates',()=>{
  const [p]=parseComparison(table(loose),'p',url),later=now+8*86400000;
  const first=buildPrices([p],null,now);
  const second=buildPrices([{...p,cost:6499,age:'26.12.2026'}],first,later);
  assert.equal(second.stores[0].items.p.cost,6499);
  for(const invalid of [{age:null},{age:''},{age:'31.02.2026'},{age:'27.12.2026'},{u:''},{size:-1},{cost:0},{cost:1.5},{cost:null}]){
    const row={...p,age:'26.12.2026',...invalid};
    assert.deepEqual(buildPrices([row],second,later).stores[0].items,second.stores[0].items);
    const bad=structuredClone(second);
    bad.stores[0].items.p=row;
    const e=FamilyMenuEngine.withPrices(bad,later);
    const b=e.basket(e.fresh(),0,{p:[1000,0]});
    assert.equal(b.cost,null);
    assert.deepEqual(b.staleDates,[]);
  }
});

test('read-only public catalog checks the exact SKU and keeps regional uncertainty in the feed', async()=>{
  const item={id:18735,name:'Морковь мытая',price:{current:98,currency:'RUB'},unit:'кг',url:'https://vkusvill.ru/goods/morkov-mytaya-18735/'};
  const row=vkusvillOffer('w',item,'18.12.2026');
  assert.equal(row.cost,9800);
  assert.equal(row.size,0);
  assert.equal(buildPrices([row],null,now).stores[9].items.w.general,true);
  assert.equal(vkusvillOffer('k',item,'18.12.2026'),undefined);
  assert.equal(vkusvillOffer('w',{...item,url:'https://not-a-retailer.test/'},'18.12.2026'),undefined);
  const calls=[];
  const rows=await vkusvillOffers(async(url,init)=>{
    assert.equal(url,'https://mcp.vkusvill.ru/mcp');
    const {id,method,params}=JSON.parse(init.body);
    if(method==='notifications/initialized') return new Response(null,{status:202});
    if(method==='initialize') return Response.json({id,result:{protocolVersion:'2025-06-18'}});
    calls.push(params.name);
    const text=JSON.stringify({ok:true,data:params.arguments.id===18735?item:{}});
    return Response.json({id,result:{content:[{text}]}});
  },0);
  assert.equal(rows.length,1);
  assert.equal(calls.length,Object.keys(globalThis.FamilyMenuData.items).length);
  assert.ok(calls.every(name=>name==='vkusvill_product_details'));
  assert.equal(samokatMetadata.scope,'mcp.samokat.showcase:view');
  assert.deepEqual(samokatMetadata.redirect_uris,['http://127.0.0.1:39147/samokat/return']);
});

test('atomic refresh keeps a usable file on total failure and never uses offline fixtures',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'family-price-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const database=path.join(dir,'test.sqlite');
  assert.equal(await readFamilyPrices(database),null);
  const page=table(pack).replace('18.12.2026',moscowDate());
  await refreshFamilyPrices(database,async u=>u===url?page:'',0);
  const data=await readFamilyPrices(database);
  assert.equal(data.stores[12].items.p.cost,21900);
  assert.ok(Object.keys(data.stores[0].items).every(k=>globalThis.FamilyMenuData.items[k].extra || ['h','l'].includes(k)));
  await assert.rejects(refreshFamilyPrices(database,async()=>'',0),/No family/);
  assert.deepEqual(await readFamilyPrices(database),data);
  await assert.rejects(refreshFamilyPrices(database,async u=>u===url?table(pack).replace('18.12.2026','31.02.2026'):'',0),/No family/);
  assert.deepEqual(await readFamilyPrices(database),data);
  await refreshFamilyPrices(database,async u=>u===url?table(loose).replace('18.12.2026',moscowDate()):'',0);
  assert.deepEqual((await readFamilyPrices(database)).stores[12].items.p,data.stores[12].items.p);
  assert.deepEqual(await readdir(dir),['family-menu-prices.json']);
});
