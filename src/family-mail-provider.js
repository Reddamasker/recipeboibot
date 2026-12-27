// An email is not part of the ordinary ResultURL signature. Only use the
// provider's callback from our known reverse proxies, after billing verified it.
// A browser return and a second payment notification cannot choose a recipient.
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {config} from './config.js';
import {parseFamilyStatus} from './family-settlement.js';

const providerIPs=new Set(['185.59.216.65','185.59.217.65']);
export function verifiedMailOrigin(req,trustProxy=config.trustProxy){
  if(!trustProxy||!['POST','GET'].includes(req.method))return false;
  const last=String(req.headers['x-real-ip']||'').trim();
  if(providerIPs.has(last))return true;
  if(last!=='195.58.34.184')return false;
  const hops=String(req.headers['x-forwarded-for']||'').split(',').map(v=>v.trim());
  return hops.length===2&&hops[1]===last&&providerIPs.has(hops[0]);
}

export function payerAddress(value){
  if(typeof value!=='string'||value.length>254||/[\s,;<>()[\]"\\]/.test(value))return null;
  const [local,domain,other]=value.split('@');
  if(other!==undefined||!local||local.length>64||!domain||!domain.includes('.')||
      !/^[A-Za-z0-9_+%.'=-]+$/.test(local)||/^\.|\.$|\.\./.test(local)||
      !domain.split('.').every(s=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s)))return null;
  return local+'@'+domain.toLowerCase();
}

// Always recheck the same paid invoice before mailing or redeeming. Network
// failure is inconclusive, never authorize delivery from a local paid_at alone.
export async function currentSettlement(invoice,transport=fetch,cfg=config){
  if(!cfg.robokassaConfigured||cfg.robokassaTest||!Number.isSafeInteger(invoice))return 'unknown';
  const login=cfg.robokassaMerchantLogin;
  const signature=createHash(cfg.robokassaHash).update(login+':'+invoice+':'+cfg.robokassaPassword2).digest('hex');
  try{
    const reply=await transport('https://auth.robokassa.ru/Merchant/WebService/Service.asmx/OpStateExt',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      body:new URLSearchParams({MerchantLogin:login,InvoiceID:String(invoice),Signature:signature})
    });
    if(!reply.ok)return 'unknown';
    return parseFamilyStatus(await reply.text())||'unknown';
  }catch{return 'unknown';}
}

export function mailSettings(env=process.env){
  const {FAMILY_RESEND_KEY:key,FAMILY_RESEND_WEBHOOK:hook,FAMILY_MAIL_SECRET:secret}=env;
  if(!/^re_[a-zA-Z0-9_-]{16,160}$/.test(key||'')||
    (hook&&!/^whsec_[A-Za-z0-9+/=_-]{20,180}$/.test(hook))||
    !/^[a-f0-9]{64}$/.test(secret||''))return null;
  return {key,hook:hook||null,secret:Buffer.from(secret,'hex')};
}

export const sender='Твои рецепты <support@dishfinder.ru>';
export function message(to,code,platform){
  const url='https://dishfinder.ru/family-menu/access#'+code;
  const messenger=platform==='max'?'MAX':'Telegram';
  return {from:sender,to:[to],reply_to:'support@dishfinder.ru',subject:'Ваше семейное меню оплачено',
    text:'Откройте семейное меню в '+messenger+' по ссылке ниже. Повторно платить не нужно.\n\n'+url+
      '\n\nСсылка для восстановления одноразовая и действует до 24 часов. Откройте её в своём аккаунте и никому не пересылайте.'+
      '\n\nЕсли меню уже открылось, ничего делать не нужно. Если нужна помощь, ответьте на это письмо. Не отправляйте реквизиты карты и коды из сообщений.'};
}

export async function sendWithResend(settings,jobId,body,transport=fetch){
  try{
    const res=await transport('https://api.resend.com/emails',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Authorization':'Bearer '+settings.key,'Content-Type':'application/json',
        'Idempotency-Key':'family-access/'+jobId,'User-Agent':'Dishfinder/1.0'},
      body:JSON.stringify({...body,tags:[{name:'family_access',value:jobId}]})
    });
    if(!res.ok)return {retry:res.status>=500||[408,409,425,429].includes(res.status)};
    const {id}=await res.json();
    return typeof id==='string'&&/^[a-z0-9-]{16,80}$/i.test(id)?{id}:{retry:true};
  }catch{return {retry:true};}
}

// Verify the unmodified Svix request before parsing. No email, payload or
// authentication material is included in exceptions, telemetry or server logs.
export function deliveryEvent(raw,headers,hook,now=Date.now()){
  const id=headers['svix-id'],time=headers['svix-timestamp'],sigs=headers['svix-signature'];
  if(typeof raw!=='string'||raw.length>65536||!/^msg_[A-Za-z0-9_-]{4,150}$/.test(id||'')||
     !/^\d{10}$/.test(time||'')||Math.abs(now/1000-Number(time))>300||typeof sigs!=='string')return null;
  const expected=createHmac('sha256',Buffer.from(hook.slice(6),'base64')).update(id+'.'+time+'.'+raw).digest();
  if(!sigs.split(' ').some(item=>{
    if(!/^v1,[A-Za-z0-9+/]{43}=$/.test(item))return false;
    const value=Buffer.from(item.slice(3),'base64');
    return value.length===expected.length&&timingSafeEqual(value,expected);
  }))return null;
  try{
    const {type,data}=JSON.parse(raw);
    if(!/^email\.(delivered|failed|bounced|suppressed|delivery_delayed|complained)$/.test(type)||
       typeof data?.email_id!=='string'||!/^[a-z0-9-]{16,80}$/i.test(data.email_id))return {ignore:true};
    const tag=Array.isArray(data.tags)?data.tags.find(t=>t?.name==='family_access')?.value:data.tags?.family_access;
    return {type:type.slice(6),id:data.email_id,job:typeof tag==='string'&&/^[a-f0-9-]{36}$/.test(tag)?tag:null};
  }catch{return null;}
}
