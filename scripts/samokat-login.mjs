// An isolated Codex profile drives the retailer's own OAuth flow. No token is
// read by this tool or transferred to the bot. Supported operator OS: Windows.
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {createServer} from 'node:http';
import {samokatScope} from '../src/samokat-client.js';

const start='http://127.0.0.1:39147/samokat/start';
export const readTools=['showcase_get_product','showcase_get_products','showcase_search_products',
  'showcase_resolve_showcase','user_address_cities','user_search_addresses'];
export function loginTarget(href) {
  const url=new URL(href);
  const redirect=new URL(url.searchParams.get('redirect_uri'));
  if(url.origin!=='https://auth.samokat.ru' || url.username || url.password ||
     url.pathname!=='/oauth2/authorize' || url.searchParams.get('scope')!==samokatScope ||
     !['localhost','127.0.0.1'].includes(redirect.hostname) || redirect.protocol!=='http:' ||
     url.searchParams.get('code_challenge_method')!=='S256' || !url.searchParams.get('state')) throw Error('Unexpected Samokat login request');
  return url;
}
export async function connect() {
  const home=path.join(process.env.LOCALAPPDATA,'RecipeBot','samokat-test-codex');
  // Keep the catalog client separate from the operator's regular CLI.
  const cli=path.join(process.env.LOCALAPPDATA,'RecipeBot','samokat-cli-0.179.0','node_modules','@openai','codex','bin','codex.js');
  if(!fs.existsSync(cli))throw Error('Install the isolated catalog client per docs/FAMILY_MENU_TEST_20261218.md');
  const file=path.join(home,'config.toml');
  if(!fs.existsSync(file)) {
    fs.mkdirSync(home,{recursive:true});
    fs.writeFileSync(file,'[mcp_servers.samokat]\nurl = "https://ai.samokat.ru/mcp"\nenabled_tools = '+JSON.stringify(readTools)+'\n',{flag:'wx',mode:0o600});
  }
  const config=fs.readFileSync(file,'utf8');
  if(!config.includes('[mcp_servers.samokat]')||!config.includes('https://ai.samokat.ru/mcp')) throw Error('Set up the isolated Samokat test profile first');
  const child=spawn(process.execPath,[cli,'app-server'],{
    env:{...process.env,CODEX_HOME:home},windowsHide:true,stdio:['pipe','pipe','ignore']
  });
  let id=0;
  const waiting=new Map(), listeners=new Set();
  const send=obj=>child.stdin.write(JSON.stringify(obj)+'\n');
  const close=()=>{child.stdin.end();};
  function request(method,params) {
    return new Promise((resolve,reject)=>{
      const key=++id;
      waiting.set(key,{resolve,reject});
      send({id:key,method,params});
    });
  }
  child.on('exit',()=>{
    for(const {reject} of waiting.values())reject(Error('Codex stopped'));
    waiting.clear();
  });
  readline.createInterface({input:child.stdout}).on('line',line=>{
    let msg;
    try{msg=JSON.parse(line)}catch{return;}
    if(msg.method) {
      for(const listener of listeners)listener(msg);
      return;
    }
    const task=waiting.get(msg.id);
    if(!task)return;
    waiting.delete(msg.id);
    if(msg.error)task.reject(Error(msg.error.message?.includes('invalid_scope')?
      'Samokat declined the scope on renewal. Check the operator CLI version.':'Codex operation failed ('+msg.error.code+')'));
    else task.resolve(msg.result);
  });
  try {
    await request('initialize',{clientInfo:{name:'recipe_test_catalog',title:'Твои рецепты',version:'1.0'},capabilities:{experimentalApi:true}});
    send({method:'initialized',params:{}});
    return {request,close,listeners};
  } catch(e) { close();throw e; }
}

export async function runLogin(client) {
  const result=await client.request('mcpServer/oauth/login',{name:'samokat',scopes:[samokatScope],clientRegistration:'cimd',timeoutSecs:1800});
  const destination=loginTarget(result.authorizationUrl);
  const server=createServer((req,res)=>{
    if(req.method!=='GET'||req.headers.host!=='127.0.0.1:39147'||req.url!=='/samokat/start'){
      res.writeHead(404);res.end();return;
    }
    res.writeHead(302,{Location:destination.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    res.end();
  });
  await new Promise((resolve,reject)=>{
    const done=ok=>{clearTimeout(timer);server.close();if(ok)resolve();else reject(Error('Samokat sign-in not completed'));};
    const timer=setTimeout(()=>done(false),1800000);
    server.on('error',()=>done(false));
    client.listeners.add(m=>{
      if(m.method==='mcpServer/oauthLogin/completed' && m.params?.name==='samokat' && (!result.loginId || m.params.loginId===result.loginId))done(m.params.success);
    });
    server.listen(39147,'127.0.0.1',()=>console.log(start));
  });
  console.log('Samokat catalog authorized in isolated profile');
}
if(import.meta.main) {
  const client=await connect();
  try {
    if(process.argv[2]==='--status') {
      const status=await client.request('mcpServerStatus/list',{serverName:'samokat'});
      for(const row of status.data)console.log(row.name,row.authStatus,Object.keys(row.tools));
    } else await runLogin(client);
  } finally { client.close(); }
}
