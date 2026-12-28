// Moscow reference storefront. No account addresses, cart or order access.
import inventory from './samokat-products.json' with {type:'json'};
import {moscowDate} from '../src/family-price-parser.js';
import {connect, readTools} from './samokat-login.mjs';

export async function catalogTools(client) {
  const result=await client.request('mcpServerStatus/list',{serverName:'samokat'});
  const server=result.data.find(s=>s.name==='samokat');
  if(!server || server.authStatus!=='oAuth') return {connected:false,tools:[]};
  const tools=Object.entries(server.tools).filter(([name])=>
    /(?:product|showcase|search|catalog)/i.test(name) &&
    !/(?:cart|checkout|order|update|delete|set_|add_|address|profile)/i.test(name)
  ).map(([name,t])=>({name,fields:Object.keys(t.inputSchema?.properties||{}),required:t.inputSchema?.required||[]}));
  return {connected:true,tools};
}

export async function openCatalog(client) {
  const {thread}=await client.request('thread/start',{
    ephemeral:true,cwd:process.cwd(),approvalPolicy:'never',sandbox:'read-only'
  });
  return async (tool,args)=>{
    if(!readTools.includes(tool))throw Error('Not a catalog operation');
    const result=await client.request('mcpServer/tool/call',{
      threadId:thread.id,server:'samokat',tool,arguments:args
    });
    if(result.isError)throw Error('Samokat catalog request failed. Check the isolated login.');
    return result.structuredContent || JSON.parse(result.content[0].text);
  };
}

export async function collectSamokat(catalog,now=Date.now()) {
  const {addresses}=await catalog('user_search_addresses',{cityId:'msk',query:'Театральная площадь, 1'});
  // Public Bolshoi Theatre building, Moscow. Do not select an arbitrary suggestion.
  const building=addresses.find(a=>a.isBuilding && a.gisAddressId &&
    Math.abs(a.lat-55.760064)<0.0004 && Math.abs(a.lon-37.618627)<0.0004);
  if(!building)throw Error('Moscow reference building missing');
  const {showcaseId}=await catalog('showcase_resolve_showcase',{gisAddressId:building.gisAddressId});
  if(!showcaseId)throw Error('No Moscow storefront');
  const entries=Object.entries(inventory), offers=[];
  for(let i=0;i<entries.length;i+=10) {
    const group=entries.slice(i,i+10);
    const {products}=await catalog('showcase_get_products',{showcaseId,productIds:group.map(([,p])=>p.id)});
    if(!Array.isArray(products))throw Error('Missing product list');
    for(const [k,p] of group) {
      // The exact name includes the pack weight. For 1–1.5 kg cabbage use the guaranteed minimum.
      const current=products.find(x=>x.id===p.id && x.slug===p.slug && x.name===p.name &&
        x.netContentUnit===p.unit && x.quantity>0 && x.adult===false);
      if(!current || !Number.isFinite(current.price) || current.price<=0 || current.price>100000)continue;
      // The can is labelled in ml. Require an independent mass in grams from the same SKU.
      if(p.checkWeight){
        const detail=await catalog('showcase_get_product',{showcaseId,product:p.id});
        const item=detail?.product||detail;
        if(item?.id!==p.id || item.slug!==p.slug || item.name!==p.name ||
          item.adult!==false || !(item.quantity>0) || item.price!==current.price ||
          !item.attributes?.some(a=>a.name==='Вес' && a.unit==='г' && Number(a.value)===p.size))continue;
      }
      offers.push({shop:12,k,size:p.size,cost:Math.round(current.price*100),label:p.name,
        age:moscowDate(now),u:'https://samokat.ru/product/'+p.slug});
    }
  }
  if(!offers.length)throw Error('No matching Samokat products');
  return offers;
}

export async function readSamokat() {
  const client=await connect();
  try {return await collectSamokat(await openCatalog(client));}
  finally {client.close();}
}
if(import.meta.main) {
  if(process.argv[2]==='--check') {
    const offers=await readSamokat();
    console.log(offers.length,'Samokat products',offers[0].age,offers.map(o=>o.k).join(''));
  } else {
    const client=await connect();
    try { console.log(JSON.stringify(await catalogTools(client))); }
    finally { client.close(); }
  }
}
