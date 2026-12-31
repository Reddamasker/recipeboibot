// Anonymous public routes. User-specific reads stay behind Mini App authentication.
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {familyPriceRub} from './family-order-pricing.js';
import {assignFamilyPrice} from './family-price-experiment.js';
import {config} from './config.js';
import {readFamilyPrices} from './family-prices.js';
import {redeemFamilyMail,recoverFamilyOrder,recordFamilyRedirect,createFamilyCheckout,familyCheckoutMode,familyCheckoutStatus,familyMaxAvailable,familyWebOrigin,verifyFamilyWidgetOrder} from './family-checkout.js';
import {existsSync} from 'node:fs';
import pathModule from 'node:path';
import {recordFamilyWebEvent,setFamilyAdvertisingConsent} from './family-web-analytics.js';
import {withdrawOrderClicks,recordFunnelGrant} from './family-web/order-clicks.mjs';
import {familyCounter} from './family-web/direct.mjs';
import {recordFamilyDetails} from './family-details.js';
import {familyWidgetScript,recordFamilyWidget} from './family-widget.js';
import {db} from './db.js';
import {rateLimit} from './rate-limit.js';
import {supportAction} from './support-events.js';
import {mailReady} from './family-mail.js';
import {mailPage} from './family-mail-page.js';
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';
import '../public/family-savings.js';

const integer=(v,a,b)=>Number.isInteger(v)&&v>=a&&v<=b;
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const keys=new Set(Object.keys(globalThis.FamilyMenuData.items));
// Expose MAX only after the receiving app has passed the signed readiness probe.
const maxReady=()=>familyMaxAvailable() && existsSync(pathModule.join(pathModule.dirname(config.databasePath),'family-max.ready'));
const bad=(message='Проверьте параметры меню')=>{throw Object.assign(Error(message),{status:400});};
export function validateMenuSettings(body) {
  if(!object(body)||!object(body.state)||!integer(body.adults,1,6)||!integer(body.kids,0,6-body.adults))bad();
  const {counts,shops,store,limit,home,excluded,noOven,style,plan,devices}=body.state;
  if(devices!==undefined&&(!globalThis.FamilyMenuEngine.validDevices(devices)||noOven!==!devices.includes('oven')))bad();
  if(!Array.isArray(counts)||counts.length!==7||counts.some(row=>!Array.isArray(row)||row.length!==3||row.some(n=>!integer(n,0,6)))||
     !counts.some(row=>row.some(Boolean))||!Array.isArray(shops)||!integer(shops.length,1,13)||
     shops.some(n=>!integer(n,0,12))||new Set(shops).size!==shops.length||!shops.includes(store)||
     !integer(limit,1,999999)||!object(home)||Object.entries(home).some(([k,n])=>!keys.has(k)||!integer(n,0,99999))||
     !Array.isArray(excluded)||excluded.length>keys.size||excluded.some(k=>!keys.has(k))||new Set(excluded).size!==excluded.length||
     typeof noOven!=='boolean'||!['any','quick','simple','variety'].includes(style))bad();
  return {counts,shops,store,limit,home,excluded,noOven,style,plan,devices};
}
export function validatedFamilyMenu(body,prices,now=Date.now()) {
  const {counts,shops,store,limit,home,excluded,noOven,style,plan,devices}=validateMenuSettings(body);
  if(!prices || prices.region!=='Москва')bad('Цены недоступны');
  // Match /catalog's Moscow rotation even if the last crawl was last week.
  // Never replace individual observation dates with this clock.
  const current={...prices,asOf:new Date(now).toISOString()};
  const E=globalThis.FamilyMenuEngine.withPrices(current,now);
  if(body.comparison!==undefined){
    if(body.comparison!==1||shops[0]!==store||!Array.isArray(body.quote))bad();
    const planner=globalThis.FamilySavings(current,now);
    let report;
    try{ report=planner.calculate({...E.fresh(),counts,shops,store,limit,home,excluded,noOven,style,...(devices?{devices}:{})}); }
    catch{bad('Для этих условий не получается собрать меню');}
    const quote=planner.quote(report);
    if(!quote||quote[0][1]!==body.basketCost||JSON.stringify(quote)!==JSON.stringify(body.quote)||
      JSON.stringify(report.weeks[0].plan.plan)!==JSON.stringify(plan))
      bad('Цены или меню изменились. Обновите расчёт перед оплатой.');
    return {state:{...report.weeks[0].plan,shops},adults:body.adults,kids:body.kids,bundle:planner.pack(report)};
  }
  let state;
  try {state=E.generate({...E.fresh(),counts,shops,store,limit,home,excluded,noOven,style,...(devices?{devices}:{})});}
  catch {bad('Для этих условий не получается собрать меню');}
  const basket=E.basket(state);
  if(basket.missing||state.store!==store||JSON.stringify(state.plan)!==JSON.stringify(plan)||basket.cost!==body.basketCost)
    bad('Цены или меню изменились. Обновите расчёт перед оплатой.');
  return {state,adults:body.adults,kids:body.kids};
}

