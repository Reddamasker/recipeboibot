(() => {
  if (Date.now() >= Date.parse('2027-04-01T00:00:00+03:00')) return;
  const query = new URLSearchParams(location.search);
  if (!['/', '/index.html'].includes(location.pathname) || location.hash || window.top !== window.self ||
      query.get('campaign') !== 'ya-product-landing-202611' ||
      (query.has('campaign_id') && query.get('campaign_id') !== '716018649') ||
      query.has('view') || query.has('recipe') || window.__miniLaunch || window.Telegram?.WebApp?.initData ||
      /bot\b|crawler|spider|preview/i.test(navigator.userAgent)) return;
  let browser;
  try {
    if (Number(localStorage.getItem('recipe-landing-internal-until')) > Date.now()) return;
    const key = 'dishfinder-hero-20261130-v1';
    browser = localStorage.getItem(key);
    if (!/^[0-9a-f]{32}$/.test(browser || '')) {
      browser = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(key, browser);
      browser = localStorage.getItem(key);
    }
  } catch { return; }
  if (!/^[0-9a-f]{32}$/.test(browser || '')) return;
  const variant = parseInt(browser[0], 16) < 8 ? 'A' : 'B';
  const title = document.getElementById('lp-title');
  if (variant === 'B') {
    title.className = 'lp-title-long';
    title.firstChild.textContent = 'Тот самый рецепт — под рукой,';
    title.querySelector('span').textContent = 'когда пора готовить';
    title.nextElementSibling.textContent = 'Перешли боту ссылку на ролик, фото или сообщение с рецептом. Потом найди блюдо по названию и открой карточку с ингредиентами и шагами.';
  }
  window.recipeHeroExperiment = { variant, observe(visitId) {
    let visible = false, sent = false;
    const send = async (kind) => {
      const headers = { 'X-Hero-Exposure': [kind, variant, browser, visitId].join('/') };
      for (const delay of [0, 1000, 4000]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        try {
          const result = await fetch('/_measure/hero-v1', { method:'POST', credentials:'omit', referrerPolicy:'no-referrer', headers, keepalive:true, signal:AbortSignal.timeout(4000) });
          if (result.status < 500) return;
        } catch {}
      }
    };
    const record = () => {
      if (sent || !visible || document.visibilityState !== 'visible' || window.__miniLaunch) return;
      sent = true;
      observer.disconnect();
      document.removeEventListener('visibilitychange', record);
      void send('view');
    };
    const clicked = new Set();
    document.getElementById('landing').addEventListener('click', event => {
      const platform = event.target.closest('a[data-landing-platform]')?.dataset.landingPlatform;
      if (!sent || !event.isTrusted || document.visibilityState !== 'visible' || !['telegram','max'].includes(platform) || clicked.has(platform)) return;
      clicked.add(platform);
      void send(platform);
    }, { capture:true });
    const observer = new IntersectionObserver(entries => { visible = entries.some(e => e.isIntersecting); record(); });
    document.addEventListener('visibilitychange', record);
    observer.observe(title);
  } };
})();
