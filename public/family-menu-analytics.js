// Use the existing bounded queue and visibility predicate. A single rendered
// result can complete both a plan and a generation attempt.
(() => {
  const kinds = new Set(['prices', 'setup', 'plan', 'generate', 'swap', 'groceries', 'check', 'offer', 'recipe', 'budget', 'instructions', 'profile', 'save', 'source_mine','source_mix','source_new','lookup','market','market_empty','estimate','checkout']);
  const waiting = new Map();
  function send(flow, outcome) {
    try {
      const row = { flowId: flow.id, kind: 'family_' + flow.kind, outcome };
      if (flow.menu) row.menu=flow.menu;
      if (outcome !== 'started') row.durationMs = Math.max(0, Math.min(86400000, Date.now() - flow.time));
      window.RecipeAnalytics?.event('workspace_interaction', 'other', row);
    } catch { /* The planner remains usable if analytics is unavailable. */ }
  }
  function start(kind, menu) {
    if (!kinds.has(kind) || !globalThis.crypto?.randomUUID) return null;
    const flow = {kind, menu, id: crypto.randomUUID(), time: Date.now(), done: false};
    send(flow, 'started');
    return flow;
  }
  function end(flow, outcome) {
    if (!flow || flow.done || !['visible', 'cancelled', 'error'].includes(outcome)) return;
    flow.done = true;
    waiting.delete(flow);
    send(flow, outcome);
  }
  function check() {
    for (const [flow, element] of waiting) {
      if (!element.isConnected || Date.now() - flow.time > 86400000) waiting.delete(flow);
      else if (window.RecipeAnalytics?.visible(element)) end(flow, 'visible');
    }
  }
  function visible(flow, element) {
    if (!flow || flow.done || !element) return;
    waiting.set(flow, element);
    requestAnimationFrame(check);
  }
  for (const event of ['scroll', 'resize', 'pageshow', 'transitionend', 'animationend', 'visibilitychange']) {
    window.addEventListener(event, check, {capture: true, passive: true});
  }
  // Re-rendering a checkmark must not count as another visit. Only mark an
  // exposed day once per week view, including scroll and restored tabs.
  function watch(main,week,deliveryMarker){
    let panel,seen=new Set(),pending=null,frame,hiddenAt,closed=false;
    const emit=(view,fields={})=>{
      try{window.RecipeAnalytics?.event('menu_observation','other',{menu:{week,view,...fields},
        ...(view==='week'&&deliveryMarker?{deliveryMarker}:{})});}catch{}
    };
    function scan(){
      frame=null;
      if(closed||!main.isConnected||document.visibilityState!=='visible')return;
      const visible=el=>window.RecipeAnalytics?.visible(el);
      if(!visible(main))return;
      if(pending){emit(pending.view,pending.fields);pending=null;}
      if(panel==='week'){
        if(!seen.has('week')&&(!deliveryMarker||Array.from(main.querySelectorAll('.fm-dish')).some(visible))){
          seen.add('week');emit('week');
        }
        for(const group of main.querySelectorAll('.fm-day-group[data-group]')){
          const day=Number(group.dataset.group);
          if(!seen.has(day)&&visible(group)){
            seen.add(day);emit('day',{day});
          }
        }
      }
    }
    function schedule(){if(!closed&&!frame)frame=requestAnimationFrame(scan);}
    function visibility(){
      if(document.hidden){hiddenAt=Date.now();return;}
      if(hiddenAt&&Date.now()-hiddenAt>=30000&&panel){
        pending={view:'resume',fields:{panel}};seen.clear();
      }
      hiddenAt=null;schedule();
    }
    const events=['scroll','resize','pageshow','transitionend','animationend'];
    for(const name of events)window.addEventListener(name,schedule,{capture:true,passive:true});
    document.addEventListener('visibilitychange',visibility);
    return {
      draw(page,trip){
        if(panel!==page){panel=page;seen.clear();pending=null;}
        if(page==='groceries'&&!seen.has(trip)){seen.clear();seen.add(trip);pending={view:'trip',fields:{trip}};}
        schedule();
      },
      action(view){pending={view};schedule();},
      stop(){
        closed=true;
        for(const name of events)window.removeEventListener(name,schedule,true);
        document.removeEventListener('visibilitychange',visibility);
      }
    };
  }
  window.FamilyMenuAnalytics = Object.freeze({start, visible, end, watch});
})();
