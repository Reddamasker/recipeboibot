import { rateLimit } from './rate-limit.js';
import { db, createSearchOffer, getSearchOffer, getRecipeSuggestion, saveRecipeSuggestion } from './db.js';
import { suggestForEmptySearch, assertSuggestionCurrent } from './suggestions.js';
import { requireRecipeEntry, assertFirstRecipeReadable, getSubscriptionAccess, getFirstRecipeStatus } from './subscriptions.js';
import { recordProduct } from './product-analytics.js';
import { catalogGenerationContext } from './product-context.js';
import { catalogPreview } from './web-catalog.js';

const running = new Map();
const day = 86400000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const expired = () => fail(404, 'Срок предложения истёк. Повтори поиск по названию.');
export const validDishName = q => typeof q === 'string' && q.length <= 100 && /^[\p{L}][\p{L}\p{M}\d '’-]+$/u.test(q) && q.trim().length >= 2;

db.exec(`CREATE TABLE IF NOT EXISTS catalog_generation_offers (
  id TEXT PRIMARY KEY REFERENCES search_offers(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'offered', attempt INTEGER NOT NULL DEFAULT 0,
  suggestion_id TEXT, error TEXT, error_status INTEGER
);
CREATE INDEX IF NOT EXISTS search_offers_user_query ON search_offers(user_id,query,created_at)`);

export function generationAccessText(userId) {
  if (getSubscriptionAccess(userId).active) return 'Создание с ИИ входит в твой доступ.';
  if (getFirstRecipeStatus(userId).available) return 'Можно составить первый рецепт. Для открытия ингредиентов и шагов понадобится пробный период или подписка.';
  return 'Для создания и открытия рецепта нужен действующий пробный период или подписка.';
}

export function offerForMissingDish(userId, query) {
  // A repeated submit or alternate entry for the same title reopens the same operation.
  const prior = db.prepare(`SELECT s.id FROM search_offers s JOIN catalog_generation_offers g USING(id)
    WHERE user_id=? AND query=? AND created_at>? ORDER BY created_at DESC LIMIT 1`).get(userId, query, new Date(Date.now()-day).toISOString());
  if (prior) return prior.id;
  const ref = createSearchOffer(userId, query);
  db.prepare('INSERT INTO catalog_generation_offers(id) VALUES(?)').run(ref);
  generationEvent(userId,ref,'issued');
  return ref;
}

export function generationEvent(userId, ref, phase, durationMs = null) {
  recordProduct(userId, 'catalog_generation', { id: 'catalog-ai-'+ref+'-'+phase, flowId:ref, detail:{phase}, durationMs });
}
function owned(userId, ref) {
  const offer = getSearchOffer(userId, ref);
  const row = offer && db.prepare('SELECT * FROM catalog_generation_offers WHERE id=?').get(ref);
  if (!row) throw expired();
  return {...offer,...row};
}
function suggestionFor(userId, offer) {
  const value = getRecipeSuggestion(userId, offer.suggestion_id);
  if (!value) throw expired();
  return value;
}
export function generationView(userId, ref) {
  const offer = owned(userId, ref);
  if (offer.state === 'ready') {
    const s = suggestionFor(userId, offer);
    if (!getSubscriptionAccess(userId).active) {
      return {state:'locked', title:s.recipe.title, access:generationAccessText(userId)};
    }
    assertFirstRecipeReadable(userId);
    assertSuggestionCurrent(userId, s);
    return {state:'ready', recipe:s.recipe, saved:Boolean(s.recipeId)};
  }
  if (offer.state === 'running' && !running.has(ref)) return {state:'interrupted', message:'Подготовка прервалась. Уточни поиск. Повторный запуск по этой кнопке закрыт.'};
  return {state:offer.state, attempt:offer.attempt, message:offer.error, access:generationAccessText(userId)};
}

export async function generateMissingDish(userId, ref, attempt = 0, generate = suggestForEmptySearch) {
  const offer = owned(userId, ref);
  generationEvent(userId, ref, 'clicked');
  if (offer.state === 'running' || offer.state === 'ready') {
    if (running.has(ref)) await running.get(ref);
    return generationView(userId, ref);
  }
  if (attempt !== offer.attempt || !['offered','failed'].includes(offer.state)) return generationView(userId, ref);
  if (catalogPreview(new URLSearchParams({q:offer.query})).total) throw fail(409,'Блюдо появилось в каталоге. Повтори бесплатный поиск.');
  try { requireRecipeEntry(userId); rateLimit('ai:'+userId,8,60000); }
  catch (error) { generationEvent(userId, ref, error.status === 402 ? 'denied' : 'limited'); throw error; }
  const claimed = db.prepare("UPDATE catalog_generation_offers SET state='running', attempt=attempt+1, error=NULL WHERE id=? AND state=? AND attempt=?").run(ref, offer.state, attempt);
  if (!claimed.changes) return generationView(userId, ref);
  const start = Date.now();
  generationEvent(userId, ref, 'started');
  const task = catalogGenerationContext.run(ref, async () => {
    try {
      const suggestion = await generate(userId, offer.query, { catalogRef:ref });
      db.prepare("UPDATE catalog_generation_offers SET state='ready',suggestion_id=? WHERE id=?").run(suggestion.id,ref);
      generationEvent(userId, ref, 'ready', Date.now()-start);
    } catch (error) {
      const refused = error.code === 'RECIPE_SAFETY_REFUSAL' || error.errorCode === 'provider_refusal';
      const denied = error.status === 402;
      const message = refused || denied || error.status === 422 ? error.message : 'Не удалось составить рецепт. Можно повторить попытку или уточнить поиск.';
      db.prepare('UPDATE catalog_generation_offers SET state=?,error=?,error_status=? WHERE id=?')
        .run(denied?'offered':refused?'refused':'failed', message, error.status || 503, ref);
      generationEvent(userId, ref, denied?'denied':refused?'refused':'failed', Date.now()-start);
      if (denied) throw error;
    }
  });
  running.set(ref, task);
  try { await task; return generationView(userId, ref); } finally { running.delete(ref); }
}

export function saveGeneratedDish(userId, ref) {
  const offer = owned(userId, ref);
  if (offer.state !== 'ready') throw fail(409,'Рецепт ещё не готов.');
  if (generationView(userId, ref).state !== 'ready') throw fail(402, generationAccessText(userId));
  const result = saveRecipeSuggestion(userId, offer.suggestion_id);
  if (!result) throw expired();
  generationEvent(userId, ref, 'saved');
  return {saved:true, recipeId:result.id};
}

