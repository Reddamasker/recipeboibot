// Schema discovery only. No account data, delivery address or orders.
import {connect} from './samokat-login.mjs';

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
if(import.meta.main) {
  const client=await connect();
  try { console.log(JSON.stringify(await catalogTools(client))); }
  finally { client.close(); }
}
