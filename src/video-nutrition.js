import { db, cachedNutrition, cacheNutrition, getRecipe } from './db.js';
import { completeImportedRecipe, missingImportAmounts } from './openai.js';
import { normalizeNutrition, estimateNutrition } from './nutrition.js';
import { recordProduct } from './product-analytics.js';
import { log } from './log.js';

// A midpoint is a calculation assumption. Keep the author's range visible even
// when extraction returned a numeric amount without the corresponding comment.
function preserveSourceRange(item) {
  const match = /(?<![\d.,])(\d+(?:[.,]\d+)?)\s*[-–—]\s*(\d+(?:[.,]\d+)?)\s*(кг|мл|г|л|шт\.?|ст\.?\s*л\.?|ч\.?\s*л\.?)(?![\p{L}\d])/iu.exec(item.raw || '');
  if (!match || /\d/.test(item.raw.replace(match[0],''))) return item;
  const unitKey = value => String(value || '').toLowerCase().replace(/[.\s]/g,'');
  if (item.unit && unitKey(item.unit) !== unitKey(match[3])) return item;
  const from = Number(match[1].replace(',','.')), to = Number(match[2].replace(',','.'));
  if (!(from>0 && to>=from)) return item;
  const quantity = Number.isFinite(item.quantity) && from<=item.quantity && item.quantity<=to ? item.quantity : (from+to)/2;
  const comparable = text => String(text || '').replace(/[–—]/g,'-').replace(/\s/g,'');
  const comment = [item.comment];
  if (!comparable(item.comment).includes(comparable(match[0]))) comment.push('В исходном рецепте '+match[0]+'.');
  if (!/примерн|приблиз|среднее/iu.test(item.comment || '')) comment.push('Для расчёта взято примерное количество.');
  return { ...item, quantity, unit:item.unit || match[3], comment:comment.filter(Boolean).join(' ') };
}

export function videoNutritionInput(recipe, job) {
  recipe={...recipe,ingredients:recipe.ingredients.map(preserveSourceRange)};
  const missing = missingImportAmounts(recipe).length > 0;
  const nutrition = normalizeNutrition(recipe.nutrition, recipe) || cachedNutrition(recipe) || (!missing && estimateNutrition(recipe)) || null;
  const created = job.created_at || db.prepare('SELECT created_at FROM import_jobs WHERE id=?').get(job.id)?.created_at;
  return { ...recipe, nutrition, nutritionState: nutrition && !missing ? 'ready' : 'pending', importStartedAt: Date.parse(created) || Date.now() };
}

function timing(recipe, event) {
  if (!recipe.import_started_at || recipe.nutrition_revision) return;
  recordProduct(recipe.user_id, event, { id: event + '-' + recipe.id, step: 'import',
    durationMs: Math.max(0, Date.now() - recipe.import_started_at) });
}

export function recordVideoCardReady(recipe) {
  timing(recipe, 'video_card_ready');
  if (recipe.nutrition) timing(recipe, 'video_nutrition_ready');
}

export function retryVideoNutrition(userId, id) {
  db.prepare("UPDATE recipes SET nutrition_state='pending' WHERE user_id=? AND id=? AND status='ready' AND nutrition_state='failed' AND nutrition_attempts<3").run(userId,id);
  return getRecipe(userId,id);
}

export async function runVideoNutrition(complete = completeImportedRecipe) {
  const row = db.prepare(`UPDATE recipes SET nutrition_state='running',nutrition_attempts=nutrition_attempts+1
    WHERE id=(SELECT id FROM recipes WHERE nutrition_state='pending' AND status='ready' ORDER BY created_at LIMIT 1)
    RETURNING id,user_id,nutrition_revision,nutrition_attempts`).get();
  if (!row) return false;
  const recipe = getRecipe(row.user_id, row.id);
  try {
    const enriched = await complete(row.user_id, recipe);
    const nutrition = normalizeNutrition(enriched.nutrition, enriched);
    if (!nutrition) throw new Error('Incomplete nutrition');
    const current = getRecipe(row.user_id,row.id);
    if (!current) return true;
    const addedWarnings = (enriched.warnings || []).filter(warning=>!recipe.warnings.includes(warning));
    const warnings = [...new Set([...current.warnings,...addedWarnings])];
    const changed = db.prepare(`UPDATE recipes SET nutrition_json=?,ingredients_json=?,servings=?,nutrition_state='ready',
      warnings_json=?,updated_at=? WHERE id=? AND status='ready' AND nutrition_revision=? AND nutrition_state='running' AND nutrition_attempts=?`)
      .run(JSON.stringify(nutrition), JSON.stringify(enriched.ingredients), enriched.servings ?? null, JSON.stringify(warnings),
        new Date().toISOString(), row.id, row.nutrition_revision,row.nutrition_attempts).changes;
    if (changed) {
      timing(recipe,'video_nutrition_ready');
      cacheNutrition(enriched,nutrition);
    }
  } catch {
    const failed = db.prepare("UPDATE recipes SET nutrition_state='failed' WHERE id=? AND nutrition_revision=? AND nutrition_state='running' AND nutrition_attempts=?").run(row.id,row.nutrition_revision,row.nutrition_attempts).changes;
    if (failed) recordProduct(row.user_id,'video_nutrition_failed',{step:'import'});
  }
  return true;
}

export function startVideoNutritionWorker() {
  db.exec("UPDATE recipes SET nutrition_state=CASE WHEN nutrition_attempts<3 THEN 'pending' ELSE 'failed' END WHERE nutrition_state='running'");
  let stopped=false, timer;
  async function tick() {
    try { await runVideoNutrition(); }
    catch (error) { log('warn','video_nutrition_worker_failed',{error}); }
    if (!stopped) { timer=setTimeout(tick,1000);timer.unref(); }
  }
  void tick();
  return () => { stopped=true;clearTimeout(timer); };
}