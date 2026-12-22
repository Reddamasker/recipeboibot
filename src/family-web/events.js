// An anonymous tab has at most one record per action, independent of optional advertising.
// Do not persist the form, URL, payment reference or Telegram identity here.
(() => {
  'use strict';
  if (!/^https?:$/.test(location.protocol) || !globalThis.crypto?.randomUUID) return;
  if(window.__miniLaunch || /bot\b|crawler|spider|preview/i.test(globalThis.navigator?.userAgent||''))return;
  try { if(Number(localStorage.getItem('recipe-landing-internal-until'))>Date.now())return; }catch{}
  const key='family-web-events-v1', actions=['view','quiz','calculated','checkout','waiting','redirect','cancel','error',
    'notice_shown','notice_declined','notice_saved','notice_failed','prices_error','menu_conflict','menu_error','unpriced','store_error','checkout_error','status_error'];
  const query=new URLSearchParams(location.search);
  const returning=query.has('return') || query.has('failed');
  const edition=typeof familyEdition==='function' && location.origin==='https://dishfinder.ru' &&
    window.top===window.self ? familyEdition(query) : undefined;
  const reload=!!window.familyResumeQuiz||performance.getEntriesByType?.('navigation')?.[0]?.type==='reload';
  const visible=()=>document.visibilityState==='visible';
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  let prior;
  try { prior=JSON.parse(sessionStorage.getItem(key)); } catch {}
  const resume=!window.familyAdvertising?.fresh && prior && (returning || (prior.edition===edition && (!edition || reload))) &&
    uuid.test(prior.visit) && Number.isSafeInteger(prior.time) &&
    Date.now()>=prior.time && Date.now()-prior.time<30*60*1000;
  const visit=resume ? prior.visit : crypto.randomUUID();
  // A random UUID digit keeps the split stable on reload without a new identifier.
  if(typeof familyPageMode!=='undefined'&&familyPageMode==='live'&&!returning&&!window.familyResumeQuiz&&
      location.origin==='https://dishfinder.ru'&&window.top===window.self){
    try { window.FamilyComparison?.setupHero?.(parseInt(visit[0],16)>=8); } catch {}
  }
  try { if(typeof startFamilyDetails==='function')startFamilyDetails(visit,visible,resume&&prior.sent?.includes?.('quiz')); }catch{}
  // A separate receipt identifies only the first visible price in this visit.
  // Never send the quiz visit, ad click or checkout key with price signals.
  const priceLive=typeof familyPageMode!=='undefined'&&familyPageMode==='live'&&location.origin==='https://dishfinder.ru'&&window.top===window.self;
  const arms=window.familyPaywall?['shopping','calendar']:['month','week'];
  const validPrice=p=>p&&p.offerRub===200&&uuid.test(p.receipt)&&arms.includes(p.variant)&&['saving','single','flat','partial'].includes(p.scenario);
  let price=priceLive&&resume&&validPrice(prior.price)?prior.price:null;
  if(priceLive)actions.push('price_seen','price_intent',window.familyPaywall?'paywall_assignment_error':'price_assignment_error');
  const priceAction=a=>a==='price_seen'||a==='price_intent';
  // The checkout receives the same coarse label, never the anonymous visit ID.
  if(edition)window.familyLinkEdition=()=>visible()?edition:undefined;
  const sent=new Set(resume && Array.isArray(prior.sent) ? prior.sent.filter(n=>actions.includes(n)&&(!priceAction(n)||price)) : []);
  const queue=new Map();
  let elapsed=0, shown=visible()?performance.now():null, opened=null, dropped=0, resultPending=false;
  if(window.familyResumeQuiz)opened=Math.min(0,window.familyResumeQuiz.at-Date.now());
  const active=()=>elapsed+(shown===null?0:Math.max(0,performance.now()-shown));
  function save() {
    try { sessionStorage.setItem(key,JSON.stringify({visit,time:Date.now(),edition,price,sent:[...sent],pending:[...queue.values()]})); } catch {}
  }
  function send(entry) {
    const {action,duration,edition,at}=entry;
    deliverFamilySignal('events',at,(attempt,ago)=>{
      if(queue.get(action)!==entry)return;
      entry.attempt=attempt;
      if(attempt>1)save();
      const timing=attempt>1?{ago}:{};
      return priceAction(action)?
        {action,attempt,edition,receipt:price.receipt,offerRub:price.offerRub,variant:price.variant,scenario:price.scenario,...timing}:
        {visit,action,duration,attempt,dropped,edition,...timing};
    },ok=>{
      queue.delete(action);
      if(ok)sent.add(action);
      else dropped=Math.min(dropped+1,8);
      save();
    },entry.attempt);
  }
  function track(action) {
    if(!actions.includes(action)||sent.has(action)||queue.has(action)||!visible())return;
    if(priceAction(action)&&!price)return;
    if(!priceAction(action))try { window.familyFunnel?.track(action); } catch {}
    if(action==='quiz')opened=active();
    const duration=action==='calculated' && opened!==null ? Math.min(86400000,Math.max(0,Math.round(active()-opened))) : null;
    const entry={action,duration,attempt:1,edition,at:Date.now()};
    queue.set(action,entry);
    save();
    void send(entry);
  }
  if(priceLive){
    window.familyAssignedPrice=()=>price?.variant;
    window.familyPriceSeen=(variant,scenario,receipt=crypto.randomUUID())=>{
      if(!visible()||price)return;
      const next={receipt,offerRub:200,variant,scenario};
      if(!validPrice(next))return;
      price=next;
      track('price_seen');
    };
    window.familyPriceReceipt=()=>{
      if(!price||!visible())return;
      track('price_intent');
      return price.receipt;
    };
  }
  const view=()=>{if(!returning) track('view');};
  function checkResult() {
    if(!resultPending || !visible())return;
    const result=document.querySelector('#family-quiz[open] [data-family-result]');
    if(!result || !result.getClientRects().length)return;
    const rect=result.getBoundingClientRect(), style=getComputedStyle(result);
    if(rect.bottom<=0 || rect.top>=innerHeight || style.visibility!=='visible' || style.opacity==='0')return;
    resultPending=false;
    track('calculated');
  }
  window.familyTrack=action=>{
    if(action==='calculated') {
      resultPending=true;
      requestAnimationFrame(checkResult);
    } else {
      if(action==='cancel')resultPending=false;
      track(action);
    }
  };
  document.addEventListener('visibilitychange',()=>{
    elapsed=active();
    shown=visible()?performance.now():null;
    if(visible()){ view();checkResult(); }
  });
  document.addEventListener('scroll',checkResult,{capture:true,passive:true});
  document.addEventListener('click',e=>{
    if(e.isTrusted && e.target.closest?.('[data-start-quiz]'))track('quiz');
  },true);
  if(resume && Array.isArray(prior.pending))for(const old of prior.pending.slice(0,actions.length)){
    if(!old||(priceAction(old.action)&&!price)||!actions.includes(old.action)||sent.has(old.action)||queue.has(old.action))continue;
    const at=Number.isSafeInteger(old.at)?old.at:prior.time;
    if(at>Date.now()||Date.now()-at>600000)continue;
    const entry={action:old.action,duration:Number.isSafeInteger(old.duration)?old.duration:null,at,
      attempt:Number.isSafeInteger(old.attempt)&&old.attempt>0?old.attempt+1:2,
      edition:['budget','list','campaign'].includes(old.edition)?old.edition:undefined};
    queue.set(entry.action,entry);
    void send(entry);
  }
  try {
    window.familyAdvertising?.start(visit);
    if(window.familyResumeQuiz)window.familyFunnel?.track('quiz');
  }catch{}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',view,{once:true});
  else view();
})();
