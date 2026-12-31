import test from 'node:test';
import assert from 'node:assert/strict';
import offers from '../src/family-moscow-offers-20261228.json' with {type:'json'};
import {buildPrices,readOfferPage,withExtraPrices} from '../src/family-prices.js';
import {parseComparison,parseHistory} from '../src/family-price-parser.js';
import {specialPrices} from '../src/family-prices-special.js';
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';

const now=Date.parse('2026-12-28T12:00:00Z'), day=86400000;
const find=(shop,k)=>offers.find(r=>r.shop===shop&&r.k===k);
const sv=offers.filter(r=>r.shop===5);
const ids={broccoli:'0002851',cauliflower:'0002567',beet:'0139892',pork:'0003052',tuna:'0138295',beans:'0117173',o:'0135978',mushroom:'0139326'};
const addresses=['ул. Домодедовская, д.7к1','ул 1-я Квесисская, д.18 (Бутырский рынок)'];
function page({k,label,size,cost}){
  const unit=size?'шт':'кг',addr=addresses[Number(k==='beans'||k==='o')];
  return `<title>${label.replaceAll('"','&quot;')} Купить в магазине СВЕТОФОР город Москва, ${addr}</title>
   <div class="block_cena" itemprop="offers"><meta itemprop="price" content="${(cost/100).toFixed(2)}">
   <meta itemprop="priceCurrency" content="RUB"><link itemprop="availability" href="http://schema.org/InStock">
   <small>руб./${unit}.</small> Артикул: ${ids[k]} Вес единицы: ${(size||1000)/1000}кг
   В наличии: 15 ${unit}. Актуально на: 2026-12-28 </div><div class="cart"></div>
   ${size?'':'ДАННЫЙ ТОВАР ПРОДАЁТСЯ НА ВЕС'} <div>Другой магазин <meta itemprop="price" content="0.01"></div>`;
}
const collect=change=>specialPrices(async url=>{
  const r=sv.find(row=>row.u===url);
  return r?change(page(r),r):'';
});

test('eight Moscow Svetofor products require the selected address, SKU, price, stock and packaging',async()=>{
  assert.equal(sv.length,8);
  assert.deepEqual(await collect(s=>s),sv);
  for(const change of [
    s=>s.replace('город Москва','город Тула'),
    s=>s.replace(addresses[0],'Другая точка').replace(addresses[1],addresses[0]),
    (s,r)=>s.replace(ids[r.k],'0000000'),
    (s,r)=>s.replace(r.label.split(' ')[0],'Подмена'),
    s=>s.replace('InStock','OutOfStock'), s=>s.replace('15 ','0 '),
    s=>s.replace('RUB','USD'),s=>s.replace('2026-12-28','2026-02-31'),
    s=>s.replace('Вес единицы: ','Вес единицы: 9'),
    (s,r)=>s.replaceAll(r.size?'шт.':'кг.',r.size?'кг.':'шт.')
  ])assert.deepEqual(await collect(change),[]);
  assert.deepEqual(await collect(s=>s.replace('ДАННЫЙ ТОВАР ПРОДАЁТСЯ НА ВЕС','')),sv.filter(r=>r.size));
  const fresh=await collect(s=>s.replace('2026-12-28','2026-12-29').replace('83.50','89.91'));
  assert.ok(fresh.every(r=>r.age==='29.12.2026'));
  assert.equal(fresh.find(r=>r.k==='beet').cost,8991);
});

test('new Moscow observations retain exact units, dates and later prices across refreshes',()=>{
  const base=buildPrices([],null,now), data=withExtraPrices(base,now);
  assert.equal(new Set(offers.map(r=>r.shop+'-'+r.k)).size,offers.length);
  const old=withExtraPrices(base,now-day);
  const later=buildPrices([],data,now+9*day);
  const E=FamilyMenuEngine.withPrices(later,now+9*day);
  assert.equal(base.asOf,data.asOf);
  for(const {shop,k,...p} of offers){
    assert.ok([3,5].includes(shop));
    assert.deepEqual(later.stores[shop].items[k],p);
    assert.ok(!base.stores[shop].items[k]);
    assert.ok(!old.stores[shop].items[k]);
    const b=E.basket(E.fresh(),shop,{[k]:[p.size||250,0]});
    assert.equal(b.cost,p.size?p.cost:Math.round(p.cost/4));
    assert.deepEqual(b.staleDates,[p.age]);
  }
  const newer=buildPrices([{...find(5,'beet'),cost:7500,age:'29.12.2026'}],data,now+day);
  assert.equal(withExtraPrices(newer,now+day).stores[5].items.beet.cost,7500);
});

test('pinned Moscow pages cannot enable arbitrary stores, products or weights',async()=>{
  for(const row of [find(5,'broccoli'),find(5,'o'),find(3,'p')]){
    for(const bad of [{shop:2},{k:'salmon'},{label:'Совсем другой товар'},{size:row.size?0:1000},{u:row.u+'?other=1'}]){
      const r={...row,...bad};
      assert.equal(buildPrices([r],null,now).stores[r.shop].items[r.k],undefined);
    }
  }
  await assert.rejects(readOfferPage(find(5,'o').u+'?other=1'),/Unsupported/);
  await assert.rejects(readOfferPage('https://mos.proshoper.ru/'),/Unsupported/);
});

test('Dixy accepts only the confirmed plain pork and the dated Moscow onion history',()=>{
  const pork=find(3,'pork'),u='https://inflationindex.ru/product/418';
  const page=`Цены в магазинах Москвы <span class="pp-date">на 28.12.2026</span>
    <table id="productList"><tr class="instock is_purchasable"><td>250 ₽</td><td>Дикси</td><td>${pork.label}</td></tr></tbody>`;
  assert.deepEqual(parseComparison(page,'pork',pork.u),[pork]);
  assert.deepEqual(parseComparison(page.replace('400 г','в маринаде 400 г'),'pork',pork.u),[]);
  const hist='<h1>Лук репчатый 1кг</h1> Магазин: Дикси dixy.ru, Москва <tr><td>2026-12-27</td><td>54.99 ₽</td></tr>';
  const [row]=parseHistory(hist,'u',u);
  assert.deepEqual([row.shop,row.size,row.cost,row.age],[3,1000,5499,'27.12.2026']);
  assert.deepEqual(parseHistory(hist,'u',u+'0'),[]);
  assert.deepEqual(parseHistory(hist.replace('Москва','Тверь'),'u',u),[]);
  assert.deepEqual(parseHistory(hist.replace('1кг','500г'),'u',u),[]);
});
