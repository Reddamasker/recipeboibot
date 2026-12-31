import moscowOffers from './family-moscow-offers-20261228.json' with {type:'json'};

// Public, store-specific product pages. These are product IDs and pack rules,
// never cached prices. read() must respect the site's Windows-1251 charset.
const shopUrl = 'https://msk-dom.svetoforonline.ru/';
const pantry = 'bakaleya-i-drugie-produkti/';
const vegetables = pantry+'ovoshchi,-frukti,-suhofrukti/';
const dairy = 'molochnaya-produktsiya/';
const products = [
  ['flour','0138158','muka-pshenichnaya-vs-ladya-2kg/muka-pshenichnaya-vs-ladya-2kg.htm',/^Мука пшеничная в\/с ЛАДЬЯ 2кг$/i],
  ['k','0001576',vegetables+'kapusta-svezhaya-bk,-ves.,-rossiya.htm',/^Капуста свежая б\/к/i],
  ['a','0000555',vegetables+'yabloko-fasovannoe-sezonnoe,-kalibr-65-.htm',/^Яблоко фасованное сезонное/i],
  ['u','0002909',vegetables+'luk-ves.-ot-2kg.htm',/^Лук вес.*от\s*2\s*кг/i],
  ['w','0003020',vegetables+'morkov-ves-fas-ot-2-kg.htm',/^Морковь вес.*от\s*2\s*кг/i],
  ['r','0139088',pantry+'bakaleya/krupi/krupnie-proizvoditeli-krupi/krupa-ris-shlifovanniy-1-s-gost-1-kg1.htm',/^Крупа рис шлифованный/i],
  ['q','0139759',pantry+'bakaleya/makaronnie-izdeliya/makaronnie-izdeliya-tverdiy-znak-gruppa-a,-vs,-450g.htm',/^Макаронные изделия/i],
  ['m','0136783',dairy+'moloko/moloko-pitevoe-ultrapasterizovannoe-s-asepticheskim-rozlivom-mdzh-3,2-bzmzh-1l.htm',/^Молоко питьевое/i],
  ['s','0139606',dairy+'kislomolochnaya-produktsiya/tvorog-gost-mdzh-9,-500-g,-bzmzh-ooo-sirodel.htm',/^Творог ГОСТ/i],
  ['y','0137248',dairy+'mestnie-proizvoditeli-molochnaya-pr-ya-markirovka1/smetana-ekomilk-mdzh-20-300-g-,-bzmzh-zao-ozeretskiy-molochniy-kombinat-ozeretskiy-molochniy-kombinat.htm',/^Сметана /i]
];

// Pin each new product to its own branch and SKU. Use only its identity
// and sale unit from the observation. Price and date must come from the page.
const addresses = new Map([
  [shopUrl,'ул. Домодедовская, д.7к1'],
  ['https://msk-kvesisskaya.svetoforonline.ru/','ул 1-я Квесисская, д.18 (Бутырский рынок)']
]);
const skus={broccoli:'0002851',cauliflower:'0002567',beet:'0139892',pork:'0003052',
  tuna:'0138295',beans:'0117173',o:'0135978',mushroom:'0139326'};
for(const {shop,k,label,size,u} of moscowOffers){
  if(shop!==5)continue;
  const url=new URL(u), branch=url.origin+'/';
  if(!addresses.has(branch)||!skus[k])throw Error('Unknown Moscow product');
  products.push([k,skus[k],url.pathname.slice(1),label,branch,size]);
}
const productUrl=([,,path,,branch=shopUrl])=>branch+path;

