import path from 'node:path';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { stores, moscowDate, parseCenza, parseComparison, parseHistory, parseLavka } from './family-price-parser.js';
import { specialPrices, magnitCourgette, parseMagnitCourgette } from './family-prices-special.js';
import { vkusvillOffers } from './family-vkusvill.js';
import products from './family-price-sources.json' with { type: 'json' };
import extraOffers from './family-extra-offers-20261218.json' with { type: 'json' };
import moscowOffers from './family-moscow-offers-20261228.json' with {type:'json'};
import fishOffers from './family-fish-offers-20261219.json' with { type: 'json' };

// Static inventory. No user-provided address, product, cookie or URL leaves the bot.
const history = {"200":"g","201":"g","224":"q","225":"q","236":"v","237":"v","247":"m","248":"m","258":"m","264":"w","294":"t","297":"t","398":"a","399":"a","415":"u","416":"u","418":"u","565":"t"};
const cenza = {grechka:'g',ris:'r','kurinaya-grudka':'c',yajca:'e',pomidory:'t',kartofel:'p','maslo-podsolnechnoe':'v',makarony:'q',
  chechevica:'l', morkov:'w', mintaj:'f', sol:'h', moloko:'m', smetana:'y', tvorog:'s', luk:'u', ogurcy:'cucumber', 'sladkij-perec':'pepper'};
const lavka = {
  ovoshchi_griby_i_zelen:[...'tzwpuk','cucumber','pepper','beet','pumpkin'], milk_products:'me', Frukty_i_yagody:'a',
  kefir_smetana_tvorog:'sy', 'ves-hleb-i-lepeshki-msk-spb':'b',
  frozen_fish:['f','cod','trout','pinkSalmon','salmon','hake'],
  beef_pork:['c','beef','pork'], makarony_krupy_muka:[...'rqgl','flour'], hlopya_i_myusli:'o', oils_sauces_spices:'vh', cheese:['cheese']
};
const hosts = new Set(['shopoclick.ru','vkusvill.ru','samokat.ru','cenza.io','inflationindex.ru','lavka.yandex.ru','msk-dom.svetoforonline.ru']);
const soldByWeight = new Set([...'atzwpukcf','cucumber','pepper','beef']);
// The leaflet and the second Moscow store are valid only for the pinned
// product pages. Do not extend the general host or loose-product lists.
const pinned = new Map(moscowOffers.filter(r=>!r.size || !hosts.has(new URL(r.u).host)).map(r=>[r.u,r]));
const file = database => path.join(path.dirname(database),'family-menu-prices.json');
const allowed = value => {
  try {
    const url = new URL(value);
    return url.href===magnitCourgette || pinned.has(value) || (url.protocol==='https:' && hosts.has(url.host) && !url.username && !url.password);
  } catch { return false; }
};

export async function readOfferPage(url) {
  if (!allowed(url)) throw new Error('Unsupported price source');
  const response = await fetch(url,{ redirect:'error', signal:AbortSignal.timeout(15000) });
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
    await response.body?.cancel();
    throw new Error('No public catalog');
  }
  const charset = /windows-1251/i.test(response.headers.get('content-type')) || new URL(url).hostname==='msk-dom.svetoforonline.ru' ? 'windows-1251' : 'utf-8';
  const decoder = new TextDecoder(charset);
  let length = 0, text = '';
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 8000000) throw new Error('Large catalog');
    text += decoder.decode(chunk, {stream:true});
  }
  return text + decoder.decode();
}

export async function collectPrices(read = readOfferPage, now = Date.now(), pause = 500) {
  const gathered = [], tasks = [];
  let failed = 0;
  for (const [k,links] of Object.entries(products)) {
    for (const slug of links) tasks.push(['https://shopoclick.ru/items/produkty/'+slug, k, parseComparison]);
  }
  for (const [n,k] of Object.entries(history)) tasks.push(['https://inflationindex.ru/product/'+n,k,parseHistory]);
  for (const [category,k] of Object.entries(cenza)) tasks.push(['https://cenza.io/ceny/'+category,k,parseCenza]);
  tasks.push([magnitCourgette,'z',(html,k,url)=>parseMagnitCourgette(html,k,url,moscowDate(now))]);
  for (const [cat,ks] of Object.entries(lavka)) tasks.push(['https://lavka.yandex.ru/catalog/grocery/category/'+cat,ks,
    (html,keys)=>parseLavka(html,keys,moscowDate(now))]);
  const total = tasks.length;
  async function worker() {
    while (tasks.length) {
      const [url,k,parse] = tasks.shift();
      try {
        const rows = parse(await read(url),k,url);
        gathered.push(...rows);
        if (!rows.length) failed++;
      } catch { failed++; }
      if (pause) await wait(pause);
    }
  }
  await Promise.all([worker(),worker()]);
  const special = await specialPrices(read);
  const general = read===readOfferPage ? await vkusvillOffers().catch(()=>[]) : [];
  return {offers:[...gathered,...special,...general], total, failed, special:special.length};
}