const endpoint='/api/family-menu/';
const validMethods=new Set(['catalog','events','price-assignment','checkout','status','support','recovery','mail-access','redirect','attribution','steps','widget','widget-event','widget.js']);
let cached,frame;
function page(html) {
  const script=html.match(/<script>([\s\S]+?)<\/script>/)?.[1];
  const hash=script?"'sha256-"+createHash('sha256').update(script.replaceAll('\r\n','\n')).digest('base64')+"'":"'none'";
  const bytes=Buffer.from(html);
  return {hash,bytes,gzip:gzipSync(bytes,{level:3})};
}
function sendPage(req,res,document,kind='page',widget=false) {
  const zipped=/\bgzip\b/.test(req.headers['accept-encoding']||'');
  const bytes=zipped?document.gzip:document.bytes;
  const csp=kind==='public'
    ? `default-src 'none'; script-src ${document.hash} https://mc.yandex.ru https://yastatic.net; style-src 'unsafe-inline'; img-src data: 'self' https://mc.yandex.ru https://mc.yandex.com https://mc.webvisor.org https://mc.webvisor.com; font-src data: 'self'; connect-src 'self' https://mc.yandex.ru https://mc.yandex.com https://mc.webvisor.org https://mc.webvisor.com wss://mc.yandex.ru wss://mc.webvisor.org wss://mc.webvisor.com; base-uri 'none'; form-action 'self'; frame-ancestors https://metrika.yandex.ru https://metrica.yandex.com https://webvisor.com https://*.webvisor.com; frame-src 'self' blob: https://mc.yandex.ru https://www.dishfinder.ru; child-src 'self' blob: https://mc.yandex.ru https://www.dishfinder.ru`
    : kind==='measure'
    ? `default-src 'none'; script-src ${document.hash} https://mc.yandex.ru; connect-src https://mc.yandex.ru https://mc.yandex.com; img-src https://mc.yandex.ru https://mc.yandex.com; frame-ancestors https://dishfinder.ru; sandbox allow-scripts allow-same-origin; base-uri 'none'; form-action 'none'`
    : kind==='frame'
    ? `default-src 'none'; script-src ${document.hash} https://mc.yandex.ru; connect-src https://mc.yandex.ru https://mc.yandex.com; img-src https://mc.yandex.ru https://mc.yandex.com; frame-ancestors 'self'; sandbox allow-scripts; base-uri 'none'; form-action 'none'`
    : `default-src 'none'; script-src ${document.hash}; style-src 'unsafe-inline'; img-src data: 'self'; font-src data: 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`+(kind==='ads'?"; frame-src 'self'":'');
  let policy=csp;
  if(widget){
    policy=csp.replace('; style-src',' '+familyWebOrigin()+'/api/family-menu/widget.js; style-src')
      .replace("form-action 'self'","form-action 'self' https://auth.robokassa.ru");
    policy=policy.includes('; frame-src ')?policy.replace(/; frame-src [^;]+/,'$& https://auth.robokassa.ru')
      :policy+'; frame-src https://auth.robokassa.ru';
  }
  res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-length':bytes.length,
    'vary':'Accept-Encoding',...(zipped?{'content-encoding':'gzip'}:{}),'x-robots-tag':'noindex, nofollow',
    'x-content-type-options':'nosniff','referrer-policy':'no-referrer',
    'content-security-policy':policy});
  res.end(req.method==='HEAD'?undefined:bytes);
}
export const familyTerms=live=>`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Условия семейного доступа</title><style>body{background:#fcfafc;color:#302537;max-width:640px;margin:6vh auto;padding:22px;font:18px/1.6 system-ui}a,h1{color:#a63e5d}h1{line-height:1.15}</style>
<h1>${live?'Семейное меню':'Тест семейного меню'}</h1>
<p>${live?'Разовый платёж 200 ₽':'Разовый тестовый платёж 200 ₽'} открывает семейное меню, рецепты, замены блюд и список покупок на 30 дней с подтверждения оплаты для одной семьи в одном аккаунте выбранного мессенджера. ${live?'Автопродления нет.':'Автопродления и реального списания нет.'} Продукты и доставка оплачиваются отдельно в магазине. В стоимость входят импорт рецептов из соцсетей по доступным ссылкам, подбор блюд по продуктам и личная книга рецептов с поиском. Дополнительная подписка для них не нужна.</p>
<p>Прогноз зависит от наличия и цен по адресу. Перед покупкой проверьте чек, состав товаров и рецепты. Исключения в анкете не гарантируют отсутствие аллергенов.</p>
<p>Для переноса меню сохраняются параметры подбора. При заказе в мини-приложении доступ откроется в том же аккаунте. При заказе на сайте после подтверждения оплаты откроется выбранный мессенджер. Запустите бота в нужном аккаунте. Не пересылайте ссылку. Доступ закрепится за первым открывшим её аккаунтом в выбранном мессенджере. Ссылка действует 15 минут. Получить новую можно в той же вкладке.</p>
${live?'<p>Если на экране оплаты указана отправка на почту, проверьте адрес в кассе. Если через 3 минуты после подтверждения оплаты доступ ещё не активирован, отправим через Resend письмо со ссылкой для восстановления. Она действует 24 часа или до активации. Если письма нет, проверьте папку «Спам» и напишите в поддержку.</p>':''}
${live?'<p>Услугу оказывает ИП Спасский Никита Алексеевич на условиях <a href="/offer.html">публичной оферты</a>. Если не удалось получить меню или вы хотите отказаться от услуги, напишите на <a href="mailto:support@dishfinder.ru">support@dishfinder.ru</a>. Укажите дату и номер платежа из чека. Не отправляйте реквизиты карты или ссылку на меню.</p>':''}
<p><a href="/privacy.html">Конфиденциальность</a> · <a href="/family-menu/">Вернуться на сайт</a></p></html>`;

