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
          <a class="example" href="#start" data-recipe="${id}" aria-label="${title} — получить рецепт в боте">
            <div><img loading="lazy" decoding="async" src="/assets/dinner/${id}.jpg" width="360" height="288" alt=""></div>
            <h3>${title}</h3>
            <span class="meta"><svg class="icon" aria-hidden="true"><use href="#clock"/></svg>${time}</span>
            <span class="get-recipe">Получить рецепт <svg class="icon" aria-hidden="true"><use href="#arrow"/></svg></span>
          </a>`).join('');
const platforms = `<div class="platforms">
        <a data-landing-platform="max" href="https://max.ru/id500912857935_bot?start=collection"><img width="24" height="24" src="/brand/max-white.svg" alt="">В MAX</a>
        <a data-landing-platform="telegram" href="https://t.me/Recipeboibot?start=collection"><img width="24" height="24" src="/brand/telegram.svg" alt="">В Telegram</a>
      </div>`;

// Fail closed when the shared landing's measurement contract changes.
function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw Error('Review landing analytics integration: ' + before);
  return source.replace(before, after);
}
export function buildMyRecipes(counter) {
  if (!/^[1-9]\d{0,14}$/.test(counter)) throw Error('Expected the public landing counter ID');
  const html = landing('index.html').replace('{{counter}}', counter)
    .replace('{{recipes}}', examples).replaceAll('{{platforms}}', platforms);
  let tracker = replaceOnce(read('public/landing-metrics.js'),
    "import('/landing-heatmap.js?v=1')", "import('/my-recipes/landing-heatmap.js')");
  const files = { 'index.html': html, 'page.js': landing('page.js'), 'page.css': landing('page.css') };
  files['landing-heatmap.js'] = read('public/landing-heatmap.js');
  // Serve an inert copy of the exact published design. No visit mirror, analytics,
  // bot URLs, or user data. Only the authenticated parent can draw report data.
  files['heatmap-preview.html'] = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/(<a\b[^>]*?)\s+href="[^"]*"/gi, '$1')
    .replace(/<meta name="yandex-metrika-counter"[^>]*>/, '')
    .replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'none'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'none'; base-uri 'none'">`)
    .replace('</head>', '<style>body{pointer-events:none}*{animation:none!important;transition:none!important}</style></head>');
  for (const [service, version] of [['metrika',7], ['metricool',1]]) {
    const file = 'landing-' + service + '.js';
    let module = read('public/' + file);
    if (service === 'metrika') {
      // Recipe buttons share the picker goals, but never receive generic lp_ / lc_ URLs.
      module = replaceOnce(module, "closest('[data-messenger-picker]')", "closest('[data-messenger-picker],[data-recipe]')");
      module = replaceOnce(module, "closest('a').dataset.landingPlatform", "closest('[data-landing-platform]').dataset.landingPlatform");
      module = module.replaceAll("closest('a[data-landing-platform]')", "closest('[data-landing-platform]')");
    }
    const guard = service === 'metrika' ? " !['/','/index.html'].includes(location.pathname)" : " !['/', '/index.html'].includes(location.pathname)";
    files[file] = replaceOnce(module, guard, " location.pathname !== '/my-recipes/'");
    const reference = '/' + file + '?v=' + version;
    if (!tracker.includes(reference)) throw Error('Review tracker import for ' + service);
    tracker = tracker.replaceAll(reference, '/my-recipes/' + file);
  }
  // Use the same per-visit reservations for the catalog. Only MAX can launch its
  // Mini App directly. Keep each fallback intact until a valid link is ready.
  tracker = replaceOnce(tracker, 'if(platform){link.href=data.links[platform];', `if(link.hasAttribute('data-catalog-link')){
          platform=link.dataset.landingPlatform;
          const payload=new URL(data.links[platform]).searchParams.get('start');
          const telegram=platform==='telegram';
          if(!(telegram?/^lp_[A-Za-z0-9_-]{24}$/:/^lc_[a-z0-9][a-z0-9_-]{0,35}_[A-Za-z0-9_-]{24}$/).test(payload))continue;
          url.searchParams.set(telegram?'start':'startapp','catalog_'+payload);
        }
        if(platform){link.href=link.hasAttribute('data-catalog-link')?url.href:data.links[platform];`);
  tracker = replaceOnce(tracker, 'tracked.set(link,platform)', 'tracked.set(link,{platform,href:link.href})');
  tracker = replaceOnce(tracker, 'platform=tracked.get(link)', '{platform,href}=tracked.get(link)||{}');
  tracker = replaceOnce(tracker, 'link.href!==data.links[platform]', 'link.href!==href');
  // Match a card transfer to the landing visit without claiming a click on a generic bot link.
  tracker = replaceOnce(tracker, 'window.recipeHeroExperiment?.observe(visitId);', 'window.recipeLandingVisitId = visitId;');
  const publicEvents = replaceOnce(read('public/analytics.js'),
    'publicMode = /^\\/(?:recipes|dinner)(?:\\/|$)/.test(location.pathname)',
    "publicMode = location.pathname === '/my-recipes/'");
  const topLevel = tracker + "\ndocument.addEventListener('recipe-picker-open', () => {\n" + publicEvents + "\n}, {once:true});\n";
  files['metrics.js'] = 'if (window.top !== window.self) {\n' + landing('metrika-frame.js') +
    '\n} else {\n' + topLevel + '}\n';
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
