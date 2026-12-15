// Standalone Nginx page. Never replace the public homepage or a bot entry point.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');
const landing = name => read('landing/my-recipes/' + name);
const dishes = [
  ['baked-syrniki', 'Сырники в духовке', '1 ч 10 мин'],
  ['jp-salmon-teriyaki', 'Лосось терияки', '25 мин'],
  ['ru-olivier', 'Классический оливье', '1 ч'],
  ['apple-charlotte-kefir', 'Яблочная шарлотка', '1 ч 10 мин']
];

const examples = dishes.map(([id, title, time]) => `
          <a class="example" href="/recipes/${id}">
            <div><img loading="lazy" decoding="async" src="/assets/dinner/${id}.jpg" width="360" height="288" alt=""></div>
            <h3>${title}</h3>
            <span class="meta"><svg class="icon" aria-hidden="true"><use href="#clock"/></svg>${time}</span>
          </a>`).join('');
const platforms = `<div class="platforms">
        <a data-landing-platform="telegram" href="https://t.me/Recipeboibot?start=collection"><img width="24" height="24" src="/brand/telegram.svg" alt="">В Telegram</a>
        <a data-landing-platform="max" href="https://max.ru/id500912857935_bot?start=collection"><img width="24" height="24" src="/brand/max-white.svg" alt="">В MAX</a>
      </div>`;

// Fail closed when the shared landing's measurement contract changes. Keep this
// layout off the old Figma heatmap, which maps clicks to another page's pixels.
function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw Error('Review landing analytics integration: ' + before);
  return source.replace(before, after);
}
export function buildMyRecipes(counter) {
  if (!/^[1-9]\d{0,14}$/.test(counter)) throw Error('Expected the public landing counter ID');
  const html = landing('index.html').replace('{{counter}}', counter)
    .replace('{{recipes}}', examples).replaceAll('{{platforms}}', platforms);
  let tracker = replaceOnce(read('public/landing-metrics.js'),
    "void import('/landing-heatmap.js?v=1').then(module => module.start(visitId)).catch(() => {});", '');
  const files = { 'index.html': html, 'page.js': landing('page.js'), 'page.css': landing('page.css') };
  for (const [service, version] of [['metrika',7], ['metricool',1]]) {
    const file = 'landing-' + service + '.js';
    const module = read('public/' + file);
    const guard = service === 'metrika' ? " !['/','/index.html'].includes(location.pathname)" : " !['/', '/index.html'].includes(location.pathname)";
    files[file] = replaceOnce(module, guard, " location.pathname !== '/my-recipes/'");
    const reference = '/' + file + '?v=' + version;
    if (!tracker.includes(reference)) throw Error('Review tracker import for ' + service);
    tracker = tracker.replaceAll(reference, '/my-recipes/' + file);
  }
  files['metrics.js'] = tracker;
  for (const asset of ['collection.webp', 'menu.webp', 'list.webp', 'display.woff2', 'semibold.woff2', 'notes.woff2', 'fonts-OFL.txt']) {
    files[asset] = fs.readFileSync(path.join(root, 'landing/my-recipes', asset));
  }
  return files;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [destination, counter] = process.argv.slice(2);
  const files = buildMyRecipes(counter);
  fs.mkdirSync(destination);
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(destination, file), content);
}
