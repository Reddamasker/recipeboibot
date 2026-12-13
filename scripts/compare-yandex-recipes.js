// Run from the repository. DATABASE_PATH is always isolated from the bot.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { matchesRecipeEvidence, readRecipeEvidence } from '../src/recipe-text-evidence.js';

const catalog = JSON.parse(readFileSync(new URL('../src/dinner-catalog.json', import.meta.url)));
const ids = ['chicken-apple-thyme', 'chicken-beet-yogurt', 'beef-lavash-tomato-roll',
  'pork-pepper-soy-bake', 'buckwheat-beet-cakes', 'cabbage-steaks-yogurt'];
const cases = ids.map(id => {
  const { title, ingredients, steps } = catalog.find(r => r.id === id);
  const text = [title, 'Ингредиенты:', ...ingredients.map(([n, q, u]) => n + ' — ' + q + ' ' + u),
    'Приготовление:', ...steps.map((s, i) => (i + 1) + '. ' + s)].join('\n');
  const expected = { title, ingredients: ingredients.map(([name, quantity, unit]) => ({ name, quantity, unit })), steps };
  if (!readRecipeEvidence(text)) throw new Error('Sample outside pilot scope: ' + id);
  return { id, text, expected };
});

// Yandex AI Studio synchronous RUB / 1,000 tokens including VAT as of 2026-12-03.
const rates = { 'aliceai-llm': [0.50, 0.50, 1.20], 'aliceai-llm-flash': [0.10, 0.025, 0.20] };
function attemptCost(call) {
  const model = Object.keys(rates).find(id => call.model === id || call.model.split('/').includes(id));
  if (!model || !call.usage_complete || !call.total_units || call.cached_input_units > call.input_units) return null;
  const [input, cached, output] = rates[model];
  return ((call.input_units - call.cached_input_units) * input + call.cached_input_units * cached + call.output_units * output) / 1000;
}
function summary(rows) {
  return ['alice', 'flashWithFallback'].map(arm => {
    const group = rows.filter(r => r.arm === arm);
    const calls = group.flatMap(r => r.calls);
    const prices = calls.map(attemptCost);
    const complete = group.length === cases.length && cases.every(item => group.some(row => row.id === item.id))
      && group.every(row => row.calls.length > 0) && prices.every(value => value !== null);
    const total = complete ? prices.reduce((a,b) => a + b, 0) : null;
    const passed = group.filter(r => r.reviewOk === true).length;
    const pending = group.filter(r => typeof r.reviewOk !== 'boolean').length;
    const saved = group.filter(r => r.recipe).length;
    const fallback = group.filter(r => r.calls.some(c => c.model === 'aliceai-llm-flash') &&
      r.calls.some(c => c.model === 'aliceai-llm')).length;
    return { arm, cases: group.length, saved, failed: group.length - saved, passed, pending, requests: calls.length,
      failedRequests: calls.filter(c => c.status !== 'ok').length, fallback,
      rubPerSaved: saved && total !== null ? total / saved : null,
      unpriced: prices.filter(p => p === null).length, totalRub: total,
      rubPerCorrect: passed && !pending && total !== null ? total / passed : null };
  });
}
async function run(file) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dishfinder-flash-'));
  process.env.DATABASE_PATH = path.join(dir, 'bench.sqlite');
  process.env.AI_PROVIDER = 'yandex';
  try {
    const { config } = await import('../src/config.js');
    if (!config.aiKey || !config.yandexFolder) throw new Error('Для живого сравнения нужны настроенные YANDEX_API_KEY и YANDEX_FOLDER_ID.');
    if (config.textModel !== 'gpt://' + config.yandexFolder + '/aliceai-llm') throw new Error('Для контрольной группы нужна aliceai-llm.');
    const { db, getRecipe, upsertTelegramUser } = await import('../src/db.js');
    const { importText } = await import('../src/importer.js');
    const { normalizeRecipe } = await import('../src/openai.js');
    const rows = [];
    // Reserve a new report before the first billable request. Keep partial results on interruption.
    writeFileSync(file, '[]\n', { flag: 'wx', mode: 0o600 });
    try {
      for (const [index, item] of cases.entries()) {
        for (const useFlash of (index % 2 ? [true, false] : [false, true])) {
          const start = db.prepare('SELECT coalesce(max(rowid),0) AS id FROM provider_requests').get().id;
          let recipe, error;
          try {
            const user = upsertTelegramUser({ id: useFlash ? 990000002 : 990000001, first_name: 'Local benchmark' });
            const saved = await importText(user.id, item.text, { sourceName: 'Dishfinder benchmark',
              normalize: input => normalizeRecipe(input, { useFlash }) });
            if (saved.state !== 'created' || saved.job.status !== 'ready') throw new Error('Recipe was not saved');
            recipe = getRecipe(user.id, saved.recipe.id);
            if (recipe?.status !== 'ready') throw new Error('Saved recipe could not be read');
          } catch (e) { recipe = undefined; error = e.errorCode || e.code || e.message; }
          const calls = db.prepare('SELECT model,status,input_units,cached_input_units,output_units,total_units,usage_complete FROM provider_requests WHERE rowid > ? ORDER BY rowid').all(start)
            .map(c => ({ ...c, model: c.model.replace(/^gpt:\/\/[^/]+\//, '') }));
          const exact = !!recipe && matchesRecipeEvidence(recipe, item.expected);
          if (recipe) recipe = { title: recipe.title, ingredients: recipe.ingredients, steps: recipe.steps, nutrition: recipe.nutrition };
          rows.push({ id: item.id, arm: useFlash ? 'flashWithFallback' : 'alice', source: item.text,
            recipe, error, calls, exact, reviewOk: exact ? true : recipe ? null : false });
          writeFileSync(file, JSON.stringify(rows, null, 2) + '\n');
          if (error && ['401', '403', '429'].includes(String(db.prepare('SELECT provider_status FROM provider_requests ORDER BY rowid DESC LIMIT 1').get()?.provider_status))) {
            throw new Error('Прогон остановлен после отказа в доступе или ограничения квоты.');
          }
        }
      }
      console.log(JSON.stringify(summary(rows), null, 2));
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const [mode, file] = process.argv.slice(2);
if (mode === '--cases') console.log(JSON.stringify(cases.map(c => ({ id: c.id, title: c.expected.title, ingredients: c.expected.ingredients.length, steps: c.expected.steps.length })), null, 2));
else if (mode === '--live' && file) await run(file);
else if (mode === '--summary' && file) console.log(JSON.stringify(summary(JSON.parse(readFileSync(file))), null, 2));
else throw new Error('Use --cases, --live NEW_REPORT.json or --summary REPORT.json');
