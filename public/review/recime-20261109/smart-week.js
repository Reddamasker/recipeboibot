(() => {
  'use strict';

  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
  const paths = {
    calendar:'<path d="M4 5h16v7M4 5v15h8M4 9h16M8 3v4m8-4v4m1 6 1.4 3.1L22 18l-3.6 1.3L17 23l-1.4-3.7L12 18l3.6-1.9Z"/>',
    close:'<path d="m6 6 12 12M18 6 6 18"/>',
    redo:'<path d="M20 9a8 8 0 0 0-13.6-3L4 9m0-5v5h5m-5 6a8 8 0 0 0 13.6 3l2.4-3m0 5v-5h-5"/>',
    add:'<path d="M12 4v16M4 12h16"/>',
    dish:'<path d="M3 16h18M5 15a7 7 0 0 1 14 0M11 7h2M6 19h12"/>',
    check:'<path d="m5 12 4.5 4.5L19 7"/>'
  };
  const icon = name => `<svg class="sw-icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
  const dateLabel = (date, options) => new Date(date + 'T12:00:00Z').toLocaleDateString('ru-RU', {...options, timeZone:'UTC'});
  const recipeKey = recipe => recipe.recipeId ? `saved:${recipe.recipeId}` : `catalog:${recipe.catalogId}`;
  function safePhoto(url) {
    if (typeof url !== 'string' || !url.trim()) return '';
    try {
      const parsed = new URL(url, location.origin);
      return ['https:', 'http:'].includes(parsed.protocol) ? escape(parsed.href) : '';
    } catch { return ''; }
  }
  function makeDraft(preview, today) {
    if (!Number.isSafeInteger(preview?.version) || preview.days?.length !== 7 || !Array.isArray(preview.candidates)) {
      throw new Error('Не удалось прочитать план. Попробуй подобрать ещё раз.');
    }
    const candidates = preview.candidates;
    let next = 0;
    const days = preview.days.map(day => ({
      ...day, recipe: !day.occupied && day.date >= today && next < candidates.length ? candidates[next++] : null
    }));
    return {days, candidates, next, version:preview.version};
  }
  function nextChoice(draft) {
    const used = new Set(draft.days.filter(day => day.recipe).map(day => recipeKey(day.recipe)));
    for (let offset = 0; offset < draft.candidates.length; offset++) {
      const index = (draft.next + offset) % draft.candidates.length;
      const recipe = draft.candidates[index];
      if (!used.has(recipeKey(recipe))) {
        draft.next = (index + 1) % draft.candidates.length;
        return recipe;
      }
    }
    return null;
  }
  function redoDraft(draft) {
    const slots = draft.days.filter(day => day.recipe);
    if (!slots.length) return;
    const fresh = new Set(slots.map(day => recipeKey(day.recipe)));
    const extras = [];
    for (let offset = 0; offset < draft.candidates.length && extras.length < slots.length; offset++) {
      const candidate = draft.candidates[(draft.next + offset) % draft.candidates.length];
      if (!fresh.has(recipeKey(candidate))) extras.push(candidate);
    }
    // Rotate the previous dishes when there are fewer alternatives than selected days.
    const previous = slots.map(day => day.recipe);
    const shift = extras.length ? 0 : 1;
    const replacements = [...extras, ...previous.slice(shift), ...previous.slice(0, shift)];
    slots.forEach((day, index) => { day.recipe = replacements[index]; });
    draft.next = (draft.candidates.indexOf(replacements[0]) + 1) % draft.candidates.length;
  }
  function entriesFor(draft) {
    return draft.days.filter(day => day.recipe).map(({date, recipe}) => ({
      date, meal:'dinner', ...(recipe.recipeId ? {recipeId:recipe.recipeId} : {catalogId:recipe.catalogId}), servings:recipe.servings || null
    }));
  }

  function open(options) {
    const dialog = document.createElement('dialog');
    dialog.className = 'smart-week';
    dialog.dataset.wsDialog = 'smart-week';
    const titleId = 'smart-week-' + crypto.randomUUID();
    dialog.setAttribute('aria-labelledby', titleId);
    const opener = document.activeElement;
    const weekLabel = 'Неделя с ' + dateLabel(options.weekStart, {day:'numeric', month:'long'});
    let stage = 'loading', draft = null, busy = false, uncertain = false, conflict = false, status = '';
    let savedCount = 0, savedAt = 0, prompt = null, controller = null;
    const button = (action, label, style, contents, disabled = false) =>
      `<button type="button" class="${style}" data-smart="${action}" aria-label="${escape(label)}" ${disabled?'disabled':''}>${contents}</button>`;
    function dayCard(day, index, available) {
      const label = dateLabel(day.date, {day:'numeric', month:'long'});
      const heading = `<h3><span>${escape(dateLabel(day.date, {weekday:'long'}))}</span> <small>${escape(label)}</small></h3>`;
      let body;
      if (day.occupied) {
        body = `<div class="sw-occupied">${icon('check')}<div><small>Уже в меню</small><strong>${escape(day.existingTitle || 'Ужин запланирован')}</strong></div></div>`;
      } else if (day.recipe) {
        const recipe = day.recipe;
        const photo = safePhoto(recipe.thumbnailUrl);
        const info = [];
        if (recipe.minutes > 0) info.push(`${escape(recipe.minutes)} мин`);
        if (recipe.servings > 0) info.push(escape(options.servingsLabel(recipe.servings)));
        body = `<div class="sw-card"><div class="sw-card-top"><span class="sw-photo">${photo?`<img src="${photo}" alt="" loading="lazy" referrerpolicy="no-referrer">`:icon('dish')}</span><div><small>Ужин</small><strong>${escape(recipe.title)}</strong></div></div>
          <div class="sw-card-bottom"><span class="sw-meta">${info.join(' · ')}</span>${button('replace','Заменить блюдо на '+label,'sw-round',icon('redo'),!available)}${button('remove','Убрать блюдо на '+label,'sw-round',icon('close'))}</div></div>`;
      } else {
        body = `<div class="sw-free"><span>Ужин не запланирован</span>${button('add','Добавить ужин на '+label,'sw-add',icon('add')+'Добавить',!available)}</div>`;
      }
      return `<section class="sw-day" data-day="${index}">${heading}${body}</section>`;
    }
    function render(focus) {
      const scroll = dialog.querySelector('.sw-scroll')?.scrollTop || 0;
      const selected = draft?.days.filter(day => day.recipe).length || 0;
      let body = '', footer = '', title = 'Умный план на неделю';
      if (stage === 'loading') {
        body = `<div class="sw-state sw-loading" role="status"><img class="sw-food" src="/review/recime-20261109/smart-week-dish.jpg" alt=""><span class="sw-dots" aria-hidden="true"><i></i><i></i><i></i></span><p>Подбираем рецепты для тебя…</p></div>`;
      } else if (stage === 'error') {
        body = `<div class="sw-state" role="alert"><p>${escape(status)}</p>${button('load','Попробовать ещё раз','sw-secondary','Попробовать ещё раз')}</div>`;
      } else if (stage === 'saved') {
        title = 'Меню сохранено';
        body = `<div class="sw-state sw-saved"><img src="/review/recime-20261109/calendar.svg" alt=""><h3>${escape(options.countLabel(savedCount))} в меню</h3><p>Выбери блюда и ингредиенты для списка покупок.</p></div>`;
        footer = button('done','К меню','sw-secondary','К меню') + button('shopping','В покупки','sw-primary','В покупки');
      } else {
        const available = draft.candidates.length > selected;
        if (draft.days.every(day => day.occupied)) body += '<p class="sw-note">На каждый день уже запланирован ужин.</p>';
        else if (!draft.candidates.length) body += '<p class="sw-note">Подходящих рецептов для этой недели пока нет. Можно добавить блюдо вручную в меню.</p>';
        body += draft.days.map((day,index) => dayCard(day,index,available)).join('');
        if (conflict) footer = button('load','Обновить черновик','sw-primary','Обновить черновик');
        else {
          footer = button('redo','Подобрать заново','sw-secondary',icon('redo')+'Заново',!selected || draft.candidates.length < 2)
            + button('confirm',uncertain?'Повторить сохранение':'Подтвердить меню','sw-primary',busy?'Сохраняем…':uncertain?'Повторить сохранение':'Подтвердить',!selected);
        }
      }
      dialog.innerHTML = `<header class="sw-head">${button('close','Закрыть','sw-close',icon('close'),busy)}
        <span class="sw-mark">${icon(stage==='saved'?'check':'calendar')}</span><h2 id="${titleId}" tabindex="-1">${title}</h2>${stage==='loading'?'':`<p>${escape(weekLabel)}</p>`}</header>
        <div class="sw-scroll" aria-busy="${stage==='loading'||busy}">${body}</div>
        ${stage==='draft'&&status?`<p class="sw-notice" role="alert" tabindex="-1">${escape(status)}</p>`:''}
        ${footer?`<footer class="sw-footer">${footer}</footer>`:''}`;
      for (const control of dialog.querySelectorAll('button')) {
        const action = control.dataset.smart;
        if (busy || (uncertain && !['close','confirm'].includes(action)) || (conflict && !['close','load'].includes(action))) control.disabled = true;
      }
      dialog.querySelector('.sw-scroll').scrollTop = scroll;
      if (focus) dialog.querySelector(focus)?.focus({preventScroll:true});
    }
    async function load() {
      if (controller) controller.abort();
      controller = new AbortController();
      const current = controller;
      const timer = setTimeout(() => current.abort(), 15000);
      stage = 'loading'; status = ''; uncertain = false; conflict = false;
      render('#'+titleId);
      prompt = options.start('smart_plan_preview');
      const visit = prompt;
      try {
        const result = await options.load(current.signal);
        if (!dialog.open || controller !== current) return;
        draft = makeDraft(result, options.today);
        stage = 'draft';
        options.ready();
        render('#'+titleId);
        options.finish(visit,'visible',dialog.querySelector('.sw-scroll'));
      } catch (error) {
        if (!dialog.open || controller !== current) return;
        stage = 'error';
        status = error.message || 'Не удалось подобрать блюда. Проверь подключение.';
        render('[data-smart="load"]');
        options.finish(visit,'error');
      } finally {
        clearTimeout(timer);
        if (!dialog.open && visit.pending) options.finish(visit,'cancelled');
        if (prompt === visit) prompt = null;
      }
    }
    async function save() {
      if (busy) return;
      const entries = entriesFor(draft);
      if (!entries.length) return;
      busy = true; status = ''; render();
      try {
        await options.save(entries, draft.version);
        stage = 'saved'; savedCount = entries.length; savedAt = performance.now();
        busy = false; render('#'+titleId);
        options.savedVisible(dialog.querySelector('#'+titleId));
      } catch (error) {
        uncertain = Boolean(error.uncertain); conflict = error.status === 409;
        status = conflict ? 'Данные изменились. Обнови черновик и проверь блюда ещё раз.' : error.message || 'Не удалось сохранить меню. Повтори попытку.';
        busy = false; render('.sw-notice');
      }
    }
    dialog.addEventListener('click', event => {
      const control = event.target.closest('button');
      if (!control || !dialog.contains(control) || control.disabled) return;
      const action = control.dataset.smart;
      // WebKit can deliver the second tap on Confirm to a new footer button in the same position.
      if (stage === 'saved' && ['done','shopping'].includes(action) && event.detail > 0 && performance.now() - savedAt < 360) return;
      if (action === 'close' || action === 'done') return dialog.close();
      if (action === 'load') return void load();
      if (action === 'shopping') { dialog.close(); options.shopping(); return; }
      if (action === 'confirm') return void save();
      if (!draft || busy || conflict || uncertain) return;
      const visit = options.start('smart_plan_'+action);
      const index = control.closest('[data-day]')?.dataset.day;
      const day = draft.days[index];
      if (action === 'redo') redoDraft(draft);
      if (day && action === 'remove') day.recipe = null;
      if (day && ['add','replace'].includes(action)) day.recipe = nextChoice(draft) || day.recipe;
      status = '';
      const row = index === undefined ? '' : `[data-day="${index}"] `;
      const next = action === 'remove' ? 'add' : action === 'add' ? 'remove' : action;
      render(row+`[data-smart="${next}"]`);
      options.finish(visit,'visible',dialog.querySelector(row.trim() || '.sw-scroll'));
    });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => {
      controller?.abort();
      if (prompt?.pending) options.finish(prompt,'cancelled');
      dialog.remove(); options.closed();
      if (opener?.isConnected && !document.querySelector('dialog[open]')) opener.focus({preventScroll:true});
    }, {once:true});
    document.body.append(dialog);
    render(); dialog.showModal(); void load();
    return dialog;
  }
  window.SmartWeek = Object.freeze({open, makeDraft, nextChoice, redoDraft, entriesFor});
})();