export const priceDay = value => {
  if (typeof value !== 'string' || !/^\d\d\.\d\d\.\d{4}$/.test(value)) return NaN;
  const iso = value.split('.').reverse().join('-'), t = Date.parse(iso);
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(iso) ? t : NaN;
};
export function buildPrices(rows, previous, now = Date.now()) {
  const today = priceDay(moscowDate(now));
  const result = {asOf:new Date(now).toISOString(),region:'Москва',stores:stores.map(name=>({name,items:{}}))};
  // Keep the last dated observation across failures. The engine marks items older
  // than seven Moscow calendar days as stale, irrespective of snapshot time.
  function consider({shop,k,size,cost,label,age,u,minQty}, old=false) {
    const date = priceDay(age);
    const source=pinned.get(u);
    const exact=source && source.shop===shop && source.k===k && source.size===size && source.label===label;
    if (source && !exact) return;
    if (!Number.isInteger(shop) || !stores[shop] || !Object.hasOwn(products,k) ||
        !Number.isSafeInteger(size) || size<0 || size>10000 || (!size && !soldByWeight.has(k) && !exact) ||
        !Number.isSafeInteger(cost) || cost<=0 || cost>10000000 || !allowed(u) ||
        typeof label!=='string' || !label.trim() || label.length>200 || !Number.isFinite(date) || date>today ||
        (minQty!==undefined && (!Number.isSafeInteger(minQty) || minQty<1 || minQty>100000))) return;
    const items = result.stores[shop].items;
    const current = items[k];
    if (current && (date<priceDay(current.age) || date===priceDay(current.age) &&
      (old || cost/(size||1000)>=current.cost/(current.size||1000)))) return;
    items[k] = {size,cost,label,age,u,...(shop===9 && new URL(u).host==='vkusvill.ru' ? {general:true} : {}),...(minQty ? {minQty} : {})};
  }
  for (const row of rows) if (row) consider(row);
  if (previous?.region==='Москва') {
    for (const [shop,store] of result.stores.entries()) {
      const prev = previous.stores?.[shop];
      if (prev?.name!==store.name) continue;
      for (const [k,item] of Object.entries(prev.items||{})) consider({...item,k,shop},true);
    }
  }
  return result;
}

// A rollout can reuse a snapshot created before the new products existed.
// Add dated catalog observations in memory only, never redate the base feed
// or overwrite newer offers. The next daily refresh uses the regular sources.
export function withExtraPrices(snapshot, now=Date.now()) {
  if (snapshot?.region!=='Москва' || snapshot.stores?.length!==stores.length) return snapshot;
  // The Moscow batch was first verified on 28 December. Its older price
  // for peppers must not leak into earlier historical calculations.
  const batch=now>=Date.parse('2026-12-28T00:00:00+03:00') ? moscowOffers : [];
  const available=buildPrices([...extraOffers,...fishOffers,...batch],null,now);
  const validated=buildPrices([],snapshot,now);
  return {...snapshot,stores:snapshot.stores.map((store,i)=>{
    if (store?.name!==stores[i] || !store.items) return store;
    const items={...store.items};
    for (const [k,offer] of Object.entries(available.stores[i].items)) {
      const prior=validated.stores[i].items[k];
      if (!prior || priceDay(prior.age)<priceDay(offer.age)) items[k]=offer;
    }
    return {...store,items};
  })};
}

export async function readFamilyPrices(database) {
  try {
    const snapshot = JSON.parse(await readFile(file(database),'utf8'));
    if (!Number.isFinite(Date.parse(snapshot.asOf)) || snapshot.region!=='Москва' || snapshot.stores?.length!==stores.length) return null;
    return withExtraPrices(snapshot);
  } catch { return null; }
}

export async function refreshFamilyPrices(database, read = readOfferPage, pause = 500) {
  const {offers,total,failed,special} = await collectPrices(read,Date.now(),pause);
  if (!offers.length) throw new Error('No family prices collected');
  const now=Date.now();
  const valid=buildPrices(offers,null,now);
  if (!valid.stores.some(s=>Object.keys(s.items).length)) throw new Error('No family prices validated');
  const target = file(database), tmp = target+'.'+randomUUID()+'.tmp';
  const readCurrent=()=>readFile(target,'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
  const original=await readCurrent();
  const previous=original===null?null:JSON.parse(original);
  if(original!==null && (previous?.region!=='Москва' || previous.stores?.length!==stores.length ||
      stores.some((name,i)=>previous.stores[i]?.name!==name || !previous.stores[i].items)))
    throw Error('Cannot safely merge the previous family prices');
  const snapshot = buildPrices(offers,withExtraPrices(previous,now),now);
  try {
    await writeFile(tmp,JSON.stringify(snapshot),{flag:'wx',mode:0o600});
    const current=await readCurrent();
    if (current!==original) throw Error('Family prices changed during refresh');
    await rename(tmp,target);
  } finally { await rm(tmp,{force:true}); }
  return {total,failed,special,offers:offers.length,items:snapshot.stores.map(s=>Object.keys(s.items).length)};
}

// One scheduler per Telegram application. Only public offers are read.
// No network work in requests, preview, import workers or the MAX bridge.
export function scheduleFamilyPrices(database,log) {
  async function tick() {
    try {
      const previous = await readFamilyPrices(database);
      if (!previous || moscowDate(Date.parse(previous.asOf))!==moscowDate()) {
        log('info','family_prices_refreshed',await refreshFamilyPrices(database));
      }
    } catch { log('warn','family_prices_unavailable'); }
    finally { setTimeout(tick,3600000).unref(); }
  }
  setTimeout(tick,30000).unref();
}

if (import.meta.main) {
  // Explicit local collector. Does not read bot configuration or open a DB.
  console.log(await refreshFamilyPrices(path.resolve('./data/recipes.sqlite')));
}
