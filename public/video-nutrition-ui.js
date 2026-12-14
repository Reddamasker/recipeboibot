(() => {
  'use strict';
  function watchNutrition(element, recipe, load, show, pause, report) {
    let timer, polls=0, errors=0, disposed=false, checking=false;
    const schedule=()=>{
      clearTimeout(timer);
      if (disposed || !element.isConnected || document.hidden || recipe.nutritionState!=='pending') return;
      if (polls>=60 || errors>=3) { pause();return; }
      timer=setTimeout(()=>check(false),Math.min(8000,1500+polls*500));
    };
    async function check(retry) {
      if (checking || disposed || !element.isConnected || document.hidden) return;
      checking=true;
      try {
        const value=await load(retry);
        if (!disposed && element.isConnected) show(value);
        errors=0;
      } catch {
        errors++;
        if (retry && !disposed) report('Не удалось отправить запрос. Попробуйте ещё раз.');
      } finally { checking=false;polls++;schedule(); }
    }
    const resume=retry=>{polls=0;errors=0;return check(retry);};
    document.addEventListener('visibilitychange',schedule);
    schedule();
    return { retry:()=>resume(true),refresh:()=>resume(false),dispose:()=>{
      disposed=true;clearTimeout(timer);document.removeEventListener('visibilitychange',schedule);
    }};
  }

  function observeNutrition(element,recipe,load,shared) {
    if (!['pending','failed'].includes(recipe.nutritionState)) return;
    const stat=element.querySelector('.detail-nutrition');
    const pulse=recipe.nutrition || matchMedia('(prefers-reduced-motion: reduce)').matches ? null :
      stat.animate?.([{opacity:1},{opacity:.65},{opacity:1}],{duration:1800,iterations:Infinity});
    const action=(text,handler)=>{
      const button=document.createElement('button');button.type='button';button.textContent=text;
      button.onclick=handler;stat.append(button);
    };
    const show=value=>{
      Object.assign(recipe,value);
      if (recipe.nutrition) {
        const preview=document.createElement('div');preview.innerHTML=window.RecipeDetail.render(recipe);
        stat.replaceChildren(...preview.querySelector('.detail-nutrition').childNodes);
        if (!shared && recipe.nutritionRetryAvailable) action('Повторить расчёт',watch.retry);
        if (!element.querySelector('.nutrition-note')) {
          const note=preview.querySelector('.nutrition-note');if (note) stat.parentElement.after(note);
        }
      } else {
        stat.textContent=recipe.nutritionState==='pending'?'Считаем КБЖУ на порцию…':'Не удалось рассчитать КБЖУ.';

        if (!shared && recipe.nutritionRetryAvailable) action('Повторить расчёт',watch.retry);
      }
      if (recipe.nutrition || recipe.nutritionState!=='pending') pulse?.cancel();
      else pulse?.play();
      if (value.ingredients) element.querySelector('[data-recipe-ingredients]').innerHTML=window.RecipeDetail.ingredients(recipe);
    };
    const watch=watchNutrition(element,recipe,load,show,()=>{
      stat.textContent='';action('Проверить готовность',watch.refresh);
    },message=>{stat.prepend(document.createTextNode(message+' '));});
    show(recipe);
    const previous=element.onDispose;element.onDispose=()=>{pulse?.cancel();watch.dispose();previous?.();};
  }

  function observeLegacy(el,recipe,shared,api,publicApi) {
    observeNutrition(el,recipe,retry=>shared
      ? publicApi('/api/shares/'+encodeURIComponent(location.pathname.split('/').at(-1)),{signal:AbortSignal.timeout(12000)})
      : api('/api/recipes/'+encodeURIComponent(recipe.id)+'/nutrition',{signal:AbortSignal.timeout(12000),...(retry?{method:'POST',body:'{}'}:{})}),shared);
  }
  window.VideoNutrition=Object.freeze({watchNutrition,observeNutrition,observeLegacy});
})();