// Called only after Mini App authentication or a signed MAX request.
// Neither the owner, the platform nor the amount comes from the questionnaire.
export async function createMenuPurchase(owner,data,platform='telegram') {
  const mode=familyCheckoutMode();
  if(!['live','test'].includes(mode) || (mode==='live' && !existsSync(pathModule.join(pathModule.dirname(config.databasePath),'family-sales.ready'))) ||
     (platform==='max' && (mode!=='live'||!maxReady())))throw Object.assign(Error('Оплата временно недоступна'),{status:503});
  if(data?.checkoutMode!==mode || data.offerRub!==familyPriceRub || data.consent!==true || data.comparison!==1)
    bad('Проверь условия доступа и обнови расчёт.');
  const payload=validatedFamilyMenu(data,await readFamilyPrices(config.databasePath));
  const order=createFamilyCheckout({payload,platform,botOwner:owner,consent:true,checkoutKey:data.checkoutKey,offerRub:familyPriceRub});
  if(order.status==='claimed')return {active:true};
  const {familyWidgetFields}=await import('./billing.js');
  return {fields:familyWidgetFields(order.id)};
}

// Keep the provider's pinned SDK and the bank form in their own document.
// It receives only signed payment fields. A callback just triggers a server read.
export async function menuPaymentFrame(response) {
  const sdk=(await familyWidgetScript()).toString('utf8');
  const boot=`const send=state=>parent.postMessage({familyPayment:state},location.origin);
    function start(event){
      if(event.source!==parent||event.origin!==location.origin||!event.data?.familyFields)return;
      event.stopImmediatePropagation();removeEventListener('message',start,true);
      try {
        Robokassa.StartPayment(event.data.familyFields,{onComplete:e=>send(e.status)});
        if(!document.getElementById('robokassa_iframe'))throw Error();
        send('opened');
      }catch{send('error');}
    }
    addEventListener('message',start,true);send('ready');`;
  const hashes=[sdk,boot].map(s=>"'sha256-"+createHash('sha256').update(s.replaceAll('\r\n','\n')).digest('base64')+"'").join(' ');
  response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer',
    'content-security-policy':`default-src 'none'; script-src ${hashes}; style-src 'unsafe-inline'; frame-src https://auth.robokassa.ru; form-action https://auth.robokassa.ru; base-uri 'none'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://max.ru https://*.max.ru`});
  response.end(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Оплата</title><body><script>${sdk}</script><script>${boot}</script></body></html>`);
}

export async function familySiteRoute(req,res,url,{json,bodyJson,limit}) {
  const path=url.pathname;
  const measure=path==='/family-menu/measure-v1';
  const isolated=measure||path==='/family-menu/metrics-frame';
  const site=isolated||['/family-menu','/family-menu/','/family-menu/terms','/family-menu/access'].includes(path);
  const api=path.startsWith(endpoint)&&path.slice(endpoint.length);
  if(!site&&!validMethods.has(api))return false;
  const reply=(status,data)=>{json(res,status,data);return true;};
  const mode=familyCheckoutMode();
  if(!mode)return reply(404,{error:'Не найдено'});
  const origin=new URL(familyWebOrigin());
  if(!measure && mode==='live' && req.headers.host!==origin.host)return reply(404,{error:'Не найдено'});
  if(api&&api.startsWith('widget')&&!['live','test'].includes(mode))return reply(404,{error:'Не найдено'});
  if(api==='widget.js'&&req.method==='GET'){
    try {
      const script=await familyWidgetScript();
      res.writeHead(200,{'content-type':'application/javascript; charset=utf-8','x-content-type-options':'nosniff',
        'cache-control':'private, max-age=3600','cross-origin-resource-policy':'same-origin'});
      res.end(script);
      return true;
    }catch{return reply(503,{error:'Виджет недоступен'});}
  }
  if(measure && (mode!=='live'||req.headers.host!=='www.dishfinder.ru'))return reply(404,{error:'Не найдено'});
  const ads=mode==='live'&&config.yandexMetrikaCounterId===familyCounter;
  if(site){
    if(!['GET','HEAD'].includes(req.method))return reply(405,{error:'Метод не поддерживается'});
    if(path==='/family-menu/access'){
      if(mode!=='live'||url.search)return reply(404,{error:'Не найдено'});
      sendPage(req,res,page(mailPage));
    }else if(isolated) {
      if(!ads||url.search)return reply(404,{error:'Не найдено'});
      frame??=page((await import('./family-web/build.mjs')).counterFrame());
      sendPage(req,res,frame,measure?'measure':'frame');
    }else if(path.endsWith('/terms')){
      const terms=familyTerms(mode==='live');
      sendPage(req,res,page(mode!=='preview'?terms.replace('</h1>','</h1><p>Для проверки работы кассы мы до 30 дней храним этапы оплаты по заказу, время в видимом окне, ошибки и выбранную причину закрытия. Ответ добровольный. Реквизиты карты и содержимое полей кассы в этот журнал не попадают.</p>'):terms));
    }
    else {
      const berry=mode==='preview'?process.env.FAMILY_BERRY_PREVIEW==='1':undefined;
      if(cached?.mode!==mode||cached.berry!==berry||!config.production)cached={mode,berry,document:page((await import('./family-web/build.mjs')).build({online:true,mode,ads,berry}))};
      const returning=url.searchParams.has('return')||url.searchParams.has('failed');
      sendPage(req,res,cached.document,ads?(returning?'ads':'public'):'page',mode==='live'||mode==='test');
    }
    return true;
  }
  if(api==='catalog'&&req.method==='GET'){
    const prices=await readFamilyPrices(config.databasePath);
    // This date is the observation clock for freshness, each quote keeps its own date.
    return prices?reply(200,{...prices,maxAvailable:maxReady(),mailFallback:mode==='live'&&mailReady(db),asOf:new Date().toISOString()}):reply(503,{error:'Цены временно недоступны'});
  }
  if(req.method!=='POST')return reply(405,{error:'Метод не поддерживается'});
  if(req.headers.origin!==origin.origin||!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))
    return reply(403,{error:'Откройте страницу семейного меню'});
  if(api==='checkout'||api==='recovery'||api==='mail-access')limit();
  const data=await bodyJson(req,api==='checkout'?9400:api==='support'?12800:api==='steps'?4096:1024);
  if(!object(data))return reply(400,{error:'Некорректный запрос'});
  if(api==='mail-access'){
    if(mode!=='live'||Object.keys(data).some(k=>!['checkoutKey','code'].includes(k)))return reply(404,{error:'Недоступно'});
    return reply(200,await redeemFamilyMail(data.code,data.checkoutKey));
  }
  if(api==='recovery'){
    if(mode!=='live'||Object.keys(data).some(k=>!['checkoutKey','code'].includes(k)))return reply(404,{error:'Недоступно'});
    return reply(200,recoverFamilyOrder(data.code,data.checkoutKey));
  }
  if(api==='redirect'){
    if(!['live','test'].includes(mode))return reply(404,{error:'Недоступно'});
    recordFamilyRedirect(data.id,data.checkoutKey);
    return reply(200,{ok:true});
  }
  if(api==='support'){
    // The order ID in a return link is public. Recheck the separate browser
    // secret for every read and write, without rotating the activation link.
    const {id,checkoutKey,action,requestKey,category,message}=data;
    verifyFamilyWidgetOrder(id,checkoutKey);
    rateLimit('family-support:'+id,30);
    const writing=action==='submit';
    const allowed=['id','checkoutKey','action','requestKey',...(writing?['category','message']:[])];
    if(Object.keys(data).some(key=>!allowed.includes(key))||
        !['open','status','submit'].includes(action)||typeof requestKey!=='string'||!/^[a-f0-9-]{36}$/.test(requestKey)||
        (writing&&(!['paid_no_access','menu_unavailable','other'].includes(category)||
          (category==='other'?(typeof message!=='string'||!message.trim()||message.length>3000):message!==undefined))))
      return reply(400,{error:'Некорректный запрос'});
    const {getSiteSupportCase,submitFeedback}=await import('./feedback.js');
    const started=Date.now();
    const mark=name=>supportAction(db,{orderId:id,requestKey},name,started);
    mark(action);
    try {
      if(writing){
        const {sendFeedbackNotification}=await import('./telegram.js');
        const result=await submitFeedback(null,{},{
          source:'site',deferDelivery:true,orderRef:id,requestKey,category,message
        },sendFeedbackNotification);
        mark(result.repeated?'repeat':'saved');
      }
      const current=getSiteSupportCase(id);
      return reply(200,{support:current?{number:current.number,status:current.status,
        ...(current.reply?{reply:current.reply}:{})}:null});
    }catch(error){
      mark('error');
      return reply(error.status===429?429:503,{error:'Не удалось получить обращение'});
    }
  }
  if(api==='price-assignment'){
    if(mode!=='live')return reply(404,{error:'Не найдено'});
    const assignment=assignFamilyPrice(db,data);
    return assignment?reply(200,assignment):reply(400,{error:'Некорректный запрос'});
  }
  if(api==='widget'||api==='widget-event'){
    verifyFamilyWidgetOrder(data.id,data.checkoutKey);
    if(api==='widget'){
      if(Object.keys(data).length!==2)return reply(400,{error:'Некорректный запрос'});
      return reply(200,(await import('./billing.js')).familyWidgetFields(data.id));
    }
    const ok=recordFamilyWidget(db,data,mode);
    return reply(ok?200:400,{ok});
  }
  if(api==='steps'){
    if(mode!=='live')return reply(404,{error:'Не найдено'});
    const ok=recordFamilyDetails(db,data);
    return reply(ok?200:400,{ok});
  }
  if(api==='attribution') {
    if(mode!=='live' || (!ads && data.allow!==false && data.orderOptOut===undefined))return reply(404,{error:'Не найдено'});
    if(data.funnel!==undefined){
      const ok=Object.keys(data).length===1 && recordFunnelGrant(db,data.funnel);
      return reply(ok?200:400,{ok});
    }
    const ok=data.orderOptOut!==undefined
      ? Object.keys(data).length===1 && withdrawOrderClicks(db,data.orderOptOut)
      : setFamilyAdvertisingConsent(data);
    return reply(ok?200:400,{ok});
  }
  if(api==='events'){
    const ok=recordFamilyWebEvent(data);
    return reply(ok?200:400,{ok});
  }
  if(api==='status')return reply(200,familyCheckoutStatus(data.id,data.checkoutKey));
  // Do not open the till during a rollout. Removing the marker stops new sales,
  // leaving paid returns, receipts and already-issued links operational.
  if(mode==='live' && !existsSync(pathModule.join(pathModule.dirname(config.databasePath),'family-sales.ready')))
    return reply(503,{error:'Продажи временно приостановлены. Ваши настройки сохранены в этой вкладке.'});
  if((mode==='live')!==(data.checkoutMode==='live'))bad('Обновите страницу для проверки условий доступа');
  if(data.offerRub!==familyPriceRub)bad('Цена изменилась. Обновите страницу для проверки условий доступа.');
  if(data.consent!==true)bad('Подтвердите условия доступа');
  if(data.mailFallback===true&&(mode!=='live'||!mailReady(db)))
    return reply(503,{error:'Почта временно недоступна. Обновите страницу для проверки условий доступа.'});
  const payload=validatedFamilyMenu(data,await readFamilyPrices(config.databasePath));
  if(data.platform==='max'&&!maxReady())return reply(503,{error:'Выдача в MAX временно недоступна'});
  return reply(200,createFamilyCheckout({payload,consent:true,offerRub:data.offerRub,checkoutKey:data.checkoutKey,platform:data.platform,basketCost:data.basketCost,
    mailFallback:mode==='live'&&data.mailFallback===true,
    paywallConsent:(mode==='live'||mode==='test')&&data.comparison===1&&data.consentVersion==='paywall-v1',
    priceReceipt:mode==='live'&&data.comparison===1?data.priceReceipt:undefined,
    measurement:ads?data.measurement:undefined,adVisit:ads?data.adVisit:undefined,orderClick:ads?data.orderClick:undefined,edition:mode==='live'?data.edition:undefined}));
}
