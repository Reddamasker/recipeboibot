import test from 'node:test';
import assert from 'node:assert/strict';
import { specialPrices, magnitCourgette, parseMagnitCourgette } from '../src/family-prices-special.js';

test('Magnit requires the same Moscow branch, pack, available SKU and visible price',()=>{
  const doc='<title>Кабачки – купить | г Москва, ул Псковская, д 6</title><h1>Кабачки <span>700г</span></h1>'+
    '<div data-test-id="v-product-detail-price-current"><span>279,99 ₽</span></div>'+
    '<script type="application/ld+json">'+JSON.stringify({'@type':'Product',name:'Кабачки',sku:'3412080003',weight:'0.7',
      offers:{'@type':'Offer',price:279.99,priceCurrency:'RUB',availability:'https://schema.org/InStock'}})+'</script>';
  const parse=(h,u=magnitCourgette)=>parseMagnitCourgette(h,'z',u,'18.12.2026');
  assert.deepEqual(parse(doc),[{shop:2,k:'z',size:700,cost:27999,label:'Кабачки 700 г',age:'18.12.2026',u:magnitCourgette}]);
  for(const [a,b] of [['Москва','Казань'],['700г','750г'],['0.7','0.8'],['279,99','39,90'],['RUB','USD'],['InStock','OutOfStock'],['3412080003','0']])
    assert.deepEqual(parse(doc.replace(a,b)),[]);
  assert.deepEqual(parse(doc,magnitCourgette.split('?')[0]),[]);
});

function product({label='ЛУК вес. (от 2кг)',sku='0002909',unit='кг',stock=7,day='2026-12-18'}={}) {
  return `<title>${label} Купить в магазине СВЕТОФОР город Москва, ул. Домодедовская, д.7к1</title>
  <div class="block_cena" itemprop="offers" itemscope="" itemtype="http://schema.org/Offer">
    <meta itemprop="price" content="37.90"><meta itemprop="priceCurrency" content="RUB">
    <link itemprop="availability" href="http://schema.org/InStock"><small>руб./${unit}.</small></div>
    <div>Артикул:</div><div>${sku}</div><div>В наличии:</div><div>${stock} ${unit}.</div>
    <div>Актуально на:</div><div>${day}</div></div><div class="cart"></div>
    <div>Соседние магазины</div><meta itemprop="price" content="1.00">
    <div>В наличии:</div><div>9 кг.</div><div>Актуально на:</div><div>2026-12-19</div>`;
}

test('Svetofor matches a Moscow product, its own date and units, while isolating individual failures', async () => {
  const rows=await specialPrices(async url=>{
    assert.equal(new URL(url).hostname,'msk-dom.svetoforonline.ru');
    if (url.includes('/luk-ves.')) return product();
    if (url.includes('/tvorog-')) return product({label:'Творог ГОСТ 9%, 500 г',sku:'0139606',unit:'шт'});
    if (url.includes('/moloko-pitevoe-')) return product({label:'Молоко питьевое 1л',sku:'0136783',unit:'шт'});
    throw new Error('timeout');
  });
  assert.equal(rows.length,3);
  assert.deepEqual(rows.map(({shop,k,size,minQty,cost,age})=>[shop,k,size,minQty,cost,age]),[
    [5,'u',0,2000,3790,'18.12.2026'],[5,'m',1000,undefined,3790,'18.12.2026'],
    [5,'s',500,undefined,3790,'18.12.2026']
  ]);
  assert.match(rows[0].u,/^https:\/\/msk-dom\.svetoforonline\.ru\/.*\/luk-ves\.-ot-2kg\.htm$/);
});
test('Svetofor ignores missing dates, mismatched products and empty stock even if nearby stores have offers', async () => {
  for (const html of [product({stock:0}),product({sku:'999'}),product({day:'2026-02-29'}),
    product({day:''}),product({label:'Конфеты'}),product().replace('InStock','OutOfStock'),
    product().replace('Домодедовская','Соседняя'),product().replace('RUB','USD'),
    product().replace('37.90','0.00'),product({unit:'шт'}),'error']) {
    assert.deepEqual(await specialPrices(async()=>html),[]);
  }
});
