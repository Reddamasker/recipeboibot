// The recorder runs in the real public document, never in the form or on payment returns.
// A one-shot navigation hands the public example to a clean document before any private inputs exist.
function familyPublicMeter(click) {
  // Keep the public edition when Direct's click identifier is missing.
  const safeQuery=()=>{
    if(click)return click;
    const query=new URLSearchParams(location.search);
    if(query.get('utm_source')==='internal_qa')return {utm_source:'internal_qa',utm_medium:'verification',utm_campaign:'family_meter_20261220'};
    const edition=familyEdition(query);
    if(!edition)return null;
    return {...familyCampaign,campaign_id:familySearchId,...(familyEditions[edition]?{ad_id:familyEditions[edition]}:{})};
  };
  const cleanURL=()=>{
    const tags=safeQuery();
    return '/family-menu/'+(tags?'?'+new URLSearchParams(tags):'');
  };
  let clean;
  let loaded=false,ack=false,started=false,privateMode=false,revoked=false;
  const note=code=>window.familyLandingDiagnostic?.(code);
  const marker='family-private-v1';
  let restored=history.state?.familyHandoff;
  try{
    if(!restored)restored=JSON.parse(sessionStorage.getItem(marker));
    sessionStorage.removeItem(marker);
  }catch{}
  if(restored){
    try{history.replaceState(null,'',location.href);}catch{}
    const shops=restored.shops;
    if(restored.type===marker&&Date.now()-restored.at>=0&&Date.now()-restored.at<120000&&
       Array.isArray(shops)&&shops.length&&shops.length<=13&&new Set(shops).size===shops.length&&
       shops.every(v=>Number.isInteger(v)&&v>=0&&v<13)){
      privateMode=true;
      window.familyResumeQuiz={measurement:restored.measurement,nearby:shops,initialShop:shops[0],ack:restored.ack===true,at:restored.at};
      if(window.familyBerryStock&&Number.isInteger(restored.portions)&&restored.portions>0&&restored.portions<=6){
        window.familyResumeQuiz.initialCount=restored.portions;
        window.familyResumeQuiz.initialStock=Object.keys(window.familyBerryStock(restored.stock));
      }
    }
  }
  function start(visit){
    if(started)return true;
    if(privateMode||revoked||window.ym||document.querySelector('dialog[open]')||
       document.querySelector('#family-quiz')||document.getElementById('resume-order')?.hidden===false||
       document.querySelector('[data-start-quiz][aria-busy]'))return false;
    try{
      // Do not load a third-party library in tabs with order recovery data.
      if(Object.keys(sessionStorage).some(k=>k.startsWith('fw-checkout:'))||
        JSON.parse(sessionStorage.getItem('family-web-events-v1'))?.visit!==visit)return false;
      clean=cleanURL();
      history.replaceState(null,'',clean);
      if(location.href!==location.origin+clean)return false;
    }catch{return false;}
    for(const node of document.querySelectorAll('#shops,#result,#payment,#family-ads,input,textarea,select')){
      node.classList.add('ym-hide-content','ym-disable-keys');
    }
    const script=document.createElement('script');
    script.async=true;
    script.referrerPolicy='no-referrer';
    script.src='https://mc.yandex.ru/metrika/tag.js?id='+familyCounter;
    script.onload=()=>{if(!revoked){loaded=true;note('meter_loaded');}};
    script.onerror=()=>{if(!revoked)note('meter_error');};
    window.ym=function(...args){if(!revoked&&window.ym.a.length<12)window.ym.a.push(args);};
    window.ym.a=[];window.ym.l=Date.now();
    started=true;
    window.ym(familyCounter,'init',{ssr:true,defer:true,webvisor:true,clickmap:true,trackLinks:true,
      trackHash:false,accurateTrackBounce:true,disableYtm:true,sendTitle:false});
    window.ym(familyCounter,'hit',location.origin+clean,{title:'Твои рецепты — семейное меню',referer:'',
      callback:()=>{if(!revoked){ack=true;note('meter_hit');}}});
    document.head.append(script);
    return true;
  }
  function withdraw(){
    revoked=true;
    if(!started)return;
    try{
      if(!loaded&&Array.isArray(window.ym.a))window.ym.a.length=0;
      else window.ym(familyCounter,'destruct');
    }catch{}
    note('meter_stopped');
  }
  function openForm(){
    privateMode=true;
    if(!started)return false;
    const example=window.FamilyComparison?.selection();
    const shops=example?.nearby||[6,7];
    const handoff={type:marker,shops,measurement:window.familyFunnel?.handoff(),at:Date.now(),ack:ack&&!revoked};
    if(window.familyBerryStock&&example){
      handoff.portions=example.initialCount;
      handoff.stock=Object.keys(window.familyBerryStock(example.initialStock));
    }
    try{history.replaceState({familyHandoff:handoff},'',clean);}
    catch{
      // Navigation still isolates the form if a browser throttles history operations.
      try{sessionStorage.setItem(marker,JSON.stringify(handoff));}catch{}
    }
    location.reload();
    return true;
  }
  return {start,withdraw,openForm,get started(){return started;}};
}
