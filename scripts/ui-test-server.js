// Local test harness only. Never included in the production Docker image.
// Telegram identity is a test fixture; OpenAI calls are real and counted in usage.
import http from 'node:http';
import path from 'node:path';
import { buildWebDocument, buildMiniAppDocument } from '../src/web-document.js';
process.env.DATABASE_PATH ||= './data/ui-test.sqlite';
process.env.TELEGRAM_POLLING = 'false';
const { config } = await import('../src/config.js');
const { createServer } = await import('../src/server.js');
const { makeTelegramInitData } = await import('../src/security.js');
const { upsertTelegramUser, allowUser } = await import('../src/db.js');
const user = { id: 999000001, first_name: 'Тест интерфейса' };
const isMax = config.botPlatform === 'max';
const fixtureOnly = config.telegramToken === 'local-preview-only' && config.maxToken === 'local-preview-only';
const fixtureId=upsertTelegramUser(isMax ? { ...user, id: 'max:' + user.id } : user).id;
allowUser(fixtureId);
const handler = createServer().listeners('request')[0];
const port = Number(process.env.UI_TEST_PORT || 3090);
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if(fixtureOnly&&!isMax&&process.env.FAMILY_CHECKOUT_PREVIEW==='1'&&
     ['/preview/family-pay','/preview/family-claim'].includes(url.pathname)){
    const origin='http://127.0.0.1:'+port;
    res.setHeader('content-type','application/json');res.setHeader('cache-control','no-store');
    try {
      if(req.method!=='POST'||req.headers.origin!==origin||req.headers.host!=='127.0.0.1:'+port||
         config.appUrl!==origin||req.headers['content-type']!=='application/json')throw Error();
      const {confirmFamilyPreview,claimFamilyCheckout,familyCheckoutMode}=await import('../src/family-checkout.js');
      if(familyCheckoutMode()!=='preview')throw Error();
      let raw='';
      for await(const part of req){raw+=part;if(raw.length>1024)throw Error();}
      const input=JSON.parse(raw);
      if(url.pathname==='/preview/family-pay')confirmFamilyPreview(input.id,input.checkoutKey);
      else claimFamilyCheckout(fixtureId,input.token);
      return res.end('{"ok":true}');
    }catch{res.statusCode=400;return res.end('{"ok":false}');}
  }
  if (fixtureOnly && url.pathname === '/preview/family-menu') {
    res.writeHead(302, { location: '/app?view=family-menu', 'cache-control': 'no-store' });
    res.end();
  } else if (fixtureOnly && url.pathname === '/app' && (url.searchParams.get('view') === 'family-menu' || process.env.FAMILY_CHECKOUT_PREVIEW==='1')) {
    // Rebuild on every local preview so the same link follows UI changes.
    const init = makeTelegramInitData(user, isMax ? config.maxToken : config.telegramToken);
    const page = buildMiniAppDocument(path.resolve('public'), { botPlatform: config.botPlatform }).bytes.toString();
    const boot = isMax
      ? `window.WebApp={initData:${JSON.stringify(init)},initDataUnsafe:{user:${JSON.stringify(user)}},ready(){},expand(){},onEvent(){},offEvent(){}};`
      : `history.replaceState(null,'',location.pathname+location.search+'#tgWebAppVersion=8.0&tgWebAppPlatform=tdesktop&tgWebAppData='+encodeURIComponent(${JSON.stringify(init)}));`;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(page.replace('<script id="max-sdk" src="https://st.max.ru/js/max-web-app.js"></script>', '')
      .replace('<head>', () => `<head><script>${boot}</script>`));
  } else if (url.pathname === '/' && !config.testContour) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const telegramSdk = `window.Telegram={WebApp:{initData:${JSON.stringify(makeTelegramInitData(user, config.telegramToken))},ready(){},expand(){},setHeaderColor(){},setBackgroundColor(){},openLink(url){window.__lastOpenLink=url}}};`;
    res.end(buildWebDocument(path.resolve('public'), { telegramSdk }).bytes);
  } else if (req.url === '/test-sdk.js') {
    res.setHeader('Content-Type', 'text/javascript'); res.setHeader('Cache-Control', 'no-store');
    res.end(`window.Telegram={WebApp:{initData:${JSON.stringify(makeTelegramInitData(user, config.telegramToken))},ready(){},expand(){},setHeaderColor(){},setBackgroundColor(){},openLink(url){window.__lastOpenLink=url}}};`);
  } else handler(req, res);
}).listen(port, '127.0.0.1', () => console.log(`LOCAL_UI_TEST=http://127.0.0.1:${port}`));
