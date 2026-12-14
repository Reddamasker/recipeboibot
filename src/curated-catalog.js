import first from './collection-1.json' with { type: 'json' };
import second from './collection-2.json' with { type: 'json' };
import third from './collection-3.json' with { type: 'json' };
import fourth from './collection-4.json' with { type: 'json' };
import fifth from './collection-5.json' with { type: 'json' };

// IDs come from the source permalink, never the order of the selection.
// Total includes the preparation interval. Nutrition is estimated per portion.
function toRecipe({id,title,url,category,cuisine,servings,prep,total,items,steps,macros}) {
  const key = 'vkuso-' + id;
  const [calories, protein, fat, carbs] = macros;
  const ingredients = items.map(([name, quantity, unit, comment]) =>
    ({ name, raw:name, quantity, unit, ...(comment ? {comment} : {}) }));
  const products = ingredients.filter(i => !/^(?:вода|соль|масло растительное|специи|перец черный)/iu.test(i.name));
  return {
    id: 'seed:' + key, title, sourceName: 'Вкусо.ру', sourceUrl: url,
    description: 'В составе — ' + products.slice(0, 4).map(i=>i.name).join(', ') + '.',
    prepMinutes: prep, cookMinutes: total - prep, servings,
    tags: [category.toLowerCase()], cuisines: [cuisine], ingredients,
    steps: steps.map((text, i) => ({position:i+1, text})),
    thumbnailUrl: '/assets/dinner/' + key + '.jpg', imageGenerated: true,
    origin: 'seed', userSaved: false,
    nutrition: { calories, protein, fat, carbs, basis:'serving', source:'calculated',
      servings, weightGrams:null,
      assumptions:['Оценка на порцию по среднему составу продуктов. Масса штучных продуктов и мер объёма приблизительная.'] }
  };
}

export const CURATED_RECIPES = Object.freeze([first,second,third,fourth,fifth].flat().map(toRecipe));
