// Separate price supplement. Only the fixed public product dictionary
// goes to the scheduled collectors, never the contents of a user's menu.
import fs from 'node:fs/promises';
import path from 'node:path';
import seed from './menu-offers-20261220.json' with {type:'json'};
import { setTimeout as wait } from 'node:timers/promises';
import { publicCatalogClient } from './family-vkusvill.js';
import { moscowDate } from './family-price-parser.js';
import { priceDay, readOfferPage } from './family-prices.js';
import '../public/family-menu-data.js';
import '../public/menu-products.js';
const {supplemental,normalize}=globalThis.MenuProducts;
const match={
  cream10:/^сливки (?:ультрапастеризованные |пастеризованные )?10%/,cream20:/^сливки (?:ультрапастеризованные |пастеризованные )?20%/,cream33:/^сливки (?:ультрапастеризованные |пастеризованные )?33%/,
  parmesan:/^сыр пармезан /,mozzarella:/^сыр моцарелла /,feta:/^сыр фета /,
  butter:/^(?:масло сливочное|сливочное масло) /,olive:/^(?:масло оливковое|оливковое масло) /,
  soy:/^(?:соус соевый|соевый соус) /,garlic:/^чеснок (?:свежий |очищенный |вес|[0-9])/,lemon:/^лимоны? (?:свеж|вес|[0-9])/,
  onionGreen:/^(?:лук зеленый|зеленый лук) /,dill:/^укроп /,parsley:/^петрушка /,zucchini:/^(?:кабачки? )?цукини /,
  eggplant:/^баклажаны? /,freshMushroom:/^шампиньоны /,tomatoPaste:/^(?:паста томатная|томатная паста) /,
  sugar:/^сахар (?:белый|песок|свекловичный|[0-9])/,blackPepper:/^перец черный молотый /,paprika:/^паприка (?:молотая|сладкая молотая) /,
  honey:/^мед /,banana:/^бананы? (?:вес|[0-9]|свеж)/,avocado:/^авокадо (?:хасс |хаас |вес|[0-9])/,
  kefir:/^кефир /,yogurt:/^йогурт греческий /,couscous:/^(?:крупа )?кускус /,bulgur:/^(?:крупа )?булгур /,
  turkey:/^(?:филе грудки индейки|филе индейки|индейка филе грудки) /,mince:/^фарш (?:говяжий|из говядины) /,
  bacon:/^бекон /,mustard:/^горчица /,mayonnaise:/^майонез /,cocoa:/^какао порошок /,starch:/^крахмал кукурузный /,
  baking:/^разрыхлитель /,yeast:/^дрожжи сухие /,pita:/^лаваш /
};
export function packFor(key,product,shop,age){
  const item=supplemental[key], label=product.name?.replace(/&nbsp;|\s+/g,' ').trim();
  if(!item||!label||label.length>180||!match[key]?.test(normalize(label)+' ')||
      /(?:\sс\s|со вкусом|заморож|маринов|готовое блюдо|в соусе|смесь|растительн|шоколад|сушен|для кофе|консервир|обжар|нарезка с |[\d]\s*[×xх]\s*\d)/i.test(label))return;
  if(key==='mince'&&/(?:свин|курин|индей|баран| и |растит)/i.test(label))return;
  if(!Number.isSafeInteger(product.cost)||product.cost<1||product.cost>1000000)return;
  if(shop===9?!/^https:\/\/vkusvill\.ru\/goods\/[\w-]+\/$/.test(product.url):shop!==11||!/^https:\/\/lavka\.yandex\.ru\/good\/[\w-]+$/.test(product.url))return;
  const weights=[...label.matchAll(/(\d+(?:[.,]\d+)?)\s*(кг|г|мл|л)(?=$|[\s,)])/gi)];
  let size;
  if(product.unit==='кг' && item.unit==='г')size=0;
  else if(weights.length===1 && (product.unit==='шт'||shop===11)){
    const [,q,u]=weights[0];
    if((u.endsWith('л')?'мл':'г')!==item.unit)return;
    size=Math.round(Number(q.replace(',','.'))*(u==='л'||u==='кг'?1000:1));
    if(!size||size>10000)return;
  }else return;
  return {size,cost:product.cost,label,age,u:product.url,...(shop===9?{general:true}:{})};
}
export async function searchMarket(rpc,q){
  const message=await rpc('tools/call',{name:'vkusvill_products_search',arguments:{q,limit:10}});
  const result=JSON.parse(message.content[0].text);
  if(!result.ok||!Array.isArray(result.data?.items)||result.data.meta?.personalized!==false)throw Error('Catalog unavailable');
  const concentration=q.match(/\d+(?:[.,]\d+)?\s*%/)?.[0].replace(/\s/g,'').replace(',','.');
  return result.data.items.filter(p=>p?.price?.currency==='RUB'&&Number.isFinite(p.price.current)&&p.price.current>0&&
    typeof p.name==='string' && (!concentration||p.name.match(/\d+(?:[.,]\d+)?\s*%/)?.[0].replace(/\s/g,'').replace(',','.')===concentration) && /^https:\/\/vkusvill\.ru\/goods\/[\w-]+\/$/.test(p.url)).slice(0,10)
    .map(p=>({name:p.name.replace(/&nbsp;/g,' ').trim().slice(0,180),unit:p.unit==='кг'?'кг':p.unit==='шт'?'шт':'',cost:Math.round(p.price.current*100),url:p.url}));
}
export async function collectMarket({open=publicCatalogClient,read=readOfferPage,pause=750}={}){
  const age=moscowDate(), rows={9:{},11:{}};
  function consider(key,product,shop){
    const row=packFor(key,product,shop,age),last=rows[shop][key];
    if(row&&(!last||row.cost/(row.size||1000)<last.cost/(last.size||1000)))rows[shop][key]=row;
  }
  const client=await open().catch(()=>null);
  if(client){
    let failures=0;
    for(const [key,item] of Object.entries(supplemental)){
      try{for(const p of await searchMarket(client,item.name))consider(key,p,9);failures=0;}
      catch{if(++failures>=2)break;}
      if(pause)await wait(pause);
    }
  }
  for(const category of ['milk_products','cheese','oils_sauces_spices','ovoshchi_griby_i_zelen','Frukty_i_yagody','makarony_krupy_muka','kefir_smetana_tvorog','beef_pork']){
    try{
      const html=await read('https://lavka.yandex.ru/catalog/grocery/category/'+category);
      if(!/"address":"[^"]{0,90}Москва[ ,]/i.test(html))continue;
      for(const card of html.split('data-type="product-card-link"').slice(1)){
        const path=card.match(/^\s*href="(\/good\/[a-z0-9_-]+)"/i)?.[1];
        const name=card.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/)?.[1]?.replace(/<[^>]*>/g,'').trim();
        const prices=[...card.matchAll(/data-testid="price-(old-)?text"[^>]*>([^<]+)</g)];
        const price=(prices.find(p=>p[1])||prices[0])?.[2].replace(/[\s\u00a0]/g,'').replace(',','.');
        if(!path||!name||!/^\d+(\.\d\d?)?₽$/.test(price))continue;
        for(const key of Object.keys(supplemental))consider(key,{url:'https://lavka.yandex.ru'+path,name,cost:Math.round(parseFloat(price)*100)},11);
      }
    }catch{ /* A missing page cannot confirm price or absence. */ }
    if(pause)await wait(pause);
  }
  return rows;
}

