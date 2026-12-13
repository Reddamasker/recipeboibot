import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { isDinnerCandidate, scoreCandidate } from './dinner.js';
import { normalizedRecipeTitle } from './recipe-rejection.js';

const dayMs = 86400000;
const nonDinnerTags = new Set(['напиток', 'напитки', 'домашние напитки', 'коктейль', 'алкогольный напиток', 'drink', 'beverage', 'cocktail',
  'десерт', 'dessert', 'заготовка', 'домашняя заготовка', 'заготовки', 'консервация', 'фруктовая нарезка']);
const nonDinnerFoods = new Set(['компот', 'настойка', 'наливка', 'ликер', 'лимонад', 'смузи', 'морс', 'квас', 'кисель', 'латте', 'чай', 'кофе',
  'сироп', 'джем', 'варенье', 'мармелад', 'шарлотка', 'брауни', 'тирамису', 'конфеты', 'соус', 'заправка', 'маринад', 'намазка', 'приправа', 'масло', 'майонез', 'кетчуп', 'тесто']);

function isStandaloneDinner(recipe) {
  if (!isDinnerCandidate(recipe) || recipe.tags?.some(tag => nonDinnerTags.has(normalizedRecipeTitle(tag)))) return false;
  const title = normalizedRecipeTitle(recipe.title), words = title.split(' ');
  // Identify what is being prepared. "Курица в соусе" and "паста с маслом"
  // stay eligible even when the sauce or butter also appears in the tags.
  const head = words.findIndex(word => !/(?:ый|ий|ой|ая|яя|ое|ее|ые|ие)$/u.test(word));
  const food = words[head];
  if (nonDinnerFoods.has(food)) return false;
  if (['капуста', 'огурцы', 'баклажаны', 'овощи', 'помидоры'].includes(food)
    && words.slice(0, head).some(word => /^(?:квашен|малосольн|маринован)/u.test(word))) return false;
  if (['пирог', 'штрудель'].includes(food)) {
    const sweetFilling = words.slice(0, head).some(word => /^(?:яблочн|вишнев|ягодн|шоколадн|бананов)/u.test(word));
    if (sweetFilling || recipe.ingredients.some(item => /ванил(?:ь|ин)/iu.test(item.name || item.raw || item))) return false;
  }
  return true;
}

export function smartWeekDates(start) {
  const monday = typeof start === 'string' && /^20\d\d-\d\d-\d\d$/.test(start) && new Date(start + 'T00:00:00Z');
  if (!monday || monday.getUTCDay() !== 1 || monday.toISOString().slice(0, 10) !== start) {
    throw Object.assign(new Error('Выберите неделю с понедельника.'), { status: 400, code: 'INVALID_WEEK' });
  }
  return Array.from({ length: 7 }, (_, index) => new Date(monday.getTime() + index * dayMs).toISOString().slice(0, 10));
}

export function plannerScore(recipe, context) {
  if (!isStandaloneDinner(recipe)) return null;
  return scoreCandidate(recipe, context);
}

// Equal-scoring dinners rotate between weeks without storing a draft or
// consuming a recommendation/AI quota. Only public cards and owned recipes
// that passed the caller's read gate are supplied here.
export async function weeklyCandidates({ saved, catalog, context, usedTitles, cardMetadata, seed }) {
  const choices = [], titles = new Set(usedTitles.map(normalizedRecipeTitle));
  let yieldAt = performance.now() + 10;
  for (const [recipes, own] of [[saved, true], [catalog, false]]) {
    const ranked = [];
    for (const r of recipes) {
      // Scoring a full library with ingredient exclusions is CPU work. Allow
      // other HTTP requests and bot updates through while building the pool.
      if (performance.now() >= yieldAt) {
        await setImmediate();
        yieldAt = performance.now() + 10;
      }
      const title = normalizedRecipeTitle(r.title);
      if (!title || titles.has(title)) continue;
      const recipe = own ? { ...r, userSaved: true } : r;
      const match = plannerScore(recipe, context);
      if (!match) continue;
      const metadata = own && cardMetadata[r.id];
      ranked.push({ recipe, title, minutes: match.minutes,
        score: match.score + (context.favoriteTitles?.has(title) ? 8 : 0) + (metadata?.rating || 0) + (metadata?.pinned ? 2 : 0),
        tie: createHash('sha256').update(seed + ':' + recipe.id).digest().readUInt32BE() });
    }
    ranked.sort((a, b) => b.score - a.score || a.tie - b.tie);
    for (const { recipe, title, minutes } of ranked) {
      if (titles.has(title)) continue;
      titles.add(title);
      choices.push({ ...(own ? { recipeId: recipe.id } : { catalogId: recipe.id.slice(5) }),
        title: recipe.title, thumbnailUrl: recipe.thumbnailUrl || null, minutes,
        servings: recipe.servings > 0 && recipe.servings <= 100 ? context.portions || recipe.servings : null });
      if (choices.length === 56) return choices;
    }
  }
  return choices;
}
