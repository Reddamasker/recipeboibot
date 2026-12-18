// Only on an explicit, tagged live visit. Refusing has no effect on access.
// No click ID, answers or order reference are persisted in the browser here.
(() => {
  if(location.origin!=='https://dishfinder.ru' || window.top!==window.self)return;
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const storage='family-ads-permissions-1';
  const visible=()=>document.visibilityState==='visible';
  const box=document.querySelector('#family-ads');
  const disable=document.querySelector('#family-ads-off');
  const note=document.querySelector('#family-ads-note');
  const consentKey=storage+'-latest';
  let visits=[],active,frame,connected=false,visit,started=false,requesting=false,revision=0;
  const events=new Set();
  const click=familyClick(new URLSearchParams(location.search));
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
          body:JSON.stringify({visit:id,allow,version:familyAdsVersion,...(allow?{click}:{})})});
        if(r.ok)return true;
        if(r.status===400 || r.status===403)return false;
      }catch{}
      if(i<2)await new Promise(resolve=>setTimeout(resolve,600*(i+1)));
    }
    return false;
  };
  const remove=()=>{
    revision++;active=null;requesting=false;started=false;connected=false;events.clear();frame?.remove();frame=null;
    try {sessionStorage.removeItem(consentKey);} catch{}
  };
  disable.addEventListener('click',async e=>{
    if(!e.isTrusted || !visible() || disable.disabled)return;
    remove();box.hidden=true;
    disable.disabled=true;
    const completed=await Promise.all(visits.map(v=>post(v,false)));
    visits=visits.filter((_,i)=>!completed[i]);persist();
    note.textContent=visits.length?'Повторите отключение при доступном интернете или напишите нам по адресу из политики.':'Рекламная аналитика отключена.';
    disable.disabled=false;
  });
  const flush=()=>{
    if(!active || !visible() || !frame?.contentWindow || !connected)return;
    // The sandbox has a unique opaque origin. Only the exact frame window
    // receives these prevalidated fields. No ambient messages are trusted.
    if(!started){
      frame.contentWindow.postMessage({type:'family-metrika',action:'start',click},'*');
      started=true;
    }
    for(const action of events)frame.contentWindow.postMessage({type:'family-metrika',action},'*');
    events.clear();
  };
  const mount=()=>{
    if(!active || !visible())return;
    if(frame){flush();return;}
    frame=document.createElement('iframe');
    frame.hidden=true;frame.tabIndex=-1;frame.title='Аналитика перехода';
    frame.setAttribute('sandbox','allow-scripts');
    frame.referrerPolicy='no-referrer';
    frame.addEventListener('load',()=>{connected=true;flush();},{once:true});
    frame.src='/family-menu/metrics-frame';
    document.body.append(frame);
  };
  if(!click || window.__miniLaunch || /bot\b|crawler|spider|preview/i.test(navigator.userAgent))return;
  try { if(Number(localStorage.getItem('recipe-landing-internal-until'))>Date.now())return; }catch{}
  const reload=performance.getEntriesByType?.('navigation')?.[0]?.type==='reload';
  window.familyAdvertising={
    fresh:!reload,
    start(id){
      visit=id;
      if(reload && visits.includes(visit)){
        try { if(sessionStorage.getItem(consentKey)===visit){active=visit;mount();} }catch{}
        return;
      }
      if(visits.length<10)box.hidden=false;
    },
    visit:()=>active||undefined,
    track(action){
      if((active||requesting) && visible() && ['quiz','calculated','checkout'].includes(action)){events.add(action);flush();}
    }
  };
  box.querySelector('[data-decline]').addEventListener('click',e=>{
    if(e.isTrusted && visible())box.hidden=true;
  });
  box.querySelector('[data-accept]').addEventListener('click',async e=>{
    if(!e.isTrusted || !visible() || box.hidden || !uuid.test(visit))return;
    box.hidden=true;visits.push(visit);persist();requesting=true;
    const request=revision;
    const saved=await post(visit,true);
    requesting=false;
    if(saved && request===revision && visits.includes(visit)){
      active=visit;
      try {sessionStorage.setItem(consentKey,visit);} catch{}
      mount();
    }
  });
  document.addEventListener('visibilitychange',mount);
})();
