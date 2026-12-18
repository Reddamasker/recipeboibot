// Supplementary product references for the Moscow test feed. Run inside the
// test container via stdin. Never write status to another contour or advance
// the main crawler's asOf marker. No user/recipe DB operations.
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const targets = [
  ['f','ryba-moreprodukty-ikra/ryba/mintay-file-lyudi-lyubyat-400-g'],
  ['h','bakaleya/sol/sol-povarennaya-slavyanochka-1-kg'],
  ['c','myaso-i-ptica/ptica/grudka-petelinka-1-kg'],
  ['f','ryba-moreprodukty-ikra/ryba/mintay-file-kazhdyiy-den-600-g'],
  ['f','ryba-moreprodukty-ikra/ryba/mintay-file-metro-chef-800-g']
];
export async function supplement({ directory, read, parse, build, dryRun = false }) {
  const snapshot = path.join(directory,'family-menu-prices.json');
  const offers = [];
  for (const [k,slug] of targets) {
    const url = 'https://shopoclick.ru/items/produkty/'+slug;
    try { offers.push(...parse(await read(url),k,url)); }
    catch { /* Leave existing quotes with their original date. */ }
  }
  if (!offers.length) throw Error('No matching supplementary product offers');
  const original = await fs.readFile(snapshot,'utf8');
  const prev = JSON.parse(original);
  if (prev.region!=='Москва' || prev.stores?.length!==13 || !Number.isFinite(Date.parse(prev.asOf))) throw Error('Unknown Moscow snapshot');
  const next=build(offers,prev);
  next.asOf=prev.asOf;
  for (const [i,shop] of prev.stores.entries()) {
    if (shop.name!==next.stores[i].name || Object.keys(shop.items).some(k=>!next.stores[i].items[k])) throw Error('Cannot discard existing records');
  }
  if (!dryRun && JSON.stringify(next)!==original) {
    const tmp=snapshot+'.'+randomUUID()+'.tmp';
    try {
      await fs.writeFile(tmp,JSON.stringify(next),{flag:'wx',mode:0o600});
      if (await fs.readFile(snapshot,'utf8')!==original) throw Error('Main feed updated during refresh');
      await fs.rename(tmp,snapshot);
    } finally { await fs.rm(tmp,{force:true}); }
  }
  return {dryRun,offers:offers.length,items:next.stores.map(s=>Object.keys(s.items).length)};
}

if (import.meta.main) {
  const {config}=await import('./src/config.js');
  if(!config.testContour || config.botPlatform!=='telegram' || config.testBotUsername!=='recipeboi_test_bot' || path.dirname(config.databasePath)!=='/app/data') throw Error('Test bot only');
  const {readOfferPage,buildPrices}=await import('./src/family-prices.js');
  const {parseComparison}=await import('./src/family-price-parser.js');
  const read=async url=>{
    await new Promise(resolve=>setTimeout(resolve,750));
    return readOfferPage(url);
  };
  if(!['--check','--apply'].includes(process.argv[2])) throw Error('Expected --check or --apply');
  console.log(await supplement({directory:'/app/data',read,parse:parseComparison,build:buildPrices,dryRun:process.argv[2]==='--check'}));
}
