// The pilot only handles recipes that can be checked line by line without a second model.
const ingredientHeading = /^(?:ингредиенты|продукты|состав)\s*:?$/iu;
const methodHeading = /^(?:приготовление|способ приготовления|шаги)\s*:?$/iu;
const measuredIngredient = /^(?:[-•]\s*)?([\p{L}][\p{L} –-]{0,100}?)\s*(?:[—–:-]\s*|\s+)(\d+(?:[.,]\d+)?)\s*(кг|г|мл|л|шт\.?)$/iu;
const numberedStep = /^(\d+)[.)]\s+(.+)$/u;
const comparable = value => String(value ?? '').normalize('NFKC').toLowerCase()
  .replaceAll('ё', 'е').replace(/\s+/gu, ' ').trim().replace(/[.!]$/u, '');

export function readRecipeEvidence(text) {
  const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  // extractSocialVideoSource wraps a public Instagram caption in these two lines.
  if (lines[0] === 'Подпись автора:' && lines.at(-1) === 'Используй только указанные ингредиенты и действия. Если в подписи несколько отдельных блюд, извлеки первый полный рецепт. Не объединяй ингредиенты и шаги разных блюд.') {
    lines.shift();
    lines.pop();
  }
  const ingredientsAt = lines.findIndex(line => ingredientHeading.test(line));
  const stepsAt = lines.findIndex(line => methodHeading.test(line));
  if (ingredientsAt < 0 || stepsAt <= ingredientsAt + 1 || stepsAt === lines.length - 1) return null;
  const ingredients = [];
  for (const line of lines.slice(ingredientsAt + 1, stepsAt)) {
    const match = measuredIngredient.exec(line);
    if (!match) return null;
    ingredients.push({ name: match[1], quantity: Number(match[2].replace(',', '.')), unit: match[3] });
  }
  const steps = [];
  for (const line of lines.slice(stepsAt + 1)) {
    const match = numberedStep.exec(line);
    if (!match || Number(match[1]) !== steps.length + 1) return null;
    steps.push(match[2]);
  }
  // An extra section before the ingredient list may belong to another dish.
  const heading = lines.slice(0, ingredientsAt);
  if (heading.length > 1 || heading.some(line => ingredientHeading.test(line) || methodHeading.test(line))) return null;
  return { title: heading[0], ingredients, steps };
}

export function matchesRecipeEvidence(recipe, evidence) {
  if (evidence.title && comparable(recipe?.title) !== comparable(evidence.title)) return false;
  if (!Array.isArray(recipe?.ingredients) || recipe.ingredients.length !== evidence.ingredients.length ||
      !Array.isArray(recipe?.steps) || recipe.steps.length !== evidence.steps.length) return false;
  return evidence.ingredients.every((item, index) => {
    const result = recipe.ingredients[index];
    return result?.quantity === item.quantity && comparable(result.name) === comparable(item.name)
      && comparable(result.unit) === comparable(item.unit);
  }) && evidence.steps.every((step, index) => recipe.steps[index]?.position === index + 1
    && comparable(recipe.steps[index].text) === comparable(step));
}
