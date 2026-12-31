// Shared renderer for the standalone preview and both checkout environments.
import fs from 'node:fs';
import path from 'node:path';
import '../../public/family-menu-data.js';
import '../../public/family-menu-engine.js';
import '../../public/family-menu-options.js';
import {withExtraPrices} from '../family-prices.js';
import {familyAdsConstants,familyEditionScript,familySearchId,familyEditions} from './direct.mjs';

const read=file=>fs.readFileSync(path.resolve(import.meta.dirname,file));
const text=file=>read(file).toString('utf8');
const asset=file=>{
  const type={'.jpg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2'}[path.extname(file)];
  if(!type)throw Error('Unsupported asset: '+file);
  return 'data:'+type+';base64,'+read(file).toString('base64');
};
const json=value=>JSON.stringify(value).replaceAll('<','\\u003c');

export function counterFrame(){
  const script=familyAdsConstants()+'const frameCampaignId='+json(familySearchId)+',frameAds='+json(familyEditions)+';\n'+text('counter.js');
  if(/<\/script/i.test(script))throw Error('Unsafe counter script');
  return '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Статистика сайта</title><body><script>'+script+'</script></body></html>';
}
export function build({online=false,mode=online?'test':'offline',ads=false,berry=online&&(mode==='live'||mode==='test')}={}) {
  if(berry&&!online)throw Error('Berry requires the family checkout API');
  if(online?!['test','preview','live'].includes(mode):mode!=='offline')throw Error('Unknown family checkout environment');
  const live=mode==='live';
  const paywall=live||mode==='test'||(berry&&mode==='preview');
  ads=ads && live;
  const snapshot=withExtraPrices(JSON.parse(text('moscow-20261218.json')),Date.parse('2026-12-18T12:00:00Z'));
  const engine=FamilyMenuEngine.withPrices(snapshot,Date.parse(snapshot.asOf));
  const state=engine.fresh(), example=engine.basket(state,6);
  if(snapshot.region!=='Москва'||engine.stores.length!==13||example.cost!==474400 ||
     example.a!==370100 || example.b!==104300)throw Error('Review the example and screenshots before changing the snapshot.');
  const images=Object.fromEntries(FamilyMenuData.photos.map((url,i)=>[i,online?url:asset('../../public'+url)]));
  const ingredients=Object.fromEntries(Object.entries(FamilyOptions.assets).map(([k,url])=>[k,online?url:asset('../../public'+url)]));
  const files={
    regular:'../../public/assets/landing-20261109/inter.woff2',bold:'assets/semibold.woff2',
    display:'assets/display.woff2',logo:'../../public/assets/landing-20261109/lobster.woff2',marck:'../../public/review/recime-20261109/marck.woff2',
    avatar:'../../public/assets/recipe-bot-avatar-v3.webp'
  };
  let template=text(online?'savings.html':'index.html');
  if(berry) {
    // Keep the terms, FAQ, checkout and recovery dialog shared by both presentations.
    const start=template.indexOf('<header>'), end=template.indexOf('<section class="wrap faq"');
    if(start<0||end<=start)throw Error('Family shell is missing the landing slot');
    template=template.slice(0,start)+text('berry.html')+template.slice(end);
  }
  const page=template.replace('{{style}}',()=>text(online?'savings.css':'page.css')+'\n'+text('quiz.css')+(paywall?'\n'+text('cashbox.css')+'\n'+text('paywall.css'):'')+(berry?'\n'+text('berry.css'):''))
    .replace('<html lang="ru">',paywall?'<html lang="ru" data-family-paywall="v1">':'<html lang="ru">')
    .replace('{{price-note}}',live?'Расчёт бесплатно. Меню и список покупок на 30 дней за 200 ₽. Пример цен на 18.12.2026 без доставки.':'Подбор на сайте бесплатно. Пример цен на 18.12.2026 без доставки.')
    .replace('{{payment-note}}',live?'Платёж разовый. Доступ закрепляется за одним аккаунтом в выбранном мессенджере.':'Сейчас оплата тестовая, деньги с карты не списываются.')
    .replace('    {{hero-shop}}',()=>online&&(!berry||live)?text('hero-shop.html').trimEnd():'')
    .replace('{{ads}}',ads?text('consent.html'):'')
    .replace('{{legal}}',online?'<a href="/family-menu/terms">Условия доступа</a><a href="/privacy.html">Конфиденциальность</a>'+
      (ads?text('recording.html')+'<button type="button" class="link" hidden id="family-ads-off">Отключить аналитику страницы</button><span id="family-ads-note" role="status"></span>':''):'')
    .replace(/\{\{asset:([\w-]+)\}\}/g,(_,name)=>asset(files[name]||'assets/'+name+'.webp'));
  const scripts=[text('../../public/family-menu-data.js'),text('../../public/family-menu-engine.js'),
    'const familyPageMode='+json(mode)+', snapshot='+json(snapshot)+', pictures='+json(images)+';','globalThis.FamilyIngredientAssets='+json(ingredients)+';',text('../../public/family-menu-options.js'),
    text('../../public/family-store-marks.js'),text('marks.js'),berry?text('berry.js')+'\n'+text('berry-stage.js'):'',
    online?text('../../public/family-savings.js')+'\n'+text('savings.js'):text('page.js'),
    online?text('delivery.js'):'',live?familyEditionScript():'',
    ads?'try {\n'+familyAdsConstants()+'try {\n'+text('order-source.js')+'\n} catch {}\n'+text('public-meter.js')+'\n'+text('ads.js')+'\ntry {\n'+text('funnel.js')+'\n} catch {}\n} catch {}':'',
    live?text('behavior.js')+'\n'+text('details.js'):'',
    paywall?'if(document.documentElement?.dataset?.familyPaywall==="v1")window.familyPaywall='+json({
      shopping:text('assets/paywall-shopping.svg'),calendar:live?text('assets/paywall-week.svg'):undefined
    })+';':'',online?text('events.js'):'',text('quiz.js'),
    ...((mode==='test'||live)?[text('cashbox.js')]:[]),text('checkout.js')].join('\n');
  if(/<\/script/i.test(scripts))throw Error('Unsafe inline script');
  return page.replace('{{script}}',()=>ads?"if(window.top===window.self){\n"+scripts+"\n}":scripts);
}

if(import.meta.main) {
  const target=path.resolve(process.argv[2]||'outputs/family-menu-20261218/family-landing.html');
  if(!target.endsWith('.html') || target===path.resolve(import.meta.dirname,'index.html'))throw Error('Choose an output HTML path');
  const html=build();
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,html);
  console.log(target,Buffer.byteLength(html));
}
