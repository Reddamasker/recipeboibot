(() => {
  'use strict';
  // One presentation for Mini App, shared links and the public catalogue.
  // Recipe data is escaped here; slots contain only HTML built by our callers.
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const number = value => Number.isFinite(value) ? new Intl.NumberFormat('ru', { maximumFractionDigits: 1 }).format(value) : '—';
  const imageUrl = value => /^https:\/\//i.test(value || '') || /^\/(?:recipe|dinner|suggestion)-images\/[0-9a-f-]{36}$/i.test(value || '') || /^\/shared-recipe-images\/[A-Za-z0-9_-]{32}$/.test(value || '') || /^\/assets\/dinner\/[a-z0-9-]+\.jpg$/i.test(value || '') ? escape(value) : '';

  function ingredients(recipe) {
    return (recipe.ingredients || []).map(item => {
      const quantity = Number.isFinite(item.quantity) ? number(item.quantity) : item.quantity;
      const amount = [quantity, item.unit].filter(value => value != null && value !== '').join(' ');
      const unspecified = /(?:^|\s)по\s+вкусу(?:\s|[.,;:]|$)/iu.test([item.raw, item.comment].filter(Boolean).join(' ')) ? 'по вкусу' : 'количество не указано';
      const name = `<span class="ingredient-name"><strong>${escape(item.name || item.raw)}</strong>${item.comment ? `<small>${escape(item.comment)}</small>` : ''}</span>`;
      return `<div class="ingredient-row">${name}${amount ? `<span class="ingredient-amount">${escape(amount)}</span>` : `<span class="amount-empty">${unspecified}</span>`}</div>`;
    }).join('') || '<p class="detail-empty">Ингредиенты не извлечены</p>';
  }

  const back = () => '<button class="detail-back" type="button" data-close aria-label="Назад"><span aria-hidden="true">←</span> Назад</button>';
  const actions = recipe => `<div class="detail-actions"><button class="secondary share-button" type="button" id="share">Поделиться</button><button class="primary accent" type="button" id="cook" ${recipe.steps?.length ? '' : 'disabled'}>Начать готовить</button></div>`;
  function render(recipe, { slots = {}, imagePending = false, interactiveTags = false, warningLabel = 'Автоматическое извлечение' } = {}) {
    const r = recipe, image = imageUrl(r.thumbnailUrl), sourceUrl = /^https?:\/\//i.test(r.sourceUrl || '') ? escape(r.sourceUrl) : '';
    const sourceName = r.origin === 'generated' ? 'Создано в «Рецептах»' : r.sourceName || (sourceUrl ? 'Открыть источник' : 'Личный рецепт');
    const source = sourceUrl
      ? `<a class="source-chip" data-source-link href="${sourceUrl}" target="_blank" rel="noopener noreferrer" aria-label="Открыть источник: ${escape(sourceName)}"><span>${escape(sourceName)}</span><span class="source-chip-arrow" aria-hidden="true">↗</span></a>`
      : `<span class="source-chip source-chip-static"><span>${escape(sourceName)}</span></span>`;
    const n = r.nutrition;
    const nutrition = n ? `<div class="detail-stat detail-nutrition" aria-label="КБЖУ на порцию"><strong>${number(n.calories)} <small>ккал</small></strong><div class="detail-macros"><span>Б ${number(n.protein)}</span><span>Ж ${number(n.fat)}</span><span>У ${number(n.carbs)} <small>г</small></span></div></div>` : '<div class="detail-stat detail-nutrition"><span>Расчёт КБЖУ</span></div>';
    const minutes = Number.isFinite(r.totalMinutes) ? r.totalMinutes : [r.prepMinutes, r.cookMinutes].every(Number.isFinite) ? r.prepMinutes + r.cookMinutes : null;
    const stats = `${nutrition}<div class="detail-stat"><strong>${number(minutes)}</strong><span>${minutes === null ? 'полное время не указано' : 'минут'}</span></div><div class="detail-stat"><strong>${r.ingredients?.length || 0}</strong><span>ингредиентов</span></div>`;
    const nutritionNote = n ? `<details class="nutrition-note"><summary>${n.source === 'recipe' ? 'Из исходного рецепта' : 'Примерный расчёт'}</summary><p>Значения на одну порцию.${n.source === 'calculated' ? ' Рассчитано по ингредиентам, включая масло и соусы.' : ''}${n.assumptions?.length ? ' ' + n.assumptions.map(escape).join(' ') : ''}${n.servings && !r.servings ? ' Число порций для расчёта: ' + escape(n.servings) + '.' : ''}</p></details>` : '';
    const tags = (r.tags || []).map(tag => interactiveTags ? `<button class="recipe-tag" type="button" data-tag="${escape(tag)}">${escape(tag)}</button>` : `<span class="recipe-tag">${escape(tag)}</span>`).join('');
    const warnings = (r.warnings || []).map(item => `<li>${escape(item)}</li>`).join('');
    const steps = (r.steps || []).map((item, index) => `<div class="step-card"><span class="step-number">${index + 1}</span><p>${escape(typeof item === 'string' ? item : item.text)}</p></div>`).join('') || '<p class="detail-empty">Шаги не извлечены</p>';
    return `${slots.intro || ''}<article class="recipe-card"><div class="detail-media ${image ? 'has-preview' : imagePending ? 'pending-preview' : 'no-preview'}">${image ? `<img src="${image}" alt="${escape(r.title)}" referrerpolicy="no-referrer">` : imagePending ? '<div class="recipe-image-wait"><p>Готовлю изображение блюда…</p></div>' : ''}${slots.back ?? back()}<div class="detail-media-source">${source}</div></div>
      <div class="detail-content"><div class="detail-heading" data-recipe-section="header"><h1 id="recipe-title" tabindex="-1" data-modal-heading>${escape(r.title)}</h1><div class="detail-stats">${stats}</div>${nutritionNote}${r.description ? `<p class="detail-lead">${escape(r.description)}</p>` : ''}${tags ? `<div class="recipe-tags">${tags}</div>` : ''}</div>
      ${warnings ? `<details class="quality-card"><summary><span><b>Что стоит проверить</b><small>${escape(warningLabel)} · ${r.warnings.length}</small></span><span class="quality-toggle">＋</span></summary><ul>${warnings}</ul></details>` : ''}
      <section class="recipe-panel ingredients-panel" data-recipe-section="ingredients"><div class="recipe-panel-head"><div><span class="section-kicker">Список продуктов</span><h2>Ингредиенты</h2></div><span>${r.ingredients?.length || 0}</span></div><div class="ingredient-list" data-recipe-ingredients>${ingredients(r)}</div></section>
      <section class="recipe-panel steps-panel" data-recipe-section="steps"><div class="recipe-panel-head"><div><span class="section-kicker">По порядку</span><h2>Как готовить</h2></div><span>${r.steps?.length || 0}</span></div><div class="step-list">${steps}</div></section>
      ${r.notes ? `<section class="recipe-panel note-panel"><div class="recipe-panel-head"><div><span class="section-kicker">Личное</span><h2>Заметки</h2></div></div><p>${escape(r.notes)}</p></section>` : ''}</div>${slots.actions ?? actions(r)}</article>`;
  }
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
    const action=(text,handler)=>{
      const button=document.createElement('button');button.type='button';button.textContent=text;
      button.onclick=handler;stat.append(button);
    };
    const show=value=>{
      Object.assign(recipe,value);
      if (recipe.nutrition) {
        const preview=document.createElement('div');preview.innerHTML=render(recipe);
        stat.replaceChildren(...preview.querySelector('.detail-nutrition').childNodes);
        if (!shared && recipe.nutritionRetryAvailable) action('Повторить расчёт',watch.retry);
        if (!element.querySelector('.nutrition-note')) {
          const note=preview.querySelector('.nutrition-note');if (note) stat.parentElement.after(note);
        }
      } else {
        stat.textContent=recipe.nutritionState==='pending'?'Считаем КБЖУ на порцию…':'Не удалось рассчитать КБЖУ.';
        stat.classList.toggle('detail-nutrition-pending',recipe.nutritionState==='pending');
        if (!shared && recipe.nutritionRetryAvailable) action('Повторить расчёт',watch.retry);
      }
      if (recipe.nutrition) stat.classList.remove('detail-nutrition-pending');
      if (value.ingredients) element.querySelector('[data-recipe-ingredients]').innerHTML=ingredients(recipe);
    };
    const watch=watchNutrition(element,recipe,load,show,()=>{
      stat.textContent='';action('Проверить готовность',watch.refresh);
    },message=>{stat.prepend(document.createTextNode(message+' '));});
    show(recipe);
    const previous=element.onDispose;element.onDispose=()=>{watch.dispose();previous?.();};
  }

  globalThis.RecipeDetail = Object.freeze({ render, ingredients, escape, back, actions, watchNutrition, observeNutrition });
})();
