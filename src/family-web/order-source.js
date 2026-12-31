// The only server-bound order source is produced when a real checkout is requested.
// The click stays in memory. A random deletion key carries no account or ad data.
(() => {
  if(location.origin!=='https://dishfinder.ru'||window.top!==window.self||window.__miniLaunch||
     /bot\b|crawler|spider|preview/i.test(navigator.userAgent))return;
  const off='family-order-attribution-off-v1', keys='family-order-removal-v1';
  const notice=document.querySelector('#family-order-note');
  const stop=document.querySelector('#family-order-off');
  const status=document.querySelector('#family-order-status');
  const query=new URLSearchParams(location.search);
  const source=familyClick(query),edition=familyEdition(query);
  const expiry=21*86400000;
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  let disabled=false,current;
  function blocked() {
    try {
      return disabled || localStorage.getItem(off)==='1' ||
        !!sessionStorage.getItem('family-ads-permissions-1-declined') ||
        Number(localStorage.getItem('recipe-landing-internal-until'))>Date.now();
    }catch{return true;}
  }
  function stored() {
    const list=JSON.parse(localStorage.getItem(keys)||'[]');
    return list.filter(r=>r&&uuid.test(r.id)&&Number.isSafeInteger(r.at)&&r.at<=Date.now()&&Date.now()-r.at<expiry);
  }
  const eligible=source && source.campaign_id===familySearchId &&
    (!source.ad_id||Object.values(familyEditions).includes(source.ad_id));
  let old;
  try {
    old=stored();
    if(!old.length)localStorage.removeItem(keys);
    else localStorage.setItem(keys,JSON.stringify(old));
  }catch{return;}
  if(blocked()&&localStorage.getItem(off)!=='1')return;
  notice.hidden=!old.length && blocked();
  const render=()=>{
    notice.querySelector('[data-order-info]').hidden=blocked()||!edition;
    stop.textContent=blocked()?'Повторить отключение':'Отключить рекламный учёт';
  };
  render();
  const withdraw=async()=>{
    disabled=true;
    window.familyFunnel?.stop();
    stop.disabled=true;
    let ok=true;
    try{
      localStorage.setItem(off,'1');
      const list=stored();
      const remaining=[];
      for(const row of list){
        try {
          const res=await fetch('/api/family-menu/attribution',{method:'POST',credentials:'omit',
            keepalive:true,referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(4500),
            headers:{'Content-Type':'application/json'},body:JSON.stringify({orderOptOut:row.id})});
          if(!res.ok)remaining.push(row);
        }catch{remaining.push(row);}
      }
      if(remaining.length){localStorage.setItem(keys,JSON.stringify(remaining));ok=false;}
      else localStorage.removeItem(keys);
    }catch{ok=false;}
    render();
    stop.hidden=ok;stop.disabled=false;
    status.textContent=ok?'Рекламный учёт отключён.':'Повторите отключение при доступном интернете или напишите нам по адресу из политики.';
  };
  stop.addEventListener('click',e=>{
    if(e.isTrusted&&!stop.disabled&&document.visibilityState==='visible')void withdraw();
  });
  window.addEventListener('storage',e=>{
    if(e.key===off&&e.newValue==='1'){disabled=true;notice.hidden=true;window.familyFunnel?.stop();}
  });
  if(blocked()&&old.length){void withdraw();return;}
  window.familyFunnelControl={
    blocked,withdraw,
    owns(key){
      try{return !blocked()&&stored().some(r=>r.id===key);}catch{return false;}
    },
    open(restored){
      if(blocked()||document.visibilityState!=='visible')return;
      try{
        const list=stored();
        if(restored){
          if(!list.some(r=>r.id===restored))return;
          current=restored;
        }else{
          if(list.length>=12)return;
          current=crypto.randomUUID();
          localStorage.setItem(keys,JSON.stringify([...list,{id:current,at:Date.now()}]));
        }
        if(!blocked()&&stored().some(r=>r.id===current)){
          notice.hidden=false;render();return current;
        }
      }catch{}
    }
  };
  window.familyOrderSource=()=>{
    if(!eligible||blocked()||!current||!window.familyFunnel?.enabled()||document.visibilityState!=='visible')return;
    if(stored().some(r=>r.id===current))
      return {key:current,yclid:source.yclid,campaign_id:source.campaign_id,...(source.ad_id?{ad_id:source.ad_id}:{})};
  };
})();
