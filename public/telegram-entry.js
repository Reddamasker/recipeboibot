// Runs in the first part of the document, before the application bundle.
(() => {
  const loading = document.getElementById('telegram-entry');
  const retry = document.getElementById('telegram-entry-retry');
  const showRetry = () => {
    if (!loading.isConnected || window.__miniLoadingData) return;
    loading.querySelector('p').textContent = 'Не удалось загрузить рецепты.';
    retry.hidden = false;
  };
  retry.addEventListener('click', () => location.reload());
  setTimeout(showRetry, 15000);
  if (!document.hidden && (window.TelegramWebviewProxy || /(?:^#|[&?])tgWebAppData=/.test(location.hash))) {
    fetch('/healthz?mini=entry-start', {cache:'no-store', keepalive:true}).catch(() => {});
  }

  function notifyTelegram() {
    try {
      if (window.Telegram?.WebApp) window.Telegram.WebApp.ready();
      else window.TelegramWebviewProxy?.postEvent('web_app_ready', '{}');
    } catch { /* The native bridge may still be initializing. */ }
  }
  notifyTelegram();
  document.addEventListener('DOMContentLoaded', notifyTelegram, {once:true});
  window.addEventListener('load', notifyTelegram, {once:true});
  window.addEventListener('pageshow', notifyTelegram);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) notifyTelegram();
  });
  // A bridge can become available after parsing even without another DOM event.
  for (const delay of [300, 1200, 4000]) setTimeout(notifyTelegram, delay);
})();
