// Read-only access for a dedicated test account. The provider needs a selected
// Moscow delivery address, set by the operator in the Samokat app.
import { credentials, exchange } from './samokat-login.mjs';
import { samokatMetadata, samokatScope } from '../src/samokat-client.js';

async function readOnlySession() {
  let token=credentials();
  if (token.scope!==samokatScope) throw Error('Read-only catalog grant required');
  if (token.expires_at<Date.now()+60000) {
    if (!token.refresh_token) throw Error('Please sign in again');
    const next=await exchange({grant_type:'refresh_token',refresh_token:token.refresh_token,scope:samokatScope});
    token={...next,refresh_token:next.refresh_token||token.refresh_token};
    credentials(token);
  }
  const headers={'content-type':'application/json',accept:'application/json, text/event-stream',authorization:'Bearer '+token.access_token};
  let id=0;
  async function rpc(method,params) {
    const n=++id;
    const r=await fetch('https://ai.samokat.ru/mcp',{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(15000),
      body:JSON.stringify({jsonrpc:'2.0',...(method.startsWith('notifications/')?{}:{id:n}),method,params})});
    if(!r.ok) throw Error('Catalog returned HTTP '+r.status);
    if(r.headers.has('mcp-session-id')) headers['mcp-session-id']=r.headers.get('mcp-session-id');
    if(r.status===202||r.status===204)return;
    const decoder=new TextDecoder();
    let msg='';
    for await(const chunk of r.body) {
      msg+=decoder.decode(chunk,{stream:true});
      if(msg.length>3000000) throw Error('Oversize catalog response');
      if(msg.includes('data:') && /\r?\n\r?\n/.test(msg))break;
    }
    msg+=decoder.decode();
    if(!msg.trim())return;
    const json=JSON.parse(msg.split('\n').find(l=>l.startsWith('data:'))?.slice(5)||msg);
    if(json.id!==n||json.error)throw Error('Catalog call failed');
    return json.result;
  }
  const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:samokatMetadata.client_name,version:'1.0'}});
  headers['mcp-protocol-version']=init.protocolVersion;
  await rpc('notifications/initialized',{});
  const list=await rpc('tools/list',{});
  // No changes to the address, basket, subscription or orders are ever authorized.
  return list.tools.filter(t=>/(?:product|showcase|search|catalog)/i.test(t.name) && !/(?:cart|checkout|order|update|delete|set_|add_|address|profile)/i.test(t.name));
}
if(import.meta.main) {
  const tools=await readOnlySession();
  console.log(tools.map(t=>[t.name,Object.keys(t.inputSchema.properties||{}),t.inputSchema.required]));
}
