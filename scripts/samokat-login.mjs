// Run on the operator's Windows machine. The access token never goes into chat,
// process arguments, the workspace, a web response, analytics or a bot database.
import {createServer} from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {samokatMetadata as client, samokatScope as scope} from '../src/samokat-client.js';

const issuer='https://auth.samokat.ru';
const resource='https://ai.samokat.ru/mcp';
const redirect=new URL(client.redirect_uris[0]);
const keyfile=()=>path.join(process.env.LOCALAPPDATA,'RecipeBot','price-feeds','samokat-test.dpapi');
const random=()=>randomBytes(32).toString('base64url');

export function credentials(value) {
  if(process.platform!=='win32') throw Error('Run the operator helper on Windows');
  const file=keyfile(), write=value!==undefined;
  const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const command='Add-Type -AssemblyName System.Security; $data=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $result=[System.Security.Cryptography.ProtectedData]::'+(write?'Protect':'Unprotect')+'($data,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($result))';
  const input=write?Buffer.from(JSON.stringify(value)):fs.readFileSync(file);
  const result=spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,input:input.toString('base64'),encoding:'utf8'});
  if(result.status!==0 || !result.stdout?.trim()) throw Error('Windows profile protection unavailable');
  const bytes=Buffer.from(result.stdout,'base64');
  if(!write) return JSON.parse(bytes.toString('utf8'));
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const tmp=file+'.'+random();
  fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});
  fs.renameSync(tmp,file);
}

export async function exchange(fields) {
  const res=await fetch(issuer+'/oauth2/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
    body:new URLSearchParams({client_id:client.client_id,resource,...fields})});
  if(!res.ok) throw Error('Token exchange failed');
  const token=await res.json();
  if(!token.access_token || token.token_type?.toLowerCase()!=='bearer' ||
     (token.scope && token.scope!==scope)) throw Error('Unexpected token or scope');
  return {access_token:token.access_token,refresh_token:token.refresh_token,
    expires_at:Date.now()+1000*Number(token.expires_in||900),scope};
}
export function authorize(state,verifier) {
  const url=new URL(issuer+'/oauth2/authorize');
  url.search=new URLSearchParams({response_type:'code',client_id:client.client_id,redirect_uri:redirect.href,scope,
    state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',resource});
  return url;
}

export function listener(onCode, maxAge=30*60*1000) {
  let state='',verifier='',pending=false;
  const server=createServer(async(req,res)=>{
    const send=(code,message)=>{
      res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"});
      res.end(message);
    };
    if(req.headers.host!==redirect.host || req.method!=='GET') return send(404,'');
    const url=new URL(req.url,redirect.origin);
    if(url.pathname==='/samokat/start' && !pending) {
      state=random(); verifier=random();
      res.writeHead(302,{Location:authorize(state,verifier).href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
      res.end();
      return;
    }
    const input=Buffer.from(url.searchParams.get('state')||'');
    if(url.pathname!==redirect.pathname || pending || !state || input.length!==state.length ||
      !timingSafeEqual(input,Buffer.from(state)) || (url.searchParams.has('iss') && url.searchParams.get('iss')!==issuer)) return send(400,'Не удалось подтвердить сеанс входа.');
    const code=url.searchParams.get('code');
    state='';
    if(!code || url.searchParams.has('error')) {
      console.log('Samokat authorization declined or incomplete');
      return send(400,'Самокат не предоставил доступ к каталогу. Можно повторить вход по исходной ссылке.');
    }
    pending=true;
    try {
      await onCode(code,verifier);
      send(200,'Тестовый аккаунт Самоката подключён. Можно закрыть вкладку.');
      console.log('Samokat test catalog authorization stored in Windows profile');
      server.close();
    } catch {
      pending=false;
      console.log('Samokat authorization exchange failed');
      send(400,'Доступ к каталогу не подтверждён. Повторите вход по исходной ссылке.');
    }
  });
  const timer=setTimeout(()=>server.close(),maxAge);
  timer.unref();
  server.once('close',()=>clearTimeout(timer));
  server.listen(Number(redirect.port),redirect.hostname,()=>console.log(redirect.origin+'/samokat/start'));
  return server;
}
if(import.meta.main) {
  if(fs.existsSync(keyfile())) throw Error('Test account is already connected on this PC');
  const metadata=await fetch(client.client_id,{redirect:'error',signal:AbortSignal.timeout(12000)}).then(r=>r.json());
  if(metadata.client_id!==client.client_id || metadata.redirect_uris?.[0]!==redirect.href || metadata.scope!==scope) throw Error('Test client metadata not yet published');
  listener(async(code,code_verifier)=>{
    const token=await exchange({grant_type:'authorization_code',code,code_verifier,redirect_uri:redirect.href});
    credentials(token);
  });
}
