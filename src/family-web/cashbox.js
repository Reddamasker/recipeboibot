// Load the pinned provider script only when opening an existing order.
let cashboxSdk;
if(familyPageMode==='test'&&location.origin==='https://test.dishfinder.ru'&&!new URLSearchParams(location.search).has('return'))
  location.replace('https://recipeboibot-test.89-223-123-75.sslip.io/family-menu/');
function loadCashboxSdk(){
  if(!cashboxSdk)cashboxSdk=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    const timer=setTimeout(()=>reject(Error('sdk')),8500);
    script.integrity='sha384-OnDj2Ak8m0n6Kp9hjryu4dlXoNpuOvwrPgtMOO7tFxEx5YXxsTTU1AO7y+GUzmbD';
    script.src='/api/family-menu/widget.js';
    script.onload=()=>{clearTimeout(timer);window.Robokassa?.StartPayment?resolve(window.Robokassa):reject(Error('sdk'));};
    script.onerror=()=>{clearTimeout(timer);reject(Error('sdk'));};
    document.head.append(script);
  }).catch(e=>{cashboxSdk=null;throw e;});
  return cashboxSdk;
}

function cashboxEvents(params){
  if(!window.familyTrack||!crypto.randomUUID)return ()=>{};
  const run=crypto.randomUUID(), sent=new Set();
  let dropped=0;
  return (action,value='',elapsed=null)=>{
    if(sent.has(action)||sent.size>=12)return;
    sent.add(action);
    async function send(attempt){
      try{
        const r=await fetch('/api/family-menu/widget-event',{method:'POST',keepalive:true,referrerPolicy:'no-referrer',
          redirect:'error',credentials:'omit',signal:AbortSignal.timeout(4500),headers:{'Content-Type':'application/json'},
          body:JSON.stringify({...params,run,action,value,elapsed,attempt,dropped})});
        if(!r.ok)throw Error();
      }catch{
        if(attempt<3)setTimeout(()=>send(attempt+1),600*attempt);
        else dropped++;
      }
    }
    void send(1);
  };
}

