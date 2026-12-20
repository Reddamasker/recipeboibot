// Only on an explicitly consented live visit. Refusing has no effect on access.
// No click ID, answers or order reference are persisted in the browser here.
(() => {
  if(location.origin!=='https://dishfinder.ru' || window.top!==window.self)return;
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const storage='family-ads-permissions-1';
  const visible=()=>document.visibilityState==='visible';
  const box=document.querySelector('#family-ads');
  const settings=document.querySelector('#family-recording');
  const disable=document.querySelector('#family-ads-off');
  const showChoice=open=>{
    box.hidden=!open;
    if(settings){settings.hidden=!open;if(!open)settings.open=false;}
  };
  const note=document.querySelector('#family-ads-note');
  const consentKey=storage+'-latest-'+familyBehaviorVersion;
  const declinedKey=storage+'-recording-declined';
  let visits=[],active,visit,revision=0;
  const query=new URLSearchParams(location.search);
  const click=familyClick(query);
  let meter;
  try {
    const saved=JSON.parse(sessionStorage.getItem(storage));
    if(Array.isArray(saved))visits=saved.filter(v=>typeof v==='string' && uuid.test(v)).slice(-10);
  }catch{}
  const persist=()=>{
    disable.hidden=!visits.length;
    try{sessionStorage.setItem(storage,JSON.stringify(visits));}catch{}
  };
  disable.hidden=!visits.length;
  const post=async(id,allow)=>{
    // A small bounded retry is independent of every checkout request.
    for(let i=0;i<3;i++){
      if(allow && !visits.includes(id))return false;
      try{
        const r=await fetch('/api/family-menu/attribution',{method:'POST',credentials:'omit',
          keepalive:true,referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(4500),
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({visit:id,allow,version:familyAdsVersion,...(allow?{behavior:familyBehaviorVersion}:{})})});
        if(r.ok)return true;
        if(r.status===400 || r.status===403)return false;
      }catch{}
      if(i<2)await new Promise(resolve=>setTimeout(resolve,600*(i+1)));
    }
    return false;
  };
  const remove=()=>{
    revision++;active=null;
    try {sessionStorage.removeItem(consentKey);} catch{}
  };
  disable.addEventListener('click',async e=>{
    if(!e.isTrusted || !visible() || disable.disabled)return;
    meter?.withdraw();
    remove();showChoice(false);
    try{sessionStorage.setItem(declinedKey,visit);}catch{}
    disable.disabled=true;
    const completed=await Promise.all(visits.map(v=>post(v,false)));
    visits=visits.filter((_,i)=>!completed[i]);persist();
    note.textContent=visits.length?'Повторите отключение при доступном интернете или напишите нам по адресу из политики.':'Запись страницы отключена.';
    disable.disabled=false;
    if(meter?.started&&!visits.length)location.reload();
  });
  const mount=()=>{
    if(!active || !visible() || window.familyResumeQuiz)return;
    try{meter?.start(active);}catch{window.familyLandingDiagnostic?.('meter_error');}
  };
  if(query.has('return')||query.has('failed')||window.__miniLaunch || /bot\b|crawler|spider|preview/i.test(navigator.userAgent))return;
  try { if(Number(localStorage.getItem('recipe-landing-internal-until'))>Date.now())return; }catch{}
  if(typeof familyPublicMeter==='function')meter=familyPublicMeter(click);
  const reload=performance.getEntriesByType?.('navigation')?.[0]?.type==='reload';
  const record=action=>{try { window.familyTrack?.(action); } catch {}};
  const checkNotice=()=>{
    if(!visit || box.hidden || (settings&&!settings.open) || !visible() || !box.getClientRects?.().length)return;
    const dialog=document.querySelector('dialog[open]');
    if(dialog?.open && !dialog.contains(box))return;
    const rect=box.getBoundingClientRect();
    const top=Math.max(0,rect.top),bottom=Math.min(innerHeight,rect.bottom);
    if(bottom<=top || !box.contains(document.elementFromPoint(rect.left+rect.width/2,(top+bottom)/2)))return;
    record('notice_shown');
  };
  const observer=typeof IntersectionObserver==='function'?new IntersectionObserver(checkNotice,{threshold:[0,0.5,1]}):null;
  const schedule=()=>{if(typeof requestAnimationFrame==='function')requestAnimationFrame(checkNotice);};
  settings?.addEventListener('toggle',schedule);
  window.familyAdvertising={
    fresh:!!click&&!reload&&!window.familyResumeQuiz,
    openForm:()=>meter?.openForm()||false,
    start(id){
      visit=id;
      if((reload||window.familyResumeQuiz) && visits.includes(visit)){
        try {
          if(sessionStorage.getItem(consentKey)===visit){active=visit;mount();return;}
        }catch{}
      }
      try { if(sessionStorage.getItem(declinedKey)===visit||sessionStorage.getItem(storage+'-declined'))return; } catch {}
      if(visits.length<10){
        showChoice(true);
        observer?.observe(box);
        schedule();
      }
    },
    // The recorder is never offered inside a form.
    place(){},
    visit:()=>active||undefined
  };
  box.querySelector('[data-decline]').addEventListener('click',async e=>{
    if(!e.isTrusted || !visible() || box.hidden)return;
    record('notice_shown');record('notice_declined');
    showChoice(false);
    try {sessionStorage.setItem(declinedKey,visit);}catch{}
    // A previous attempt may have reached the server despite a lost response.
    if(visits.includes(visit) && await post(visit,false)){
      visits=visits.filter(v=>v!==visit);persist();
    }
  });
  box.querySelector('[data-accept]').addEventListener('click',async e=>{
    if(!e.isTrusted || !visible() || box.hidden || !uuid.test(visit))return;
    record('notice_shown');
    showChoice(false);
    if(!visits.includes(visit))visits.push(visit);
    persist();
    const request=revision;
    const saved=await post(visit,true);
    if(saved && request===revision && visits.includes(visit)){
      active=visit;
      record('notice_saved');
      try {sessionStorage.setItem(consentKey,visit);} catch{}
      try{mount();}catch{window.familyLandingDiagnostic?.('meter_error');}
    }else if(!saved && request===revision){
      record('notice_failed');
      box.querySelector('[role=status]').textContent='Не удалось подтвердить согласие. Можно повторить или продолжить без Метрики.';
      showChoice(true);
      if(settings)settings.open=true;
      schedule();
    }
  });
  document.addEventListener('visibilitychange',mount);
  document.addEventListener('visibilitychange',schedule);
})();
