// Only retry delivery to our own server. Never replay a UI action or a Yandex goal.
const deliverFamilySignal=(()=>{
  const waiting=new Set(), lifetime=600000, limit=18;
  function wake(){
    for(const run of [...waiting])run();
  }
  window.addEventListener?.('online',wake);
  window.addEventListener?.('pageshow',wake);
  window.addEventListener?.('pagehide',wake);
  document.addEventListener('visibilitychange',wake);
  return function deliver(path,at,makeBody,finish,attempt=1){
    let timer;
    function retry(){
      if(!waiting.delete(retry))return;
      clearTimeout(timer);
      void send();
    }
    async function send(){
      const ago=Math.max(0,Date.now()-at);
      if(ago>lifetime||attempt>limit)return finish(false);
      const body=makeBody(attempt,ago);
      if(!body)return finish(false);
      let res;
      try{
        res=await fetch('/api/family-menu/'+path,{method:'POST',credentials:'omit',
          keepalive:true,referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(4500),
          headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      }catch{}
      if(res?.ok)return finish(true);
      if(attempt>=limit||[400,401,403,404,413,422].includes(res?.status))return finish(false);
      const delay=[600,1400,4000,10000,20000,45000][attempt-1]??60000;
      attempt++;
      waiting.add(retry);
      timer=setTimeout(retry,Math.min(delay,Math.max(1,lifetime-(Date.now()-at)+1)));
    }
    void send();
  };
})();
