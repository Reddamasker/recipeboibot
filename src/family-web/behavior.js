// First-party diagnostics for the public page only. No DOM text, URL or pointer coordinates.
function observeFamilyLanding(push,flush,visible) {
  const params=new URLSearchParams(location.search);
  if(params.has('return')||params.has('failed')||window.top!==window.self)return;
  const sections=[['offer','.hero'],['comparison','#compare'],['questions','#faq'],['footer','footer']]
    .map(([code,selector])=>[code,document.querySelector(selector)]);
  if(sections.some(([,el])=>!el))return;
  const berry=sections[0][1].classList?.contains('berry-hero');
  if(berry)sections.push(...[['week','#week'],['dish','.berry-recipe'],['pantry','#pantry']]
    .map(([code,selector])=>[code,document.querySelector(selector)]).filter(([,el])=>el));
  const seen=new Set(), active=new Map();
  let tick=null,last=null,stopped=false,pending=false,count=0;
  const shown=()=>visible()&&!document.querySelector('dialog[open]');
  function emit(code,ms=0) {
    if(count>=42)return;
    count++;
    push(0,'landing',code,ms);
  }
  function mark(code){
    if(!seen.has(code)){seen.add(code);emit(code);}
  }
  function save() {
    for(const [section,ms] of active)if(ms>=1)emit('time_'+section,Math.min(86400000,Math.round(ms)));
    active.clear();
  }
  function update(pause=false) {
    if(stopped)return;
    const at=performance.now();
    if(tick!==null&&last)active.set(last,(active.get(last)||0)+Math.max(0,at-tick));
    tick=null;
    if(pause||!shown()){save();flush();return;}
    let area=0,focus=null;
    for(const [code,el] of sections){
      const r=el.getBoundingClientRect();
      const height=Math.min(innerHeight,r.bottom)-Math.max(0,r.top);
      if(height>=Math.min(100,r.height/2,innerHeight/4)&&height>0){
        mark('seen_'+code);
        if(berry&&code==='offer')mark('berry');
        const test=el.dataset?.shopTest;
        if(code==='offer'&&(test==='shop_picker'||test==='shop_control'))mark(test);
      }
      if(height>area){area=height;focus=code;}
    }
    const depth=100*(scrollY+innerHeight)/Math.max(1,document.documentElement.scrollHeight);
    for(const n of [25,50,75,95])if(depth>=n)mark('depth_'+n);
    if(focus!==last&&last)save();
    last=focus;tick=at;
  }
  function schedule(){
    if(pending||stopped||!visible())return;
    pending=true;
    requestAnimationFrame(()=>{pending=false;update();});
  }
  function stop(){
    if(stopped)return;
    update(true);stopped=true;
    clearInterval(timer);
  }
  const timer=setInterval(()=>{
    if(stopped||!shown())return;
    update();save();flush();
    if(count>=30)clearInterval(timer);
  },15000);
  document.addEventListener('visibilitychange',()=>{if(!stopped)update(!visible());});
  window.addEventListener('pagehide',()=>update(true));
  window.addEventListener('pageshow',schedule);
  window.addEventListener('scroll',schedule,{passive:true});
  window.addEventListener('resize',schedule,{passive:true});
  document.addEventListener('click',e=>{
    if(stopped||!e.isTrusted||!shown())return;
    const el=e.target.closest('button,a,summary');
    if(!el)return;
    update();
    if(el.matches('[data-start-quiz]')){
      emit(el.closest('header')?'start_header':el.closest('.hero')?'start_offer':el.closest('.cta')?'start_bottom':'start_edit');
      stop();return;
    }
    if(el.matches('#resume-order')){stop();return;}
    save();
    if(berry){
      if(el.matches('[data-berry-day]'))mark('berry_day');
      if(el.matches('[data-meal]'))mark('berry_recipe');
      if(el.matches('[data-pack]'))mark('berry_stock');
      if(el.matches('[data-portion]'))mark('berry_portions');
      if(el.matches('.berry-list summary')&&!el.parentElement.open){mark('berry_list');return;}
      if(el.matches('.berry-list summary'))return;
    }
    if(el.matches('a[href="#compare"]'))emit('compare');
    if(el.matches('a[href="#faq"]'))emit('faq');
    if(el.matches('a[href="#top"]'))emit('top');
    if(el.matches('a[href="/family-menu/terms"]'))emit('terms');
    if(el.matches('a[href^="/privacy.html"]'))emit('privacy');
    if(el.matches('summary')&&!el.parentElement.open){
      const detail=el.parentElement;
      if(detail.closest('#faq')){
        const i=[...document.querySelectorAll('#faq details')].indexOf(detail);
        if(i>=0&&i<6)emit('faq_'+i);
      }else if(detail.closest('#result')){
        emit(detail.hasAttribute('data-month')?'month':detail.hasAttribute('data-products')?'products':'stores');
      }
    }
  },true);
  window.stopFamilyLanding=stop;
  window.familyLandingDiagnostic=code=>{if(!stopped&&shown())mark(code);};
  update();
}