// A failed or partial refresh must not replace a confirmed pack with an
// undated value, even when reloading the separate personal-menu cache.
export function mergeMenuOffers(previous, incoming, now=Date.now()){
  const today=priceDay(moscowDate(now)), result={9:{},11:{}};
  for(const rows of [previous,incoming])for(const shop of [9,11]){
    for(const [key,p] of Object.entries(rows?.[shop]||{})){
      const date=priceDay(p?.age);
      if(!Object.hasOwn(supplemental,key)||!Number.isFinite(date)||date>today||
          typeof p.label!=='string'||typeof p.u!=='string')continue;
      const pack=packFor(key,{name:p.label,cost:p.cost,url:p.u,unit:p.size===0?'кг':'шт'},shop,p.age);
      const old=result[shop][key];
      if(pack && pack.size===p.size && (!old||priceDay(old.age)<=date))result[shop][key]=pack;
    }
  }
  return result;
}
let offers=mergeMenuOffers(null,seed);
export function withMenuOffers(feed){
  if(!feed)return feed;
  const merged=mergeMenuOffers(offers,{9:feed.stores[9]?.items,11:feed.stores[11]?.items});
  return {...feed,stores:feed.stores.map((s,i)=>merged[i]?{...s,items:{...s.items,...merged[i]}}:s)};
}
export function scheduleMenuOffers(database,log){
  const file=path.join(path.dirname(database),'menu-offers.json');
  async function tick(){
    try{
      const cached=await fs.readFile(file,'utf8').then(JSON.parse).catch(()=>null);
      if(cached?.rows)offers=mergeMenuOffers(offers,cached.rows);
      if(cached?.day!==moscowDate()){
        const rows=await collectMarket();
        if(Object.values(rows).some(group=>Object.keys(group).length)){
          offers=mergeMenuOffers(offers,rows);
          await fs.writeFile(file+'.tmp',JSON.stringify({day:moscowDate(),rows:offers}),{mode:0o600});
          await fs.rename(file+'.tmp',file);
        }
      }
    }catch{log('warn','menu_offers_unavailable');}
    finally{setTimeout(tick,3600000).unref();}
  }
  void tick();
}

// Only an explicit, confirmed product search may send text to this provider.
// No account details, address, authorization or menu contents are forwarded.
let pending=0;
export async function lookupMarket(input){
  const q=typeof input?.q==='string'?input.q.trim().replace(/\s+/g,' '):'';
  if(!/^[а-яёa-z][а-яёa-z 0-9.,%\-]{1,63}$/iu.test(q)||/\d{5}/.test(q))throw Object.assign(Error('Введи название продукта.'),{status:400});
  if(pending>=3)throw Object.assign(Error('Поиск занят. Попробуй позже.'),{status:429});
  pending++;
  try{return {items:await searchMarket(await publicCatalogClient(),q),date:moscowDate()};}
  catch{throw Object.assign(Error('Каталог временно недоступен. Попробуй позже.'),{status:503});}
  finally{pending--;}
}
