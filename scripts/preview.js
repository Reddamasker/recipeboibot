// Локальный предпросмотр без ключей, реальных AI-вызовов и Telegram polling.
process.env.TELEGRAM_BOT_TOKEN = 'local-preview-only';
process.env.MAX_BOT_TOKEN = 'local-preview-only';
process.env.TELEGRAM_POLLING = 'false';
process.env.DINNER_LLM_ENABLED = 'false';
process.env.DINNER_IMAGES_ENABLED = 'false';
process.env.OPENAI_API_KEY = 'local-preview-disabled';
if (process.env.FAMILY_CHECKOUT_PREVIEW==='1') {
  const {existsSync,copyFileSync,mkdirSync}=await import('node:fs');
  const folder='data/family-checkout-preview-'+(Number(process.env.UI_TEST_PORT)||3220);
  mkdirSync(folder,{recursive:true});
  const local='data/family-berry-preview-prices.json';
  const source=process.env.FAMILY_BERRY_PREVIEW==='1'&&existsSync(local)?local:
    existsSync('data/family-menu-prices.json')?'data/family-menu-prices.json':'src/family-web/moscow-20261218.json';
  copyFileSync(source,folder+'/family-menu-prices.json');
  process.env.DATABASE_PATH=folder+'/preview.sqlite';
  process.env.NODE_ENV='development';
  process.env.TEST_CONTOUR='true';
  process.env.TEST_BOT_USERNAME='recipeboi_test_bot';
  process.env.UI_TEST_PORT||='3220';
  process.env.APP_URL='http://127.0.0.1:'+process.env.UI_TEST_PORT;
  process.env.BOT_PLATFORM='telegram';
}
await import('./ui-test-server.js');
