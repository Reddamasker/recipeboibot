// Only the whitelisted public offer fields go over SSH. OAuth stays on the operator's PC.
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import {readSamokat} from './samokat-catalog.mjs';
import inventory from './samokat-products.json' with {type:'json'};

export function publicQuotes(offers) {
  return offers.map(({shop,k,size,cost,label,age,u})=>{
    const item=inventory[k];
    if(!item || shop!==12 || item.size!==size || item.name!==label || !Number.isSafeInteger(cost) ||
       cost<=0 || cost>10000000 || !/^\d\d\.\d\d\.\d{4}$/.test(age) ||
       u!=='https://samokat.ru/product/'+item.slug)throw Error('Unexpected public offer');
    return {shop,k,size,cost,label,age,u};
  });
}

// Self-contained for execution in the test container. The primary scheduler owns asOf.
export async function mergeSamokat({config,offers,buildPrices,apply=false}) {
  const fs=await import('node:fs/promises');
  const path=await import('node:path');
  const {randomUUID}=await import('node:crypto');
  if(!config.testContour || config.botPlatform!=='telegram' || config.testBotUsername!=='recipeboi_test_bot' ||
     path.dirname(config.databasePath)!=='/app/data')throw Error('Test Telegram only');
  if(!offers.length || offers.length>42 || new Set(offers.map(o=>o.k)).size!==offers.length || offers.some(o=>o.shop!==12 || !/^https:\/\/samokat\.ru\/product\/[a-z0-9-]+$/.test(o.u)))throw Error('Unexpected source');
  const file=path.join(path.dirname(config.databasePath),'family-menu-prices.json');
  const original=await fs.readFile(file,'utf8'), feed=JSON.parse(original);
  if(feed.region!=='Москва' || !Number.isFinite(Date.parse(feed.asOf)) ||
     feed.stores?.length!==13 || feed.stores[12].name!=='Самокат')throw Error('Unexpected snapshot');
  const store=buildPrices(offers,feed).stores[12];
  if(offers.some(o=>store.items[o.k]?.age!==o.age || store.items[o.k]?.u!==o.u) ||
     Object.keys(feed.stores[12].items).some(k=>!store.items[k]))throw Error('Invalid or obsolete price');
  feed.stores[12]=store;
  if(apply && JSON.stringify(feed)!==original) {
    const tmp=file+'.'+randomUUID()+'.tmp';
    try {
      await fs.writeFile(tmp,JSON.stringify(feed),{flag:'wx',mode:0o600});
      if(await fs.readFile(file,'utf8')!==original)throw Error('Snapshot changed during refresh');
      await fs.rename(tmp,file);
    } finally {await fs.rm(tmp,{force:true});}
  }
  return {apply,received:offers.length,items:Object.keys(store.items).length,asOf:feed.asOf};
}

export function syncTest(offers,apply=false) {
  const source=`import {config} from "./src/config.js";
    import {buildPrices} from "./src/family-prices.js";
    import fs from "node:fs";
    const offers=JSON.parse(fs.readFileSync(0,"utf8"));
    console.log(JSON.stringify(await (${mergeSamokat.toString()})({config,offers,buildPrices,apply:${apply===true}})));`;
  const command="docker exec --user node -i recipeboibot-test node --input-type=module -e '"+source.replaceAll("'","'\\''")+"'";
  const result=spawnSync('ssh',['-o','StrictHostKeyChecking=yes','-o','BatchMode=yes','-o','ConnectTimeout=12',
    '-i',os.homedir()+'/.ssh/recipeboibot_ed25519','root@89.223.123.75',command],
    {input:JSON.stringify(publicQuotes(offers)),encoding:'utf8',timeout:30000,windowsHide:true});
  if(result.status!==0)throw Error('Test feed update rejected: '+result.stderr?.slice(-350));
  return JSON.parse(result.stdout);
}
if(import.meta.main) {
  const mode=process.argv[2];
  if(!['--check','--apply'].includes(mode))throw Error('Use --check or --apply');
  const offers=await readSamokat();
  console.log(syncTest(offers));
  if(mode==='--apply')console.log(syncTest(offers,true));
}
