// Advertising is separate from the optional public recorder. The original form
// and checkout listeners run synchronously, independently of acknowledgement.
(() => {
  const control=window.familyFunnelControl, params=new URLSearchParams(location.search);
  if(!control || control.blocked() || params.has('return') || params.has('failed') ||
    location.origin!=='https://dishfinder.ru' || window.top!==window.self || window.__miniLaunch)return;
  const target='https://www.dishfinder.ru', goals=['quiz','calculated','checkout'];
  const edition=familyEdition(params);
  const tags=familyClick(params);
  const click=tags?.campaign_id===familySearchId && (!tags.ad_id||Object.values(familyEditions).includes(tags.ad_id))?tags:null;
  const source=click?'valid':params.has('yclid')?'invalid':'missing';
  const visible=()=>document.visibilityState==='visible';
  const actions=new Set();
  let measurement,frame,confirmed=false,ready=false,started=false,client,failed=false,stopped=false,timeout;
  const enabled=()=>!!measurement&&!stopped&&!control.blocked();
  const post=async state=>{
    for(let i=0;i<3 && enabled();i++){
      try{
        const response=await fetch('/api/family-menu/attribution',{method:'POST',credentials:'omit',
          keepalive:true,referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(4200),
          headers:{'Content-Type':'application/json'},body:JSON.stringify({funnel:{...measurement,state,
            source:state==='started'?source:undefined}})});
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
      if(pending!==row||stopped||!control.owns(row.key))return;
      row.attempt=attempt;
      try{sessionStorage.setItem(pendingKey,JSON.stringify(row));}catch{}
      const {key,entry,version,edition,signals}=row;
      return {funnel:{key,entry,version,edition,signals,state:'progress'}};
    },()=>{if(pending===row)clearProgress();},row.attempt);
  }
  // Recover only an unacknowledged first-party report for an active measurement.
  // Replaying a diagnostic cannot start the counter.
  try{
    const row=JSON.parse(sessionStorage.getItem(pendingKey));
    if(row&&edition&&row.edition===edition&&[familyFunnelVersion,familyDirectVersion].includes(row.version)&&
       (window.familyResumeQuiz||performance.getEntriesByType?.('navigation')?.[0]?.type==='reload')&&
       control.owns(row.key)&&['nav','hero','example','bottom'].includes(row.entry)&&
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
    progress({...measurement,at:Date.now(),attempt:1,signals:[...signals]});
  }
  function stop(){
    clearProgress();
    stopped=true;clearTimeout(timeout);frame?.remove();frame=null;measurement=null;client=null;actions.clear();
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
  window.addEventListener('pageshow',()=>{if(control.blocked())stop();});
  const track=action=>{
    if(enabled()&&visible()&&goals.includes(action)){actions.add(action);flush();}
  };
  window.familyFunnel={track,stop,enabled:()=>confirmed&&enabled(),
    handoff:()=>enabled()?measurement:undefined,
    client:()=>enabled()&&client&&visible()?{key:measurement.key,client}:undefined};
  async function start(entry,restored){
    if(!visible()||stopped||measurement)return;
    const key=control.open(restored);
    if(!key)return;
    measurement={key,entry,version:familyDirectVersion,edition};
    const saved=await post('started');
    if(!enabled())return;
    if(!saved){stop();return;}
    confirmed=true;mount();flush();
  }
  const continued=window.familyResumeQuiz;
  if(continued){
    const previous=continued.measurement;
    if(edition && previous?.version===familyDirectVersion && previous.key && previous.edition===edition &&
      ['nav','hero','example','bottom'].includes(previous.entry))void start(previous.entry,previous.key);
    return;
  }
  // Only a tagged campaign entrance qualifies. No tag on load, direct visits or payment returns.
  // Start is a measurement event, separate from the optional public recorder.
  if(!edition)return;
  document.addEventListener('click',e=>{
    const button=e.target.closest?.('button[data-start-quiz]');
    if(!button||button.disabled||!e.isTrusted||!visible()||stopped||control.blocked())return;
    const bounds=button.getBoundingClientRect();
    if(!bounds.width||!bounds.height||bounds.bottom<=0||bounds.top>=innerHeight||bounds.right<=0||bounds.left>=innerWidth||getComputedStyle(button).visibility!=='visible')return;
    const entry=button.closest('header')?'nav':button.closest('.hero')?'hero':button.closest('.demo')?'bottom':'example';
    if(!measurement)void start(entry);
    track('quiz');
  },true);
})();
