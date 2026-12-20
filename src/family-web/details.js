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
  async function send(events,attempt=1) {
    try{
      const response=await fetch('/api/family-menu/steps',{method:'POST',credentials:'omit',keepalive:true,
        referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(4500),
        body:JSON.stringify({visit,events:events.map(({at,...event})=>({...event,ago:Math.min(30000,Math.max(0,Math.round(performance.now()-at)))})),attempt,dropped})});
      if(!response.ok)throw Error();
    }catch{
      if(attempt<3){setTimeout(()=>send(events,attempt+1),attempt*850);return;}
      dropped=Math.min(128,dropped+events.length);
    }
    outstanding-=events.length;
    if(queue.length)flush();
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
    if(queue.length>=16){dropped=Math.min(128,dropped+1);return;}
    seq++;
    try{sessionStorage.setItem(key,JSON.stringify({visit,seq}));}catch{}
    queue.push({seq,step,kind,value,ms,at:performance.now()});
    if(queue.length>=8)flush();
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