async function startFamilyCashbox(params,{priceRub,live,request,panel,pay,back,resume,track,validOrder,active=()=>true,onHelp,observeOrder}){
  const {id}=params, url='/payment/start/'+id;
  let record=()=>{};
  try{record=cashboxEvents(params);}catch{}
  const visible=()=>document.visibilityState==='visible';
  const fallback=['Открыть на сайте Робокассы',()=>{record('fallback');location.assign(url);}];
  const retry=[priceRub===349?'Вернуться к оплате · 349 ₽':'Вернуться к оплате',async()=>{
    if(observeOrder){
      let current;
      try{current=await request('/api/family-menu/status',params);}catch{}
      if(!active())return;
      if(!validOrder(current,id)||current.status!=='pending')return resume(id);
    }
    return startFamilyCashbox(params,{priceRub,live,request,panel,pay,back,resume,track,validOrder,active,onHelp,observeOrder});
  }];
  const status=['Проверить статус',()=>resume(id)];
  let sdk,frame,bar,finished=false,shown=false,elapsed=0,start=null;
  function tick(){
    const now=performance.now();
    if(start!==null)elapsed+=Math.max(0,now-start);
    start=null;
    if(!finished&&frame?.isConnected&&visible()&&frame.getBoundingClientRect().height>0&&getComputedStyle(frame).visibility==='visible'){
      if(!shown){shown=true;record('window','',0);}
      start=now;
    }
  }
  function stop(action,value=''){
    if(finished)return false;
    finished=true;
    tick();
    document.removeEventListener('visibilitychange',tick);
    window.removeEventListener('pagehide',leave);
    record(action,value,shown?Math.min(86400000,Math.round(elapsed)):null);
    if(frame?.isConnected){try{sdk.ClosePaymentForm();}catch{}frame.remove();}
    bar?.remove();
    return true;
  }
  function leave(){
    if(stop('leave'))window.addEventListener('pageshow',event=>{
      if(event.persisted&&active())panel('Заказ сохранён','Если вы уже оплатили меню, проверьте статус.',[status,retry,back]);
    },{once:true});
  }
  function problem(reason){
    if(!stop('error',reason))return;
    panel('Не удалось открыть кассу','Заказ сохранён. Можно продолжить оплату на странице Робокассы.',[fallback,retry,status,back]);
  }
  function survey(){
    const choices=[['price','Не подошла цена'],['method','Нет удобного способа оплаты'],['email','Не хочу указывать почту'],['technical','Что-то не сработало'],
      ['later','Решил оплатить позже'],['other','Другая причина'],['skip','Пропустить']];
    const respond=answer=>{
      record('answer',answer);
      panel('Заказ сохранён',answer==='skip'?'К оплате можно вернуться в этой вкладке.':'Спасибо за ответ. К оплате можно вернуться в этой вкладке.',[retry,status,back]);
    };
    panel('Что помешало оплатить?','Отвечать необязательно. Можно сразу вернуться к оплате.',
      [...choices.map(([code,label])=>[label,()=>respond(code)]),retry,status,back]);
    const buttons=pay.querySelectorAll('#pay-actions button');
    for(let i=0;i<choices.length-1;i++)buttons[i].className='cashbox-choice';
    buttons[choices.length].className='button';
    pay.scrollTop=0;
    function observe(){
      if(!pay.open||!buttons[0].isConnected)return;
      if(visible())record('survey');
      else document.addEventListener('visibilitychange',observe,{once:true});
    }
    requestAnimationFrame(observe);
  }
  async function complete({status:outcome,paymentStarted}){
    if(!['success','fail','close'].includes(outcome))return;
    const value=outcome==='close'?(paymentStarted===true?'started':paymentStarted===false?'not_started':'unknown'):'';
    if(!stop(outcome,value))return;
    // A provider message is not proof of settlement. Only the server can issue a claim.
    if(outcome==='success')return resume(id);
    panel('Проверяем заказ','Ждём ответ сервера…',[]);
    try {
      const current=await request('/api/family-menu/status',params);
      if(!validOrder(current,id))throw Error();
      if(!pay.open||!active())return;
      if(current.status!=='pending')return resume(id);
      if(outcome==='close'){track('cancel');survey();}
      else panel('Оплата не прошла','Робокасса сообщила о неудачной попытке. Заказ сохранён.',[retry,status,fallback,back]);
    }catch{if(pay.open&&active())panel('Статус пока неизвестен','Проверьте заказ, прежде чем повторять оплату.',[status,back]);}
  }
  if(!visible())return panel(live?'Оплата':'Тестовая оплата','Продолжите в этой вкладке.',[retry,back]);
  observeOrder?.(()=>stop('leave'));
  record('launch');
  panel('Открываем кассу',live?'Разовый платёж '+priceRub+' ₽ за 30 дней.':'Тестовая оплата '+priceRub+' ₽. Деньги не спишутся.',[]);
  window.addEventListener('pagehide',leave);
  let fields;
  try{
    [sdk,fields]=await Promise.all([loadCashboxSdk(),request('/api/family-menu/widget',params)]);
    if(finished||!pay.open||!active())return stop('leave');
    const validMode=live
      ? !Object.hasOwn(fields,'IsTest')&&fields.Shp_contour==='production'&&/^8[0-9]{11}$/.test(fields.InvId)
      : fields.IsTest==='1'&&fields.Shp_contour==='test'&&/^9[0-9]{11}$/.test(fields.InvId);
    if(!validMode||![200,349].includes(priceRub)||fields.OutSum!==priceRub.toFixed(2)||Object.hasOwn(fields,'Recurring'))throw Error();
  }catch(e){
    if(!pay.open||!active())return stop('leave');
    if(e.status===410){stop('leave');return resume(id);}
    return problem(e.message==='sdk'?'sdk':'fields');
  }
  try{
    pay.close();
    bar=document.createElement('div');
    bar.id='cashbox-bar';
    const help=document.createElement('button');
    help.type='button';
    help.textContent='Касса не открылась?';
    help.onclick=()=>problem('frame');
    bar.append((live?'Оплата · ':'Тест · ')+priceRub+' ₽',help);
    if(onHelp){
      const contact=document.createElement('button');
      contact.type='button';
      bar.style.cssText='padding:0 6px;font-size:12px;gap:4px';
      contact.style.cssText='display:grid;align-content:center;font-size:11px;line-height:1.25';
      const address=document.createElement('span');
      address.textContent='support@dishfinder.ru';
      contact.append('Нужна помощь',address);
      contact.onclick=()=>{if(stop('leave'))void onHelp();};
      bar.append(contact);
    }
    document.body.append(bar);
    sdk.StartPayment(fields,{onComplete:complete});
    frame=document.getElementById('robokassa_iframe');
    if(!frame)throw Error();
    frame.title=live?'Оплата в Робокассе':'Тестовая оплата в Робокассе';
    document.addEventListener('visibilitychange',tick);
    requestAnimationFrame(tick);
  }catch{problem('frame');}
}
