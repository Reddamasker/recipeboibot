function jobCard(job) {
  const failed=['failed','interrupted'].includes(job.status);
  let status=failed?'Не удалось':job.status==='queued'?'В очереди':'Обрабатывается';
  if(job.status==='retry_wait')status='Следующая попытка после '+new Date(job.nextAttemptAt).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
  const action=(name,label)=>`<button type="button" class="r-plain" data-import-action="${name}" data-job="${esc(job.id)}" data-revision="${job.revision}">${label}</button>`;
  return `<article class="r-job"><strong>${esc(job.label || 'Источник')} · ${esc(job.id.slice(0,8))}</strong><div>${esc(status)}${failed && !job.canRetry?' · Исходник недоступен':''}</div>${failed?(job.canRetry?action('retry','Повторить')+' ':'')+action('remove','Убрать'):''}</article>`;
}
let libraryJobTimer, libraryJobGeneration=0;
export function watchLibraryJobs(redraw) {
  for(const holder of root.querySelectorAll('[data-job-holder]')) {
    const job=state.jobs.find(row=>row.id===holder.dataset.jobHolder);
    if(job)holder.outerHTML=jobCard(job);
  }
  clearTimeout(libraryJobTimer);
  const generation=++libraryJobGeneration;
  const interval=state.jobs.some(job=>!['failed','interrupted'].includes(job.status))?3000:15000;
  const poll=async()=>{
    if(generation!==libraryJobGeneration || !root.querySelector('[data-import-jobs]'))return;
    if(!document.hidden && !root.querySelector('input:focus') && !document.querySelector('dialog[open]')) {
      try {
        const jobs=await api('/api/import-jobs',{cache:'no-store'});
        if(generation!==libraryJobGeneration || !root.querySelector('[data-import-jobs]') || document.hidden)return;
        if(JSON.stringify(state.jobs)!==JSON.stringify(jobs)) {
          const library=await readLibrary();
          if(generation!==libraryJobGeneration || !root.querySelector('[data-import-jobs]'))return;
          const previous=new Set(state.recipes.map(recipe=>recipe.id));
          const arrived=library.recipes.filter(recipe=>!previous.has(recipe.id));
          state.jobs=library.jobs;state.recipes=library.recipes;redraw(arrived);return;
        }
      } catch { /* Retry on the next visible poll. */ }
    }
    libraryJobTimer=setTimeout(poll,interval);
  };
  libraryJobTimer=setTimeout(poll,interval);
}
globalThis.document?.addEventListener?.('click',async event=>{
  const button=event.target.closest?.('[data-import-action]');
  if(!button || button.disabled)return;
  button.disabled=true;
  try {
    await api('/api/import-jobs/'+encodeURIComponent(button.dataset.job)+'/'+button.dataset.importAction,{method:'POST',body:JSON.stringify({revision:Number(button.dataset.revision)})});
    const library=await readLibrary();state.jobs=library.jobs;state.recipes=library.recipes;
    if(button.isConnected)await render();
  } catch {toast('Не удалось обновить задание. Попробуйте ещё раз.');}
  finally {button.disabled=false;}
});
