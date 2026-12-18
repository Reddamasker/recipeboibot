// Produce an offline review of the actual family planner. No messenger SDK,
// analytics client, API wrappers, credentials or runtime database are bundled.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../public/family-menu-data.js';
import '../public/family-menu-options.js';

const pub = fileURLToPath(new URL('../public/', import.meta.url));
const file = resolve(process.argv[2] || 'data/family-menu.html');
const read = name => readFileSync(resolve(pub, name), 'utf8').replace(/\r\n/g, '\n');
const dataURL = (name, type) => 'data:' + type + ';base64,' + readFileSync(resolve(pub, name)).toString('base64');
const skin = 'review/recime-20261109/';
const shell = read(skin + 'shell.js');
const helpers = shell.match(/  const paths=\{[\s\S]+?\n  const num=[^\n]+/)[0];
const core = read(skin + 'core.css').split('.splash {')[0];
const style = read(skin + 'shell.css').split('.review-shell .r-header{')[0]
  .replace(/^@font-face\{font-family:Review(Script|Logo).+\n/gm,'')
  .replace(/url\('\.\/(inter|bitter)\.woff2'\)/g, (_, font) => 'url(' + dataURL(skin + font + '.woff2', 'font/woff2') + ')');
const family = read('family-menu.css');
const css = core + style + family.slice(family.indexOf('#app.review-shell:has(>.fm)'));
const data = structuredClone(globalThis.FamilyMenuData);
data.photos = data.photos.map(url => dataURL(url.slice(1), 'image/jpeg'));
const boot = String.raw`
  const esc = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const root = document.querySelector('.fm');
  let dispose;
  function show(ready) {
    dispose?.();
    window.scrollTo(0,0);
    dispose = FamilyMenu.mount(root, {me:{id:'local',platform:'review'},ico,esc,num,leave});
    if (ready && root.dataset.page === 'setup') {
      for (let i=0; i<7 && root.dataset.page === 'setup'; i++) root.querySelector('[data-fm="next"]')?.click();
    }
  }
  function leave() {
    dispose?.();
    window.scrollTo(0,0);
    root.dataset.page='review';
    root.innerHTML='<header class="fm-header"><span></span><h1>Твои рецепты</h1></header><section class="fm-panel"><h2 class="fm-title">Семейное меню</h2><p class="fm-intro">Сравни стоимость недели в двух магазинах или задай свои условия.</p><button class="fm-primary" id="return">Посмотреть меню</button><button class="fm-secondary" id="custom">Настроить заново</button></section>';
    root.querySelector('#return').onclick=()=>show(true);
    root.querySelector('#custom').onclick=()=>{show(false);root.querySelector('[data-fm="edit"]')?.click();};
  }
  show(location.hash!=='#setup');
`;
const output = ['<!doctype html><html lang="ru"><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; connect-src \'none\'; base-uri \'none\'; form-action \'none\'">',
  '<title>Семейное меню · Твои рецепты</title><style>', css, '</style></head>',
  '<body><div class="app-shell review-shell" id="app"><main class="fm" aria-label="Семейное меню"></main></div>',
  '<script>', 'globalThis.FamilyMenuData = ' + JSON.stringify(data) + ';',
  read('family-menu-engine.js'),read('family-menu-options.js'),read('family-store-marks.js'),
  'globalThis.FamilyIngredientAssets='+JSON.stringify(Object.fromEntries(Object.entries(FamilyOptions.assets).map(([k,url])=>[k,dataURL(url.slice(1),'image/webp')])))+';',read('family-menu.js'), helpers, boot, '</script></body></html>'].join('\n');
mkdirSync(dirname(file), {recursive:true});
writeFileSync(file, output);
console.log(file);
