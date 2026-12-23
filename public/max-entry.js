// The first part of the response must remain usable while MAX or the rest
// of the document is still in flight. Never reconstruct credentials from URLs.
(() => {
  const panel = document.getElementById('max-entry');
  const message = panel.querySelector('p');
  const retry = panel.querySelector('button');
  const bot = panel.querySelector('a');
  const report = stage => {
    try { fetch('/healthz?mini=' + stage, {cache:'no-store', keepalive:true}).catch(() => {}); } catch {}
  };
  let entered = false, notified = false, started = false, launch;
  function recover(stage, text) {
    if (!panel.isConnected || !retry.hidden) return;
    message.textContent = text;
    retry.hidden = false;
    const username = window.__recipePlatform.botUsername;
    if (username) {
      bot.href = 'https://max.ru/' + encodeURIComponent(username);
      bot.hidden = false;
    }
    report(stage);
  }
  retry.addEventListener('click', () => {
    retry.disabled = true;
    report('entry-retry');
    location.reload();
  });
  function check() {
    if (!entered && !document.hidden) {
      entered = true;
      report('entry-start');
    }
    const sdk = window.WebApp;
    if (!sdk) return;
    if (!notified && typeof sdk.ready === 'function') {
      try {
        sdk.ready();
        notified = true;
        report('max-ready');
      } catch { /* The native bridge may still be attaching. */ }
    }
    if (started || !launch || !sdk.initData) return;
    started = true;
    if (notified) clearInterval(poll);
    launch(sdk);
    // MAX can reject this optional native request after a timeout. It must
    // neither delay the profile request nor surface as a failed login.
    const swipeError = () => report('max-swipes-error');
    try { Promise.resolve(sdk.disableVerticalSwipes?.()).catch(swipeError); }
    catch { swipeError(); }
  }
  // The last local script registers once. Neither load order nor a restored
  // WebView can start a second profile request.
  window.maxEntry = callback => { launch = callback; check(); };
  document.addEventListener('load', event => {
    if (event.target.id !== 'max-sdk') return;
    check();
    if (!window.WebApp?.initData) recover('missing-init-data', 'Откройте приложение из чата бота в MAX.');
  }, true);
  document.addEventListener('error', event => {
    if (event.target.id === 'max-sdk') recover('max-missing', 'Не удалось подключиться к MAX.');
  }, true);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  const poll = setInterval(check, 200);
  setTimeout(() => {
    clearInterval(poll);
    check();
    recover('interface-timeout', 'Загрузка занимает больше времени, чем обычно.');
  }, 15000);
  check();
})();
