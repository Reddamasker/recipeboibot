// Strictly first-party. Only the sequence number survives reload, never the answers.
function startFamilyDetails(visit,visible,alreadyStarted=false) {
  if(location.origin!=='https://dishfinder.ru'||window.top!==window.self)return;
  const key='family-step-sequence';
  let seq=0, dropped=0, timer, tick=null, current=null, pending=null, debounce, asked=false;
  try{
    const previous=JSON.parse(sessionStorage.getItem(key));
    if(previous?.visit===visit&&Number.isInteger(previous.seq)&&previous.seq>0)seq=previous.seq;
  }catch{}
  const queue=[];
  let outstanding=0;
  function send(events) {
    deliverFamilySignal('steps',events[0].at,attempt=>({
      visit,events:events.map(({at,...event})=>({...event,ago:Math.min(600000,Math.max(0,Date.now()-at))})),attempt,dropped
    }),ok=>{
      if(!ok)dropped=Math.min(128,dropped+events.length);
      outstanding-=events.length;
      if(queue.length)flush();
    });
  }
  function flush(){
    clearTimeout(timer);
    while(queue.length&&outstanding<16){
      const events=queue.splice(0,Math.min(8,16-outstanding));
      outstanding+=events.length;
      void send(events);
    }
  }
  function push(step,kind,value=null,ms=0){
    if(seq>=128)return;
    // The existing 128-step limit also bounds the in-memory backlog during an outage.
    seq++;
    try{sessionStorage.setItem(key,JSON.stringify({visit,seq}));}catch{}
    queue.push({seq,step,kind,value,ms,at:Date.now()});
    if(queue.length>=8||kind==='result')flush();
    else if(queue.length===1)timer=setTimeout(flush,150);
  }
  function elapsed(){
    const now=performance.now(),ms=tick===null?0:Math.min(86400000,Math.max(0,Math.round(now-tick)));
    tick=now;return ms;
  }
  function commit(){
    clearTimeout(debounce);
    if(pending&&current!==null){push(current,'change',pending(),elapsed());}
    pending=null;
  }
  function pause(){
    if(tick!==null&&current!==null){
      commit();
      push(current,'pause',null,elapsed());tick=null;
    }
    flush();
  }
  document.addEventListener('visibilitychange',()=>{
    if(!visible())pause();
    else if(current!==null&&tick===null)tick=performance.now();
  });
  window.addEventListener('pagehide',pause);
  const dismiss=()=>document.getElementById('family-feedback')?.remove();
  function ask(step,holder){
    if(asked||!visible()||document.getElementById('family-feedback'))return;
    const box=document.createElement('aside');
    box.id='family-feedback';
    box.setAttribute('aria-label','Необязательный отзыв');
    const title=document.createElement('strong');
    title.textContent=step===8?'Что помешало оплатить?':step===7?'Почему решили не открывать меню?':'Почему закрыли анкету?';
    const close=document.createElement('button');
    close.type='button';close.textContent='Закрыть';close.className='ff-dismiss';
    close.onclick=()=>{asked=true;dismiss();};
    box.append(close,title);
    const buttons=document.createElement('div');
    box.append(buttons);
    const choices=step<7?[['long','Долго заполнять'],['shop','Нет магазина']]:
      [['price','Дорого'],['menu','Не подошло меню'],['app','Не хочу в бот']];
    if(step===8)choices.push(['payment','Не смогли оплатить']);
    choices.push(['technical','Ошибка на сайте'],['exploring','Просто смотрю'],['later','Решу позже'],['other','Другое']);
    for(const [code,label] of choices){
      const item=document.createElement('button');
      item.type='button';item.textContent=label;
      item.onclick=()=>{
        if(asked||!visible())return;
        asked=true;push(step,'reason',code);flush();
        buttons.remove();title.textContent='Спасибо за ответ';
        setTimeout(()=>box.remove(),2000);
      };
      buttons.append(item);
    }
    (holder||document.body).append(box);
  }
  try {
    if(!alreadyStarted&&typeof observeFamilyLanding==='function'&&!window.familyResumeQuiz)observeFamilyLanding(push,flush,visible);
  }catch{/* Diagnostics cannot block the quiz. */}
  // Only live first-party visits reach this point. Keep the existing step clock
  // running and never send pointer coordinates, form contents or another ID.
  const recorded=new Set();
  window.familyWatchPayment=(dialog,bottom)=>{
    const box=bottom.querySelector('#fq-consent'),pay=bottom.querySelector('[data-fq=pay]');
    if(!box||!pay)return;
    const controller=new AbortController(),options={signal:controller.signal,passive:true};
    const active=()=>dialog.open&&visible()&&current===7&&pay.isConnected&&!dialog.hasAttribute('aria-busy');
    const sendOnce=kind=>{
      if(recorded.has(kind))return;
      recorded.add(kind);
      const arm=dialog.dataset?.wall;
      push(7,kind,kind==='pay_ready'&&['shopping','calendar'].includes(arm)?arm:null);
    };
    function shown(el){
      if(!el.getClientRects().length||getComputedStyle(el).visibility!=='visible')return false;
      for(let node=el;node;node=node.parentElement)if(getComputedStyle(node).opacity==='0')return false;
      const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      const vp=window.visualViewport,left=vp?.offsetLeft??0,top=vp?.offsetTop??0;
      if(!r.width||!r.height||x<left||y<top||x>=left+(vp?.width??innerWidth)||y>=top+(vp?.height??innerHeight))return false;
      const hit=document.elementFromPoint(x,y);
      return el.contains(hit)||(el===pay&&pay.disabled&&hit===bottom);
    }
    let press;
    function measure(){
      try{
        if(!active()){press=null;return;}
        sendOnce('pay_ready');
        if(!recorded.has('terms_seen')&&shown(box))sendOnce('terms_seen');
        if(!recorded.has('pay_seen')&&shown(pay))sendOnce('pay_seen');
      }catch{}
    }
    function blocked(e){
      if(!e.isTrusted||!e.isPrimary||e.button!==0||!active()||!pay.disabled||box.checked||!shown(pay))return false;
      const r=pay.getBoundingClientRect();
      return e.clientX>=r.left&&e.clientX<r.right&&e.clientY>=r.top&&e.clientY<r.bottom;
    }
    bottom.addEventListener('pointerdown',e=>{
      press=null;
      try{if(blocked(e))press={id:e.pointerId,x:e.clientX,y:e.clientY};}catch{}
    },options);
    bottom.addEventListener('pointercancel',()=>{press=null;},options);
    bottom.addEventListener('pointerup',e=>{
      const start=press;press=null;
      try{
        if(!start||start.id!==e.pointerId||Math.hypot(start.x-e.clientX,start.y-e.clientY)>10||!blocked(e))return;
        measure();
        sendOnce('pay_blocked');
        flush();
      }catch{}
    },options);
    document.addEventListener('visibilitychange',measure,options);
    window.addEventListener('resize',measure,options);
    window.visualViewport?.addEventListener('resize',measure,options);
    window.visualViewport?.addEventListener('scroll',measure,options);
    dialog.addEventListener('scroll',measure,{...options,capture:true});
    let observer;
    if(typeof IntersectionObserver==='function'){
      observer=new IntersectionObserver(measure,{threshold:[0,0.5,1]});
      observer.observe(box);observer.observe(pay);
    }
    const frame=requestAnimationFrame(measure);
    return ()=>{controller.abort();observer?.disconnect();cancelAnimationFrame(frame);};
  };
  window.familyDetail=(step,kind,value=null)=>{
    try{
      if(!visible())return;
      if(step===7&&kind==='sample'){push(step,kind,value);return;}
      if(step===8){
        if(kind==='ask')return ask(step,value);
        if(kind==='reset')return dismiss();
        commit();
        if(kind==='created'){current=null;tick=null;}
        push(8,kind);flush();return;
      }
      if(kind==='open'){
        if(current===step)return;
        dismiss();current=step;tick=performance.now();push(step,'open');return;
      }
      if(step!==current)return;
      if(kind==='discard'){clearTimeout(debounce);pending=null;return;}
      if(kind==='edit'){
        pending=value;clearTimeout(debounce);
        debounce=setTimeout(()=>{if(visible())commit();},700);
        return;
      }
      if(kind==='done'){pending=null;clearTimeout(debounce);}
      else commit();
      push(step,kind,value,elapsed());
      if(kind==='close'||kind==='done'||kind==='pause'){
        current=null;tick=null;
        if(kind==='close'){flush();ask(step);}
      }
      if(kind==='terms_on'||kind==='terms_off'||kind==='platform'||kind==='submit')flush();
    }catch{/* Diagnostics must not interrupt the form. */}
  };
}
