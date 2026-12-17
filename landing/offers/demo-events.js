// Injected into start() after the single deferred hit. Never send text, recipe IDs or choices.
  const seen = new Set();
  let elapsed=0, shown=performance.now();
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='visible') shown=performance.now();
    else elapsed+=Math.max(0,performance.now()-shown);
  });
  const demo=(action,event)=>{
    if(!event.isTrusted || disabled || !visible() || seen.has(action))return;
    seen.add(action);
    try{window.ym(id,'params',{recipe_offer:root.dataset.offer,offer_action:action,
      visible_ms:Math.min(86400000,Math.round(elapsed+performance.now()-shown))})}catch{}
  };
  root.querySelector('video')?.addEventListener('playing',event=>demo('video_play',event));
  root.querySelector('video')?.addEventListener('ended',event=>demo('video_end',event));
  root.querySelector('video')?.addEventListener('error',event=>demo('video_error',event));
  root.addEventListener('click',event=>{
    if(event.target.closest('[data-adjust]'))demo('portions',event);
    if(event.target.closest('[data-recipe]') && root.querySelector('#reader[open]'))demo('recipe_open',event);
    if(event.target.closest('.toggle-all'))demo('menu_change',event);
  });
  root.addEventListener('input',event=>{
    if(event.target.matches('.search input')&&event.target.value.trim())demo(root.querySelector('.dish:not([hidden])')?'search_match':'search_empty',event);
    if(event.target.matches('.day input'))demo('menu_change',event);
    if(event.target.matches('#groceries input'))demo('shopping_check',event);
  });
