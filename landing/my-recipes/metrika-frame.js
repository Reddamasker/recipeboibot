// The Yandex map embeds the public page with _ym_debug=1. It needs the tag
// to communicate with its frame, but this view must never create a new visit.
(() => {
  if (location.pathname !== '/my-recipes/' || location.hash || window.__miniLaunch ||
      window.Telegram?.WebApp?.initData || window.__landingMetrikaStarted) return;
  const parents = ['https://metrika.yandex.ru', 'https://metrica.yandex.com',
    'https://metrika.yandex.by', 'https://metrica.yandex.com.tr'];
  let parentOrigin = location.ancestorOrigins?.[0];
  if (!parentOrigin && document.referrer) {
    try { parentOrigin = new URL(document.referrer).origin; } catch { return; }
  }
  const params = new URLSearchParams(location.search);
  if (!parents.includes(parentOrigin) || !['1', '2'].includes(params.get('_ym_debug'))) return;
  const allowed = new Set(['_ym_debug','_ym_lang','campaign','utm_source','utm_medium','utm_campaign',
    'utm_content','utm_term','campaign_id','adgroup_id','phrase_id','device','yclid']);
  if ([...params].some(([key,value]) => !allowed.has(key) || value.length > 200)) return;
  const id = Number(document.querySelector('meta[name="yandex-metrika-counter"]')?.content);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  window.__landingMetrikaStarted = true;
  window.ym ||= function(...args) { (window.ym.a ||= []).push(args); };
  window.ym.l ||= Date.now();
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://mc.yandex.ru/metrika/tag.js?id=${id}`;
  document.head.append(script);
  // Metrika checks clickmap in this frame, even when the ordinary page is
  // already recording clicks. Keep the report deferred and never send a hit.
  window.ym(id, 'init', { defer:true, webvisor:false, clickmap:true, trackLinks:false,
    accurateTrackBounce:false, disableYtm:true, sendTitle:false });
})();