function extract(html, product) {
  const [k,sku,,match,branch=shopUrl,expectedSize]=product;
  const title = html.match(/<title>([^<]+?)\s+Купить в магазине СВЕТОФОР город Москва, ([^<]+)<\/title>/i);
  if (!title || title[2]!==addresses.get(branch)) return;
  const label = title[1].replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
  if (typeof match==='string' ? label!==match : !match.test(label)) return;
  // Limit parsing to this address. The same page also displays other stores.
  const offer = html.match(/<div class="block_cena" itemprop="offers"[\s\S]{1,2500}?(?=<div class="cart">)/)?.[0];
  if (!offer || !offer.includes('itemprop="priceCurrency" content="RUB"') ||
      !/itemprop="availability" href="https?:\/\/schema\.org\/InStock"/.test(offer)) return;
  const rubles = offer.match(/itemprop="price" content="(\d{1,6}\.\d{2})"/)?.[1];
  const cost = Math.round(Number(rubles)*100);
  if (!Number.isSafeInteger(cost) || cost<=0) return;
  const text = offer.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
  if (!text.includes('Артикул: '+sku+' ')) return;
  const date = text.match(/Актуально на:\s*(\d{4}-\d{2}-\d{2})(?:\s|$)/)?.[1];
  if (!date || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date) return;
  const age = date.split('-').reverse().join('.');
  const unit = text.match(/руб\.\/(кг|шт)\./)?.[1];
  const stock = text.match(/В наличии:\s*([\d.,]+)\s*(кг|шт)\./);
  if (!stock || stock[2]!==unit || !(Number(stock[1].replace(',','.'))>0)) return;
  const row = {shop:5,k,cost,label,age,u:productUrl(product)};
  if (expectedSize!==undefined) {
    const kg=text.match(/Вес единицы:\s*([\d.,]+)\s*кг(?:\s|$)/)?.[1];
    if (!kg || Number(kg.replace(',','.'))*1000!==(expectedSize||1000)) return;
    if (expectedSize ? unit!=='шт' : unit!=='кг' || !html.includes('ДАННЫЙ ТОВАР ПРОДАЁТСЯ НА ВЕС')) return;
    return {...row,size:expectedSize};
  }
  if (unit==='кг') {
    if (!['k','w','u','a'].includes(k)) return;
    const min = label.match(/от\s*(\d+)\s*кг/i);
    if (min) row.minQty = Number(min[1])*1000;
    return {...row,size:0};
  }
  if (['k','w','u','a'].includes(k)) return;
  const amount = label.match(/(\d+(?:[.,]\d+)?)\s*(кг|г|л)(?=[\s,.]|$)/i);
  if (!amount || (k==='m')!==(amount[2].toLowerCase()==='л')) return;
  const size = Number(amount[1].replace(',','.'))*(amount[2].toLowerCase()==='г'?1:1000);
  if (!Number.isSafeInteger(size) || size<=0) return;
  return {...row,size};
}

export async function specialPrices(read) {
  const rows = [];
  for (let i=0;i<products.length;i+=3) {
    const results = await Promise.allSettled(products.slice(i,i+3).map(async product=>
      extract(await read(productUrl(product)),product)));
    for (const result of results) if (result.status==='fulfilled' && result.value) rows.push(result.value);
  }
  return rows;
}

export const magnitCourgette = 'https://magnit.ru/product/3412080003-kabachki?shopCode=777788&shopType=1';

// The generic URL may show a different city. Require this branch and the
// matching pack in both the structured product and visible checkout price.
export function parseMagnitCourgette(html,k,url,age) {
  if (k!=='z'||url!==magnitCourgette||!/<title>Кабачки[^<]*\| г Москва, ул Псковская, д 6<\/title>/.test(html)) return [];
  const heading=html.match(/<h1\b[^>]*>([\s\S]{1,700}?)<\/h1>/)?.[1]?.replace(/<[^>]*>/g,'').trim();
  if (!/^Кабачки\s+700\s*г$/.test(heading||'')) return [];
  const visible=html.match(/data-test-id="v-product-detail-price-current"[^>]*>\s*<span[^>]*>([\d.,]+)\s*₽<\/span>/)?.[1];
  if(!visible)return [];
  for(const [,body] of html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    let p;
    try { p=JSON.parse(body); } catch { continue; }
    const o=p?.offers;
    if(p?.['@type']!=='Product'||p.name!=='Кабачки'||p.sku!=='3412080003'||Number(p.weight)!==0.7||
       o?.['@type']!=='Offer'||o.priceCurrency!=='RUB'||o.availability!=='https://schema.org/InStock'||
       !(o.price>0)||Number(visible.replace(',','.'))!==Number(o.price)) continue;
    return [{shop:2,k,size:700,cost:Math.round(Number(o.price)*100),label:'Кабачки 700 г',age,u:url}];
  }
  return [];
}
