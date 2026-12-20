// Sandboxed on its own empty page. No access to the order page, browser
// session storage, food preferences, checkout/return URLs or bot credentials.
(() => {
  if(window.parent===window || location.search || location.hash)return;
  let active=false,failed=false;
  const seen=new Set();
  window.addEventListener('message',event=>{
    if(event.source!==window.parent || event.origin!=='https://dishfinder.ru' || failed)return;
    const message=event.data;
    if(!message || message.type!=='family-metrika')return;
    if(message.action==='start' && !active) {
      const tags=message.click===null?null:familyClick(new URLSearchParams(message.click));
      if(message.click!==null&&!tags)return;
      const url='https://dishfinder.ru/family-menu/'+(tags?'?'+new URLSearchParams(tags):'');
      active=true;
      const script=document.createElement('script');
      window.ym=function(...args){if(!failed && window.ym.a.length<5)window.ym.a.push(args);};
      window.ym.a=[];window.ym.l=Date.now();
      script.async=true;
      script.referrerPolicy='no-referrer';
      script.src='https://mc.yandex.ru/metrika/tag.js?id='+familyCounter;
      script.onerror=()=>{failed=true;if(Array.isArray(window.ym.a))window.ym.a.length=0;};
      document.head.append(script);
      window.ym(familyCounter,'init',{url,defer:true,webvisor:false,clickmap:false,trackLinks:false,
        trackHash:false,accurateTrackBounce:false,disableYtm:true,sendTitle:false});
      if(!message.skipHit)window.ym(familyCounter,'hit',url,
        {title:'Твои рецепты — семейное меню',referer:''});
    } else if(active && ['quiz','calculated','checkout'].includes(message.action) && !seen.has(message.action)) {
      seen.add(message.action);
      window.ym(familyCounter,'reachGoal','family_menu_'+message.action);
    }
  });
})();
