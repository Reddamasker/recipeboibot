(() => {
  'use strict';
  let cooking = null;
  const dispose = () => { cooking?.close(); cooking = null; };
  function normalize(recipe) { return { ...recipe, thumbnailUrl: recipe.image, totalMinutes: recipe.minutes }; }
  function render(element, recipe, { backUrl, notify, action = () => {}, detail = () => ({}) }) {
    dispose(); document.title = recipe.title + ' — Твои рецепты';
    if (recipe.locked) {
      element.innerHTML = '<section class="recipe-detail catalog-recipe catalog-preview"><div class="detail-media"><a class="back" data-route>← В каталог</a></div><div class="detail-heading"><h1 id="recipe-title" tabindex="-1"></h1></div></section><div class="catalog-page-actions" data-catalog-extras></div>';
      const media = element.querySelector('.detail-media');
      if (recipe.image && /^\/assets\//.test(recipe.image)) {
        const image = document.createElement('img');
        image.src = recipe.image;
        image.alt = '';
        media.prepend(image);
      } else media.classList.add('no-preview');
      element.querySelector('.back').href = backUrl;
      const title = element.querySelector('#recipe-title');
      title.textContent = recipe.title;
      title.focus({ preventScroll: true });
      return element.querySelector('[data-catalog-extras]');
    }
    const normalized = normalize(recipe);
    const emit = (name, extra = {}) => { try { window.RecipeAnalytics?.event(name, 'catalog', { ...detail(), ...extra }); } catch {} };
    element.innerHTML = `<section class="recipe-detail catalog-recipe">${window.RecipeDetail.render(normalized)}</section><div class="catalog-page-actions" data-catalog-extras></div>`;
    const back = element.querySelector('.detail-back'); back.dataset.route = ''; back.dataset.backUrl = backUrl;
    element.querySelector('#recipe-title').focus({ preventScroll: true });
    element.querySelector('#share').addEventListener('click', async event => {
      const button = event.currentTarget; if (button.disabled) return;
      const page = detail().pageId, started = Date.now(), current = () => element.contains(button) && page === detail().pageId;
      action('share'); button.disabled = true; button.textContent = 'Готовлю ссылку…';
      try {
        const url = location.origin + location.pathname, text = `Смотри рецепт «${recipe.title}»`;
        if (navigator.share) await navigator.share({ title: recipe.title, text, url });
        else { await navigator.clipboard.writeText(url); if (current()) notify('Ссылка скопирована'); }
        if (current()) emit('catalog_share', { durationMs: Math.min(86400000,Date.now() - started) });
      } catch (error) {
        if (current()) { action(error?.name === 'AbortError' ? 'share_cancel' : 'share_error'); if (error?.name !== 'AbortError') notify('Не удалось поделиться рецептом. Попробуйте ещё раз.'); }
      } finally { button.disabled = false; button.textContent = 'Поделиться'; }
    });
    element.querySelector('#cook').addEventListener('click', () => {
      if (cooking?.element.isConnected) return;
      cooking = window.RecipeCooking.open(normalized, { onAction: action });
    });
    return element.querySelector('[data-catalog-extras]');
  }
  window.CatalogRecipe = Object.freeze({ render, normalize, dispose });
})();
