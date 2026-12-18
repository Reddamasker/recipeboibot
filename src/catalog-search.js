// Only free text uses these equivalents. Product, diet and exclusion filters
// evaluate the original ingredients independently in web-catalog.js.
const aliases = new Map();
for (const group of [
  'синнабоны синнабон синнабонов синабоны синабон синабонов синобоны синобон',
  'курзе кюрзе',
  'пицца пиццы пиццу пиццей',
  'шарлотка шарлотки шарлотку',
  'кабачки кабачков кабачка кабачковые кабачок',
  'печень печени печенью печенка печенки',
  'голень голени голенью голеней',
  'аэрогриль аэрогриля аэрогриле',
  'отбивная отбивные отбивных',
  'грибы грибами грибов грибной грибная',
  'духовка духовки духовке',
  'сковорода сковороды сковороде',
  'тарталетки тарталетках тарталеток',
  'тыква тыквой тыквы тыквенный тыквенная',
  'суп супа супы супов',
  'креветки креветками креветок',
  'винегрет винегрета венегрет',
  'солянка солянки солянку',
  'огурцы огурцами огурцов огурец огурцом',
  'капуста капусты капусту капустой',
  'фарш фаршем фарша',
  'говядина говядины говядиной говяжий говяжья',
  'свинина свининой свинины свинину свиной свиное свиные свиных свиными свиная свиного свиную свиным',
  'ребра ребер ребрами ребрах ребрышки ребрышек ребрышками ребрышках ребрышка ребрышко ребро',
  'яблоко яблоки яблоками яблок яблочная',
  'вафли вафель вафля',
  'чебуреки чебурек чебуреков',
  'блины блин блина блинов блинчик блинчики блинчиков блинчика',
  'оладьи оладья оладий оладушки оладушек оладушков оладки',
  'сырники сырник сырников сырнички сырничков',
  'драники драник драников деруны дерун дерунов',
  'котлеты котлета котлет котлетки котлетка',
  'пельмени пельмень пельменей пельмешки',
  'голубцы голубец голубцов',
  'борщ борща борш борщь',
  'салат салата салаты салатик салатика салатов',
  'селедка селедки селедкой сельдь сельди сельдью',
  'шуба шубой шубе шубу',
  'картофель картофеля картофелем картофелю картофеле картошка картошки картошкой картошку картошке картошечка картошечкой',
  'помидор помидоры помидоров помидорами томат томаты томатов томатами',
  'гречка греча гречки гречкой гречку',
  'морковь морковка моркови морковью морковкой',
  'курица курицы курицей курицу куриный куриная куриные куриное куриного',
  'молоко молока молоке молоком',
  'кефир кефира кефире кефиром',
  'творог творога творогом творожный творожная творожные',
  'сыр сыра сыром сыры сыров',
  'рис риса рисом рисе',
]) {
  const forms = group.split(' ');
  for (const word of forms) aliases.set(word, forms[0]);
}
const key = word => aliases.get(word) ?? word;
export const catalogWord = key;
const tokens = value => String(value ?? '').normalize('NFKC').toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}]+/gu) ?? [];
const connectors = new Set(['и', 'с', 'со', 'в', 'во', 'из', 'на', 'по', 'под', 'для', 'к']);

// Whole phrases only. Baking a fish is not interchangeable with baking
// any ingredient, and a prepared dough is not a dough recipe.
const alternateNames = new Map([
  ['Пышные оладьи на кефире', ['оладьи']],
  ['Домашняя пицца с томатами и сыром', ['пицца']],
  ['Рыба с картофелем в духовке', ['рыба запеченная', 'запеченная рыба', 'рыба в духовке']],
  ['Пельмени с говядиной', ['тесто для пельменей', 'тесто для домашних пельменей', 'тесто для пельменей домашних']],
  ['Чебуреки со свининой и говядиной', ['тесто для чебуреков', 'заварное тесто для чебуреков',
    'тесто для чебуреков пузырчатое хрустящее', 'чебуреки с фаршем на сковороде сочные']],
  ['Картофель по-деревенски', ['картошка по деревенски в духовке', 'картофель по деревенски в духовке с корочкой']],
  ['Квашеная капуста по-домашнему', ['засолка капусты', 'как квасить капусту', 'как заквасить капусту']],
  ['Венские вафли из рисовой муки', ['вафли в вафельнице']],
  ['Белокочанная капуста кружками в духовке', ['стейк из белокочанной капусты','капустный стейк']],
  ['Селёдка под шубой', ['селедка под шубой классический', 'салат селедка под шубой классический']],
  ['Отбивные из свинины', ['отбивные из свинины на сковороде сочные и нежные','отбивные из свинины на сковороде']],
  ['Макароны по-флотски', ['макароны по флотски с фаршем на сковороде','макароны по флотски с фаршем']],
  ['Тарталетки с копченой курицей и шампиньонами', ['тарталетки с начинкой простые и вкусные']],
  ['Яблочная шарлотка', ['шарлотка', 'шарлотки', 'шарлотку', 'шарлотка с яблоками', 'шарлотка с яблоками в духовке пышная простой', 'шарлотка с яблоками в духовке пышная',
    'шарлотка с яблоками в духовке', 'шарлотка из яблок классический в духовке']],
  ['Сырники из творога', ['сырники из творога классический на сковороде пышные', 'сырники из творога классический на сковороде','сырники из творога на сковороде пышные и вкусные']],
  ['Солянка сборная мясная', ['солянка сборная мясная классическая']],
  ['Рассольник с перловкой', ['рассольник классический с перловкой и огурцами']],
  ['Картофельные драники', ['драники', 'драники из картофеля на сковороде', 'драники картофельные классический на сковороде']],
  ['Домашние оладьи из кабачков с укропом и чесноком', ['оладьи из кабачков на сковороде самый вкусный и простой']],
  ['Ленивые вареники с творогом', ['ленивые вареники с творогом очень вкусные']],
  ['Синнабоны с корицей и кремом из маскарпоне', ['булочки с корицей', 'булочки синнабон']],
  ['Сырный суп с плавленым сыром и картофелем', ['сырный суп с плавленным сыром']],
  ['Тушёная капуста с томатной пастой на сковороде', ['тушеная капуста классический на сковороде']],
  ['Кляр для рыбы на молоке и хек на сковороде', ['кляр для рыбы для жарки на сковороде']],
  ['Дрожжевое тесто для пиццы на воде', ['тесто для пиццы в духовке']],
  ['Салат крабовый с кукурузой и огурцом', ['салат с крабовыми палочками']],
]);
// Keep regional single-word names distinct when choosing the featured recipe.
const phraseKey = words => words.length === 1 ? words[0] : words.map(key).filter(w => !connectors.has(w)).join(' ');

