(() => {
  const picker = document.getElementById('lp-messenger-picker');
  if (!picker?.showModal) return; // Without JS or dialog support, #start has both bot links.
  const panel = picker.querySelector('.picker');
  const general = picker.querySelector('.general-choice');
  const catalog = picker.querySelector('.catalog-choice');
  const choice = picker.querySelector('.recipe-choice');
  const status = choice.querySelector('.handoff-status');
  const fallback = choice.querySelector('.continue');
  const platforms = choice.querySelectorAll('button[data-landing-platform]');
  const source = new URLSearchParams(location.search).get('campaign');
  const campaign = /^[a-z0-9][a-z0-9_-]{0,39}$/.test(source || '') ? source : null;
  let recipeId = null, pending = null, context;

  function record(event, extra = {}) {
    if (!context || document.visibilityState !== 'visible') return;
    try {
      window.RecipeAnalytics?.event(event, 'catalog', {
        journey: 'recipe-first-v1', flowId: context.flowId,
        ...(campaign ? {campaign} : {}), ...extra
      });
    } catch { /* An unavailable tracker must not block the recipe. */ }
  }

  function cancelRequest() {
    pending?.abort();
    pending = null;
    platforms.forEach(button => { button.disabled = false; });
  }

  function setMessage(message, error = false) {
    status.classList.toggle('error', error);
    status.textContent = message;
  }

  function openPicker(link) {
    cancelRequest();
    recipeId = link.dataset.recipe || null;
    const showCatalog = link.dataset.messengerPicker === 'catalog';
    general.hidden = Boolean(recipeId) || showCatalog;
    catalog.hidden = !showCatalog;
    choice.hidden = !recipeId;
    panel.classList.toggle('is-recipe', Boolean(recipeId));
    picker.setAttribute('aria-labelledby', recipeId ? 'chosen-title chosen-name' : showCatalog ? 'catalog-title' : 'picker-title');
    if (recipeId) {
      choice.querySelector('.chosen-photo').src = link.querySelector('img').src;
      choice.querySelector('#chosen-name').textContent = link.querySelector('.recipe-title, h3').textContent;
      fallback.hidden = true;
      fallback.removeAttribute('href');
      setMessage('В боте нажми «Начать», чтобы сохранить рецепт.');
    }
    picker.showModal();
    picker.scrollTop = 0;
    if (recipeId) {
      document.dispatchEvent(new Event('recipe-picker-open'));
      context ||= {
        flowId: window.recipeLandingVisitId || crypto.randomUUID(),
        sessionId: window.RecipeAnalytics?.sessionId || crypto.randomUUID(),
        ...(campaign ? {campaign} : {})
      };
      record('catalog_save_intent');
    }
  }

  for (const link of document.querySelectorAll('[data-messenger-picker], [data-recipe]')) {
    link.setAttribute('aria-haspopup', 'dialog');
    link.setAttribute('aria-controls', picker.id);
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) return;
      if (document.visibilityState !== 'visible') return;
      event.preventDefault();
      if (!picker.open) openPicker(link);
    });
  }
  picker.addEventListener('click', event => {
    if (event.target === picker) picker.close();
  });
  picker.addEventListener('close', () => {
    if (!picker.open) {
      cancelRequest();
      recipeId = null;
    }
  });
  window.addEventListener('pagehide', cancelRequest);

  for (const button of platforms) button.addEventListener('click', async event => {
    if (!event.isTrusted || !picker.open || !recipeId || pending || document.visibilityState !== 'visible') return;
    const platform = button.dataset.landingPlatform;
    const request = new AbortController();
    const active = () => pending === request && picker.open && document.visibilityState === 'visible';
    const started = performance.now();
    const elapsed = () => Math.min(86400000, Math.round(performance.now() - started));
    pending = request;
    platforms.forEach(item => { item.disabled = true; });
    fallback.hidden = true;
    setMessage('Готовим ссылку на рецепт…');
    record('catalog_platform_selected', {platform});
    const timeout = setTimeout(() => request.abort(), 12000);
    try {
      const response = await fetch('/api/catalog-handoff', {
        method: 'POST', credentials: 'omit', signal: request.signal,
        headers: {'content-type':'application/json', 'x-catalog-request':'1'},
        body: JSON.stringify({...context, recipeId, platform, visible:true})
      });
      if (!response.ok) throw new Error('http');
      const result = await response.json();
      const bot = platform === 'telegram' ? 'https://t.me/Recipeboibot' : 'https://max.ru/id500912857935_bot';
      const url = new URL(result.url);
      const token = url.searchParams.get('start');
      if (result.flowId !== context.flowId || !/^ch_m_[A-Za-z0-9_-]{24}$/.test(token || '') ||
          url.href !== bot + '?start=' + token) throw new Error('invalid');
      if (!active()) return;
      record('catalog_handoff_ready', {platform, durationMs:elapsed()});
      fallback.href = url.href;
      fallback.textContent = platform === 'telegram' ? 'Открыть Telegram' : 'Открыть MAX';
      fallback.hidden = false;
      setMessage('Если бот не открылся, перейди по ссылке и нажми «Начать».');
      try { window.RecipeAnalytics?.flushBeforeNavigate(); } catch {}
      location.assign(url.href);
    } catch (error) {
      if (!active()) return;
      const code = request.signal.aborted ? 'timeout' : error.message === 'http' ? 'http' : 'network';
      record('catalog_handoff_error', {platform, code, durationMs:elapsed()});
      setMessage('Не получилось открыть бота. Проверь связь и выбери мессенджер ещё раз.', true);
    } finally {
      clearTimeout(timeout);
      if (pending === request) {
        pending = null;
        platforms.forEach(item => { item.disabled = false; });
        if (document.visibilityState !== 'visible') setMessage('Выбери мессенджер ещё раз, чтобы получить рецепт.');
      }
    }
  });
})();
