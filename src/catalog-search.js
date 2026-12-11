// Only free text uses these equivalents. Product, diet and exclusion filters
// evaluate the original ingredients independently in web-catalog.js.
const aliases = new Map();
for (const group of [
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
  'картофель картофеля картофелем картошка картошки картошкой картошку',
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
const tokens = value => String(value ?? '').normalize('NFKC').toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}]+/gu) ?? [];
const connectors = new Set(['и', 'с', 'со', 'в', 'во', 'из', 'на', 'по', 'под', 'для', 'к']);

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
  const rows = entries.map(recipe => {
    const title = tokens(recipe.title);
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
    const all = tokens(raw);
    const words = [...new Set(all.filter(w => !connectors.has(w)))];
    if (!words.length) return [];
    const direct = search(words, all.join(' '));
    if (direct.length) return direct;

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
