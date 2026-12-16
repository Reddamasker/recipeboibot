import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { buildMyRecipes } from '../scripts/build-my-recipes.js';
import { SUBSCRIPTION_PLANS } from '../src/plans.js';

const files = buildMyRecipes('114158743');
const html = files['index.html'];

test('standalone landing has valid local assets, targets, offers and recipe examples', () => {
  assert.throws(() => buildMyRecipes('">'));
  assert.doesNotMatch(html, /\{\{|<script>|mini-boot|telegram-web-app/i);
  assert.match(html, /name="robots" content="noindex, nofollow"/);
  assert.match(html, /name="yandex-metrika-counter" content="114158743"/);
  assert.equal((html.match(/<h1\b/g) || []).length, 1);
  assert.equal((html.match(/data-messenger-picker/g) || []).length, 5);
  assert.match(html, /data-messenger-picker="catalog">Открыть все 1&nbsp;000\+ рецептов/);
  assert.doesNotMatch(html, /href="\/recipes"/);
  assert.ok(html.includes('data-catalog-link href="https://t.me/Recipeboibot?start=catalog"'));
  assert.ok(html.includes('data-catalog-link href="https://max.ru/id500912857935_bot?startapp=catalog"'));
  for (const plan of SUBSCRIPTION_PLANS) assert.ok(html.includes(plan.priceRub + ' ₽'));
  for (const [,id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(html.includes('id="' + id + '"'), id);
  const items = JSON.parse(readFileSync('src/dinner-catalog.json','utf8'))
    .concat(JSON.parse(readFileSync('src/cuisine-catalog.json','utf8')));
  assert.doesNotMatch(html, /href="\/recipes\//);
  const links = [...html.matchAll(/href="#start" data-recipe="([a-z0-9-]+)"/g)];
  assert.deepEqual(links.map(match => match[1]), ['pasta-tomato','baked-syrniki','jp-salmon-teriyaki','ru-olivier','apple-charlotte-kefir']);
  for (const [,id] of links) {
    assert.ok(html.includes('/assets/dinner/' + id + '.jpg'));
    if (id !== 'pasta-tomato') assert.ok(items.some(item => item.id === id), id);
  }
  for (const [,url] of (html + files['page.css']).matchAll(/(?:src="|href="|url\(')(\/[^"']+)/g)) {
    if (url.startsWith('/my-recipes/')) assert.ok(files[url.slice(12)]?.length, url);
    else if (!url.startsWith('/recipes')) assert.ok(existsSync('public' + url), url);
  }
  assert.ok(!readFileSync('public/index.html','utf8').includes('/my-recipes/'));
});

test('MAX precedes Telegram in every picker and in the final links', () => {
  const groups = [...html.matchAll(/<div class="(?:platforms|receive)">([\s\S]*?)<\/div>/g)];
  assert.equal(groups.length, 4);
  for (const [,group] of groups) {
    assert.deepEqual([...group.matchAll(/data-landing-platform="(\w+)"/g)].map(m => m[1]), ['max','telegram']);
  }
  assert.ok(html.includes('В MAX рецепты откроются сразу. В Telegram'));
});

test('both messenger links work before analytics loads and keep the original tracking contract', () => {
  for (const [platform,url] of Object.entries({ telegram:'https://t.me/Recipeboibot', max:'https://max.ru/id500912857935_bot' })) {
    assert.equal(html.split('data-landing-platform="' + platform + '" href="' + url + '?start=collection"').length, 3);
  }
  for (const file of ['page.js','metrics.js']) new Script(files[file]);
  assert.match(files['metrics.js'], /\/api\/landing\/view/);
  assert.match(files['metrics.js'], /\/api\/landing\/click/);
  assert.ok(files['metrics.js'].includes("import('/my-recipes/landing-heatmap.js')"));
  assert.ok(files['landing-heatmap.js'].includes("location.pathname === '/my-recipes/'"));
  const preview = files['heatmap-preview.html'];
  assert.doesNotMatch(preview, /<script\b|<a\b[^>]*href=|yandex-metrika-counter|https:\/\/(t\.me|max\.ru)/i);
  assert.match(preview, /script-src 'none'/);
  assert.match(preview, /id="landing"/);
  assert.equal((preview.match(/data-recipe=/g) || []).length, 5);
  for (const file of ['landing-metrika.js','landing-metricool.js']) {
    assert.ok(files['metrics.js'].includes("import('/my-recipes/" + file + "')"));
    assert.ok(files[file].includes("location.pathname !== '/my-recipes/'"));
    assert.match(files[file], /recipe-landing-internal-until/);
  }
  assert.match(files['landing-metrika.js'], /landing_picker_dismiss/);
  assert.match(files['landing-metrika.js'], /landing_picker_select/);
});

test('Yandex map frame advertises clickmap support without sending a view, replay, funnel event or goal', () => {
  for (const [origin,query,expected] of [
    ['https://metrika.yandex.ru','?_ym_debug=1',1],
    ['https://metrica.yandex.com','?_ym_debug=2&_ym_lang=en',1],
    ['https://metrika.yandex.ru','?campaign=ya-my-recipes-202612&_ym_debug=1',1],
    ['https://metrika.yandex.ru','?_ym_debug=1&token=private',0],
    ['https://metrika.yandex.ru','',0],
    ['https://metrika.yandex.ru.example.org','?_ym_debug=1',0],
    ['https://dishfinder.ru','?_ym_debug=1',0]
  ]) {
    const scripts=[],calls=[];
    const window={top:{},self:{},ym:(...args)=>calls.push(args)};
    const document={querySelector:()=>({content:'114158743'}),createElement:()=>({}),head:{append:s=>scripts.push(s)}};
    const location=Object.assign(new URL('https://dishfinder.ru/my-recipes/'+query),{ancestorOrigins:[origin]});
    new Script(files['metrics.js']).runInNewContext({window,document,location,URL,URLSearchParams});
    assert.equal(scripts.length,expected);
    assert.equal(calls.length,expected);
    if(expected){
      assert.equal(calls[0][0],114158743);assert.equal(calls[0][1],'init');
      assert.equal(calls[0][2].defer,true);assert.equal(calls[0][2].webvisor,false);
      // The report reads the frame's clickmap flag before drawing existing points.
      assert.equal(calls[0][2].clickmap,true);
      assert.equal(calls[0][2].trackLinks,false);
      assert.equal(calls[0][2].accurateTrackBounce,false);
      assert.match(files['landing-metrika.js'],/clickmap:\s*true/);
      new Script(files['metrics.js']).runInNewContext({window,document,location,URL,URLSearchParams});
      assert.equal(calls.length,1);
      assert.equal(scripts.length,1);
    }
  }
});

test('a card requests only the chosen dish and messenger, ignores stale replies and allows retry', async () => {
  const element = (dataset = {}) => ({
    dataset, classList: { toggle() {} }, setAttribute() {},
    removeAttribute(key) { delete this[key]; },
    addEventListener(name, fn) { this[name] = fn; },
    querySelector(key) { return this[key] ||= element(); }
  });
  const cards = [...html.matchAll(/data-recipe="([^"]+)"/g)].map(([, recipe]) => element({recipe}));
  const picker = element(), choice = picker.querySelector('.recipe-choice');
  picker.showModal = () => { picker.open = true; };
  const close = () => { picker.open = false; picker.close(); };
  const buttons = ['telegram', 'max'].map(landingPlatform => element({landingPlatform}));
  choice.querySelectorAll = () => buttons;
  const document = {
    visibilityState: 'visible', getElementById: () => picker, querySelectorAll: () => cards,
    dispatchEvent() {}
  };
  const requests = [], opened = [], events = [];
  const sessionId = 'a'.repeat(32), flowId = 'b'.repeat(32);
  const window = { addEventListener() {}, recipeLandingVisitId: flowId,
    RecipeAnalytics: {sessionId, event: name => events.push(name), flushBeforeNavigate() {}} };
  const location = {search: '?campaign=ad1&utm_term=private', assign: url => opened.push(url)};
  const fetch = (path, options) => new Promise(resolve => requests.push({
    path, options, body: JSON.parse(options.body),
    reply: url => resolve({ ok: true, json: async () => ({url, flowId}) })
  }));
  new Script(files['page.js']).runInNewContext({
    document, window, location, fetch, performance, URLSearchParams, URL, Event, AbortController, setTimeout, clearTimeout
  });
  const tap = el => el.click({isTrusted: true, preventDefault() {}});
  const token = '?start=ch_m_' + 't'.repeat(24);
  for (const card of cards) for (const button of buttons) {
    tap(card);
    assert.equal(requests.length, opened.length);
    const result = tap(button);
    await tap(button);
    assert.equal(requests.length, opened.length + 1);
    const {path, options, body, reply} = requests.at(-1), platform = button.dataset.landingPlatform;
    assert.equal(path, '/api/catalog-handoff');
    assert.equal(options.headers['x-catalog-request'], '1');
    assert.deepEqual(body, {flowId, sessionId, campaign: 'ad1', recipeId: card.dataset.recipe, platform, visible: true});
    const url = (platform === 'max' ? 'https://max.ru/id500912857935_bot' : 'https://t.me/Recipeboibot') + token;
    reply(url);
    await result;
    assert.equal(opened.at(-1), url);
    assert.equal(choice.querySelector('.continue').href, url);
    close();
  }
  tap(cards[0]);
  const stale = tap(buttons[0]);
  close();
  assert.equal(requests.at(-1).options.signal.aborted, true);
  tap(cards[1]);
  requests.at(-1).reply('https://t.me/Recipeboibot' + token);
  await stale;
  const failed = tap(buttons[0]);
  requests.at(-1).reply('https://example.org/Recipeboibot' + token);
  await failed;
  assert.equal(opened.length, 10);
  assert.equal(events.at(-1), 'catalog_handoff_error');
  assert.equal(choice.querySelector('.continue').hidden, true);
  assert.equal(buttons[0].disabled, false);
  const retry = tap(buttons[1]);
  requests.at(-1).reply('https://max.ru/id500912857935_bot' + token);
  await retry;
  assert.equal(opened.length, 11);
  assert.equal(events.at(-1), 'catalog_handoff_ready');
});

test('card report isolates attributed, external, mature visits and counts confirmed outcomes only once', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE landing_visits(id, campaign, opened_at);
      CREATE TABLE catalog_journey_visits(flow_id, session_id, internal, local_origin);
      CREATE TABLE product_events(flow_id, subject, step, event, duration_ms, detail_json, created_at);
      CREATE TABLE catalog_journey_outcomes(flow_id, platform, event, duration_ms, created_at);
      INSERT INTO landing_visits VALUES
        ('external','ads','2025-01-01T00:00:00.000Z'),('owner','ads','2025-01-01T00:00:00.000Z'),
        ('new','ads',strftime('%Y-%m-%dT%H:%M:%fZ','now')), ('other','social','2025-01-01T00:00:00.000Z');
      INSERT INTO catalog_journey_visits SELECT id, 'session', id='owner', 1 FROM landing_visits;
      INSERT INTO product_events SELECT id, 'v:session', 'catalog', 'catalog_save_intent', NULL, '{}',opened_at FROM landing_visits;
      INSERT INTO product_events SELECT landing_visits.id,'v:session','catalog','catalog_platform_selected',NULL,
        json_object('platform',value),opened_at FROM landing_visits, json_each('["telegram","telegram","max"]');
      INSERT INTO catalog_journey_outcomes VALUES
        ('external','max','catalog_bot_started',NULL,'2025-01-01T00:03:00.000Z'),
        ('external','max','catalog_recipe_saved',NULL,'2025-01-01T00:04:00.000Z'),
        ('external','telegram','catalog_recipe_saved',NULL,'2025-01-02T00:04:00.000Z');
    `);
    const report = db.prepare(readFileSync('scripts/my-recipes-cards.sql','utf8'));
    const rows = Object.fromEntries(report.all({campaign:'ads'}).map(row => [row.platform,row]));
    assert.equal(rows.all.card_opened, 1);
    assert.equal(rows.all.selected, 1);
    assert.equal(rows.all.mean_link_ms, null);
    assert.equal(rows.telegram.selected, 1);
    assert.equal(rows.telegram.saves_confirmed, 0);
    assert.equal(rows.max.starts_confirmed, 1);
    assert.equal(rows.max.saves_confirmed, 1);
    assert.deepEqual(report.all({campaign:'absent'}), []);
    assert.deepEqual(report.all({since:'2025-02-01T00:00:00.000Z'}), []);
  } finally { db.close(); }
});
