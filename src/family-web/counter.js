// Sandboxed on its own empty page. No access to the order page, browser
// session storage, food preferences, checkout/return URLs or bot credentials.
(() => {
  if(window.parent===window || location.search || location.hash)return;
  const isolated=location.origin==='https://www.dishfinder.ru' && location.pathname==='/family-menu/measure-v1';
  const report=(state,client)=>{if(isolated)window.parent.postMessage({type:'family-meter-status',state,client},'https://dishfinder.ru');};
  let active=false,failed=false;
  const seen=new Set();
  window.addEventListener('message',event=>{
    if(event.source!==window.parent || event.origin!=='https://dishfinder.ru' || failed)return;
    const message=event.data;
    if(!message || message.type!=='family-metrika')return;
    if(message.action==='start' && !active) {
      const tags=message.click===null?null:familyClick(new URLSearchParams(message.click));
      if(message.click!==null&&!tags)return;
      const label=message.edition;
      const ad=typeof label==='string' && Object.hasOwn(frameAds,label)?frameAds[label]:null;
      const source=tags||(isolated&&(ad||label==='campaign')?
        {...familyCampaign,campaign_id:frameCampaignId,...(ad?{ad_id:ad}:{})}:null);
      const url='https://dishfinder.ru/family-menu/'+(source?'?'+new URLSearchParams(source):'');
      active=true;
      const script=document.createElement('script');
      window.ym=function(...args){if(!failed && window.ym.a.length<16)window.ym.a.push(args);};
      window.ym.a=[];window.ym.l=Date.now();
      script.async=true;
      script.referrerPolicy='no-referrer';
      script.src='https://mc.yandex.ru/metrika/tag.js?id='+familyCounter;
      script.onerror=()=>{failed=true;report('failed');if(Array.isArray(window.ym.a))window.ym.a.length=0;};
      document.head.append(script);
      window.ym(familyCounter,'init',{url,defer:true,webvisor:false,clickmap:false,trackLinks:false,
        trackHash:false,accurateTrackBounce:false,disableYtm:true,sendTitle:false});
      if(!message.skipHit){
        window.ym(familyCounter,'hit',url,{title:'Твои рецепты — семейное меню',referer:'',
          callback:()=>{if(tags&&!failed)report('hit');}});
        if(tags)report('tagged');
      }
      if(isolated)window.ym(familyCounter,'getClientID',value=>{
        if(!failed && typeof value==='string' && /^[1-9][0-9]{0,31}$/.test(value))report('ready',value);
        else report('failed');
      });
    } else if(active && ['quiz','calculated','checkout'].includes(message.action) && !seen.has(message.action)) {
      seen.add(message.action);
      if(message.action==='calculated'&&isolated){
        window.ym(familyCounter,'reachGoal','family_menu_calculated',{},()=>{if(!failed)report('goal');});
        report('result');
      }else window.ym(familyCounter,'reachGoal','family_menu_'+message.action);
    }
  });
})();
