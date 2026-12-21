// Advertising is separate from the optional public recorder. The original form
// and checkout listeners run synchronously, independently of acknowledgement.
(() => {
  const permission=window.familyFunnelPermission, params=new URLSearchParams(location.search);
  if(!permission || permission.blocked() || params.has('return') || params.has('failed') ||
    location.origin!=='https://dishfinder.ru' || window.top!==window.self || window.__miniLaunch)return;
  const target='https://www.dishfinder.ru', goals=['quiz','calculated','checkout'];
  const edition=familyEdition(params);
  const tags=familyClick(params);
  const click=tags?.campaign_id===familySearchId && (!tags.ad_id||Object.values(familyEditions).includes(tags.ad_id))?tags:null;
  const source=!edition?undefined:click?'valid':params.has('yclid')?'invalid':'missing';
  const visible=()=>document.visibilityState==='visible';
  const actions=new Set(),controls=new Map();
  let grant,frame,confirmed=false,ready=false,started=false,client,failed=false,stopped=false,timeout;
  const enabled=()=>!!grant&&!stopped&&!permission.blocked();
  const post=async state=>{
    for(let i=0;i<3 && enabled();i++){
      try{
        const response=await fetch('/api/family-menu/attribution',{method:'POST',credentials:'omit',
          keepalive:true,referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(4200),
          headers:{'Content-Type':'application/json'},body:JSON.stringify({funnel:{...grant,state,
            source:state==='accepted'?source:undefined}})});
        if(response.ok)return true;
        if(response.status===400||response.status===403)break;
      }catch{}
      if(i<2)await new Promise(r=>setTimeout(r,500*(i+1)));
    }
    return false;
  };
  // These acknowledgements are cumulative and may arrive out of order.
  // Retry only our own diagnostic POST, never the counter hit or reachGoal.
  const signals=new Set(),pendingKey='family-delivery-progress-v1';
  let pending;
  function clearProgress(){
    pending=undefined;
    try{sessionStorage.removeItem(pendingKey);}catch{}
  }
  function progress(row){
    pending=row;
    deliverFamilySignal('attribution',row.at,attempt=>{
      if(pending!==row||stopped||!permission.owns(row.key))return;
      row.attempt=attempt;
      try{sessionStorage.setItem(pendingKey,JSON.stringify(row));}catch{}
      const {key,entry,version,edition,signals}=row;
      return {funnel:{key,entry,version,edition,signals,state:'progress'}};
    },()=>{if(pending===row)clearProgress();},row.attempt);
  }
  // Recover only an unacknowledged first-party report for a still active grant.
  // This path cannot start the counter or grant permission.
  try{
    const row=JSON.parse(sessionStorage.getItem(pendingKey));
    if(row&&edition&&row.edition===edition&&row.version===familyFunnelVersion&&
       (window.familyResumeQuiz||performance.getEntriesByType?.('navigation')?.[0]?.type==='reload')&&
       permission.owns(row.key)&&['nav','hero','example','bottom'].includes(row.entry)&&
       Number.isSafeInteger(row.at)&&row.at<=Date.now()&&Date.now()-row.at<600000&&
       Number.isSafeInteger(row.attempt)&&row.attempt>=1&&row.attempt<18&&
       Array.isArray(row.signals)&&row.signals.length>0&&row.signals.length<=4&&
       row.signals.every(s=>['tagged','hit','result','goal'].includes(s))){
      const {at,key,entry,version,signals,attempt}=row;
      progress({at,key,entry,version,edition,signals,attempt:attempt+1});
    }else if(row)clearProgress();
  }catch{clearProgress();}
  function note(state){
    if(!edition||!enabled()||!confirmed||signals.has(state))return;
    if((state==='tagged'||state==='hit')&&!click)return;
    if(state==='hit')signals.add('tagged');
    if(state==='goal')signals.add('result');
    signals.add(state);
    progress({...grant,at:Date.now(),attempt:1,signals:[...signals]});
  }
  const clean=()=>{
    for(const [button,control] of controls){
      control.label.remove();control.line.hidden=true;
      button.removeAttribute('aria-describedby');
    }
  };
  function stop(){
    clearProgress();
    stopped=true;clearTimeout(timeout);frame?.remove();frame=null;grant=null;client=null;actions.clear();clean();
  }
  function miss(){
    if(!enabled()||client||failed)return;
    failed=true;void post('failed');
  }
  function flush(){
    if(!enabled()||!ready||!frame?.contentWindow||!visible())return;
    const send=message=>frame.contentWindow.postMessage({type:'family-metrika',...message},target);
    if(!started){
      const skipHit=!!window.familyResumeQuiz?.ack;
      send({action:'start',click,edition,skipHit});started=true;
      if(skipHit&&click)note('hit');
    }
    for(const action of actions)send({action});
    actions.clear();
  }
  function mount(){
    if(!confirmed||!enabled()||!visible()||frame)return;
    frame=document.createElement('iframe');
    frame.hidden=true;frame.tabIndex=-1;frame.title='Статистика расчёта';
    frame.setAttribute('sandbox','allow-scripts allow-same-origin');
    frame.referrerPolicy='no-referrer';
    frame.addEventListener('load',()=>{ready=true;flush();},{once:true});
    frame.addEventListener('error',miss,{once:true});
    frame.src=target+'/family-menu/measure-v1';
    timeout=setTimeout(miss,12000);
    document.body.append(frame);
  }
  window.addEventListener('message',e=>{
    if(!enabled()||!frame||e.source!==frame.contentWindow||e.origin!==target||e.data?.type!=='family-meter-status')return;
    if(e.data.state==='failed'){miss();return;}
    if(['tagged','hit','result','goal'].includes(e.data.state)){note(e.data.state);return;}
    if(e.data.state!=='ready'||client||typeof e.data.client!=='string'||!/^[1-9][0-9]{0,31}$/.test(e.data.client))return;
    client=e.data.client;clearTimeout(timeout);void post('ready');
  });
  document.addEventListener('visibilitychange',()=>{if(visible()){mount();flush();}});
  window.addEventListener('pageshow',()=>{if(permission.blocked())stop();});
  const track=action=>{
    if(enabled()&&visible()&&goals.includes(action)){actions.add(action);flush();}
  };
  window.familyFunnel={track,stop,enabled:()=>confirmed&&enabled(),
    handoff:()=>enabled()?grant:undefined,
    client:()=>enabled()&&client&&visible()?{key:grant.key,client}:undefined};
  async function accept(entry,restored){
    if(!visible()||stopped||grant)return;
    const key=permission.accept(restored);
    if(!key)return;
    grant={key,entry,version:familyFunnelVersion,edition};
    const saved=await post('accepted');
    if(!enabled())return;
    if(!saved){stop();return;}
    confirmed=true;mount();flush();
  }
  const continued=window.familyResumeQuiz;
  if(continued){
    const previous=continued.measurement;
    if(previous?.version===familyFunnelVersion && previous.key && previous.edition===edition &&
      ['nav','hero','example','bottom'].includes(previous.entry))void accept(previous.entry,previous.key);
    return;
  }
  for(const button of document.querySelectorAll('button[data-start-quiz]')){
    const entry=button.closest('header')?'nav':button.closest('.hero')?'hero':button.closest('.demo')?'bottom':'example';
    const label=document.createElement('span');
    label.className='measure-label';label.textContent='с аналитикой Яндекса';
    const line=document.createElement('span');line.className='measure-options measure-'+entry;
    line.id='measure-'+entry;
    const terms=document.createElement('a');
    terms.href='/privacy.html#family-order-click';terms.target='_blank';terms.rel='noopener noreferrer';
    terms.textContent='Условия согласия';
    const without=document.createElement('button');
    without.type='button';without.dataset.startQuiz='';without.dataset.noMeasure='';without.textContent='Без аналитики';
    line.append(terms,without);
    const parent=button.parentElement;
    if(entry==='nav'){line.classList.add('wrap');parent.after(line);}
    else if(entry==='example'||entry==='hero')parent.after(line);
    else button.after(line);
    if(entry==='hero'||entry==='bottom'){
      const hint=document.createElement('span');
      hint.textContent='С вашего согласия Яндекс свяжет переход, этапы расчёта и оплату с рекламой.';
      line.prepend(hint);
    }
    button.append(label);button.setAttribute('aria-describedby',line.id);
    controls.set(button,{entry,label,line});
  }
  document.addEventListener('click',e=>{
    const button=e.target.closest?.('[data-start-quiz]');
    if(!button||!e.isTrusted||!visible()||stopped)return;
    if(button.hasAttribute('data-no-measure')){
      if(grant)void permission.withdraw();
      stop();
      return;
    }
    const selected=controls.get(button);
    if(!selected||!selected.label.getClientRects().length||!selected.line.getClientRects().length)return;
    const bounds=selected.label.getBoundingClientRect();
    if(bounds.bottom<=0||bounds.top>=innerHeight||getComputedStyle(selected.label).visibility!=='visible')return;
    if(!grant)void accept(selected.entry);
    track('quiz');
  },true);
})();
