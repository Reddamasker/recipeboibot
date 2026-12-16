import { rateLimit } from './rate-limit.js';
import { db, createSearchOffer, getSearchOffer, getRecipe, getRecipeSuggestion, saveRecipeSuggestion } from './db.js';
import { ensureSuggestionImage, suggestionImagePending } from './recipe-images.js';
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
  suggestion_id TEXT, error TEXT
);
CREATE INDEX IF NOT EXISTS search_offers_user_query ON search_offers(user_id,query,created_at)`);

export function generationAccessText(userId) {
  if (getSubscriptionAccess(userId).active) return 'Создание с ИИ входит в твой доступ.';
  if (getFirstRecipeStatus(userId).available) return 'Можно составить первый рецепт. Для открытия ингредиентов и шагов понадобится пробный период или подписка.';
  return 'Для создания и открытия рецепта нужен действующий пробный период или подписка.';
}

export function offerForMissingDish(userId, query) {
  // A repeated submit or alternate entry for the same title reopens the same operation.
  const prior = db.prepare(`SELECT s.id,g.state,g.suggestion_id FROM search_offers s JOIN catalog_generation_offers g USING(id)
    WHERE user_id=? AND query=? AND created_at>? ORDER BY created_at DESC LIMIT 1`).get(userId, query, new Date(Date.now()-day).toISOString());
  if (prior && prior.state!=='ready') return prior.id;
  if (prior) {
    const saved=getRecipeSuggestion(userId,prior.suggestion_id);
    if (saved) {
      try { assertSuggestionCurrent(userId,saved); return prior.id; }
      catch (error) { if(error.status!==422)throw error; }
    }
  }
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
export function generationView(userId, ref) {
  const offer = owned(userId, ref);
  if (offer.state === 'ready') {
    const s = getRecipeSuggestion(userId,offer.suggestion_id);
    if(!s)return {state:'stale',message:'Срок карточки истёк. Повтори поиск.'};
    if (!getSubscriptionAccess(userId).active) {
      return {state:'locked', title:s.recipe.title, access:generationAccessText(userId)};
    }
    assertFirstRecipeReadable(userId);
    try { assertSuggestionCurrent(userId,s); }
    catch(error) {
      if(error.status!==422)throw error;
      return {state:'stale',message:'Настройки питания изменились. Повтори поиск с текущими условиями.'};
    }
    // A cover finishing after Save is written straight to the personal recipe.
    const saved = s.recipeId && getRecipe(userId,s.recipeId);
    if (saved?.thumbnailUrl) s.recipe.thumbnailUrl = saved.thumbnailUrl;
    return {state:'ready', recipe:s.recipe, saved:Boolean(saved), recipeId:saved?.id || null,
      imagePending:!s.recipe.thumbnailUrl && suggestionImagePending(s.id)};
  }
  if (offer.state === 'running' && !running.has(ref)) return {state:'interrupted', message:'Подготовка прервалась. Уточни поиск. Повторный запуск по этой кнопке закрыт.'};
  return {state:offer.state, attempt:offer.attempt, message:offer.error, access:generationAccessText(userId)};
}

export function pendingCatalogCover(userId, recipeId) {
  const row = db.prepare(`SELECT g.id, g.suggestion_id FROM recipe_suggestions s
    JOIN catalog_generation_offers g ON g.suggestion_id=s.id
    WHERE s.recipe_id=? AND s.user_id=? AND g.state='ready' LIMIT 1`).get(recipeId,userId);
  return row && suggestionImagePending(row.suggestion_id) ? row.id : null;
}

export async function generateMissingDish(userId, ref, attempt = 0, generate = suggestForEmptySearch, generateImage) {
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
      // Only the explicit, claimed generation starts an image request. Reading
      // the result, polling its cover or saving it never spends another call.
      if (!suggestion.recipe.thumbnailUrl) {
        void ensureSuggestionImage(userId, suggestion, {generate:generateImage}).catch(()=>{});
      }
    } catch (error) {
      const refused = error.code === 'RECIPE_SAFETY_REFUSAL' || error.errorCode === 'provider_refusal';
      const denied = error.status === 402;
      const message = refused || denied || error.status === 422 ? error.message : 'Не удалось составить рецепт. Можно повторить попытку или уточнить поиск.';
      db.prepare('UPDATE catalog_generation_offers SET state=?,error=? WHERE id=?')
        .run(denied?'offered':refused?'refused':'failed', message, ref);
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
  const view = generationView(userId,ref);
  if (view.state === 'locked') throw fail(402, generationAccessText(userId));
  if (view.state !== 'ready') throw fail(409,view.message || 'Повтори поиск.');
  const result = saveRecipeSuggestion(userId, offer.suggestion_id, () => generationEvent(userId, ref, 'saved'));
  if (!result) throw expired();
  return {saved:true, recipeId:result.id};
}

