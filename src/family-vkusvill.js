import {setTimeout as wait} from 'node:timers/promises';
import {matches, moscowDate} from './family-price-parser.js';

// Public, non-personalized product details. No customer data or address.
const skus = {
  o:64315, m:17525, a:15846, e:73760, b:113571, t:65012, s:185, r:59756, z:619, c:488, w:18735, p:1713,
  u:605, l:36616, f:127588, q:20268, g:17699, v:37147, h:103071, k:602, y:14526,
  cheese:49722, cucumber:28740, mushroom:73794, beet:16073, beans:108684, peas:29706, beef:112931,
  pork:39792, broccoli:16122, cauliflower:16127, pepper:25052, pumpkin:17081, spinach:19658, flour:43204,
  cod:27926, trout:70541, pinkSalmon:56760, salmon:71141, hake:113941, tuna:18795, herring:65417
};

export function vkusvillOffer(k, item, age) {
  if (!item || item.id!==skus[k] || item.price?.currency!=='RUB' || !Number.isFinite(item.price.current) ||
      item.price.current<=0 || !/^https:\/\/vkusvill\.ru\/goods\/[\w-]+\/$/.test(item.url)) return;
  const label = String(item.name || '').replaceAll('&nbsp;',' ').trim();
  if (!matches(k,label)) return;
  let size;
  if (item.unit==='кг' && ('atzwpukc'.includes(k) || k==='beef')) size=0;
  else if (item.unit==='шт' && item.weight?.unit==='кг') {
    // SKU 37147 lists one litre on the retailer page and 1 in the generic weight field.
    if (k==='v' && item.weight.value===1) size=1000;
    else if (k==='m' && /900\s*мл/.test(label)) size=900;
    else if (k==='e' && /10\s*шт/.test(label)) size=10;
    else if (!'vme'.includes(k)) size=Math.round(item.weight.value*1000);
  }
  if (size===undefined || size<0 || (size===0 && item.unit!=='кг')) return;
  return {shop:9,k,size,label,age,u:item.url,cost:Math.round(item.price.current*100),general:true};
}

export async function publicCatalogClient(request=fetch) {
  const headers={'content-type':'application/json',accept:'application/json, text/event-stream'};
  let id=0;
  async function rpc(method,params) {
    const response=await request('https://mcp.vkusvill.ru/mcp',{
      method:'POST', headers, redirect:'error', signal:AbortSignal.timeout(12000),
      body:JSON.stringify({jsonrpc:'2.0',...(method.startsWith('notifications/') ? {} : {id:++id}),method,params})
    });
    if (!response.ok) throw new Error('Public catalog unavailable');
    if (response.headers.get('mcp-session-id')) headers['mcp-session-id']=response.headers.get('mcp-session-id');
    if (response.status===202 || response.status===204) return;
    let text='';
    for await (const chunk of response.body) {
      text+=Buffer.from(chunk).toString('latin1');
      if(text.length>1000000) throw new Error('Large response');
    }
    text=Buffer.from(text,'latin1').toString('utf8');
    if (!text.trim()) return;
    const message=JSON.parse(text.split('\n').find(l=>l.startsWith('data:'))?.slice(5) || text);
    if(message.error || message.id!==id) throw new Error('No matching result');
    return message.result;
  }
  const handshake=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'dishfinder-moscow-prices',version:'1.0'}});
  headers['mcp-protocol-version']=handshake.protocolVersion;
  await rpc('notifications/initialized',{});
  return rpc;
}

export async function vkusvillOffers(request=fetch, pause=750) {
  const rpc=await publicCatalogClient(request);
  const rows=[];
  let failures=0;
  for (const [k,sku] of Object.entries(skus)) {
    if (pause) await wait(pause);
    try {
      const result=await rpc('tools/call',{name:'vkusvill_product_details',arguments:{id:sku}});
      const detail=JSON.parse(result.content[0].text);
      const row=detail.ok && vkusvillOffer(k,detail.data,moscowDate());
      if (row) rows.push(row);
      failures=0;
    } catch { if (++failures>=2) break; }
  }
  return rows;
}
