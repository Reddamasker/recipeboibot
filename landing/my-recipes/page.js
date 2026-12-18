(() => {
  const picker = document.getElementById('lp-messenger-picker');
  if (!picker?.showModal) return; // #start contains both direct bot links.
  const general = picker.querySelector('.general-choice');
  const catalog = picker.querySelector('.catalog-choice');

  for (const link of document.querySelectorAll('[data-messenger-picker]')) {
    link.setAttribute('aria-haspopup', 'dialog');
    link.setAttribute('aria-controls', picker.id);
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) return;
      if (document.visibilityState !== 'visible') return;
      event.preventDefault();
      if (picker.open) return;
      const showCatalog = link.dataset.messengerPicker === 'catalog';
      general.hidden = showCatalog;
      catalog.hidden = !showCatalog;
      picker.setAttribute('aria-labelledby', showCatalog ? 'catalog-title' : 'picker-title');
      picker.showModal();
      picker.scrollTop = 0;
    });
  }
  picker.addEventListener('click', event => {
    if (event.target === picker) picker.close();
  });
})();