// One missing, extra, substituted or transposed character. No quadratic
// distance matrix and no fuzzy interpretation of short words or numbers.
function oneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  if (a.length > b.length) return oneEdit(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function field(words) {
  return { words, keys: new Set(words.map(key)) };
}
function match(field, word) {
  if (field.words.includes(word)) return 3;
  if (field.keys.has(key(word))) return 2;
  // Keep partial typing, but never find «уха» in «сухари».
  return word.length >= 3 && !aliases.has(word) && field.words.some(w => w.startsWith(word)) ? 1 : 0;
}

export function createCatalogSearchIndex(entries) {
  const equivalents = new Map();
  const rows = entries.map(recipe => {
    const title = tokens(recipe.title);
    for (const name of alternateNames.get(recipe.title) ?? []) {
      equivalents.set(phraseKey(tokens(name)), recipe);
    }
    return { recipe, name: title.join(' '), title: field(title),
      ingredients: field(tokens(recipe.ingredients.map(i => i.name).join(' '))),
      description: field(tokens(recipe.description)) };
  });
  const vocabulary = [...new Set(rows.flatMap(r => r.title.words))].filter(w => /^[а-я]{5,32}$/u.test(w));
  const known = new Set();
  for (const row of rows) {
    for (const source of [row.title, row.ingredients, row.description]) {
      for (const word of source.keys) known.add(word);
    }
  }

  function search(words, phrase) {
    const results = [];
    for (const row of rows) {
      let inTitle = 0, quality = 0, productHits = 0;
      for (const word of words) {
        const titleHit = match(row.title, word);
        if (titleHit) { inTitle++; quality += titleHit; }
        else if (match(row.ingredients, word)) productHits++;
        else if (!match(row.description, word)) { inTitle = -1; break; }
      }
      if (inTitle < 0) continue;
      results.push({ recipe: row.recipe, exact: row.name === phrase, inTitle, quality, productHits,
        starts: key(row.title.words[0]) === key(words[0]), length: row.name.length });
    }
    results.sort((a, b) => b.exact - a.exact || b.inTitle - a.inTitle || b.quality - a.quality ||
      b.starts - a.starts || b.productHits - a.productHits ||
      (a.inTitle === words.length ? a.length - b.length : 0) ||
      Number(Boolean(b.recipe.image)) - Number(Boolean(a.recipe.image)));
    return results.map(r => r.recipe);
  }

  return query => {
    const raw = String(query ?? '').trim().slice(0, 160);
    if (!raw) return entries;
    const all = tokens(raw.replace(/(?<![а-яё])(?:рецепт(?:ы|а|ов)?|пошагов(?:ый|ая|ые|о)|с фото|в домашних условиях)(?![а-яё])/giu, ' '));
    const words = [...new Set(all.filter(w => !connectors.has(w)))];
    if (!words.length) return [];
    const direct = search(words, all.join(' '));
    const equivalent = equivalents.get(phraseKey(all)) ??
      (words.length === 1 && key(words[0]) === 'шарлотка' ? direct.find(r => /ябло/iu.test(r.title)) : null);
    if (equivalent && tokens(direct[0]?.title).join(' ') !== all.join(' ')) {
      const dough = all[0] === 'тесто' && !tokens(equivalent.title).includes('тесто');
      return [equivalent, ...direct.filter(r => r !== equivalent && (!dough || tokens(r.title).includes('тесто')))];
    }
    if (direct.length) return direct;

    // Drop conversational framing only as a fallback. Keep every food,
    // preparation method and restriction in the query.
    const focused = words.filter(w => !/^(?:очень|самый|самые|самая|просто[йе]|простая|простые|вкусно|вкусн(?:ый|ые|ая|ое)|пошагово|как|сделать|приготовить|сготовить|готовить|можно|что|блюда)$/u.test(w));
    if (focused.length && focused.length !== words.length) {
      const matches = search(focused, focused.join(' '));
      if (matches.length) return matches;
    }

    // Correct only one unknown word with an unambiguous title candidate.
    // Resolve against the whole catalog before applying any user filters.
    const unknown = words.filter(w => !known.has(key(w)));
    if (unknown.length !== 1 || !/^[а-я]{5,32}$/u.test(unknown[0])) return [];
    const [typo] = unknown;
    const candidates = vocabulary.filter(w => oneEdit(typo, w));
    if (new Set(candidates.map(key)).size !== 1) return [];
    const correct = word => word === typo ? candidates[0] : word;
    return search(words.map(correct), all.map(correct).join(' '));
  };
}
