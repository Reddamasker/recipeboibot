const meaningful = value => typeof value === 'string' && /\p{L}/u.test(value) && !/^(?:null|undefined|n\/a|не указано|нет данных)[.! ]*$/i.test(value.trim());
export function validateVideoRecipe(recipe) {
  if (!meaningful(recipe?.title) || !recipe.ingredients?.length || !recipe.steps?.length ||
      !recipe.ingredients.every(i => meaningful(i.name) || meaningful(i.raw)) ||
      !recipe.steps.every(s => meaningful(s.text))) {
    throw Object.assign(new Error('В источнике не удалось подтвердить ингредиенты и шаги приготовления.'), { code: 'RECIPE_NOT_FOUND', status: 422 });
  }
}
