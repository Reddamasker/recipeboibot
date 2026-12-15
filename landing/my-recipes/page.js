(() => {
  const picker = document.getElementById('lp-messenger-picker');
  if (!picker?.showModal) return; // The links still work without dialog support.
  for (const link of document.querySelectorAll('[data-messenger-picker]')) {
    link.setAttribute('aria-haspopup', 'dialog');
    link.setAttribute('aria-controls', picker.id);
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) return;
      picker.showModal();
      event.preventDefault();
    });
  }
  picker.addEventListener('click', event => {
    if (event.target === picker) picker.close();
  });
})();
