'use strict';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const recipes = JSON.parse($('#recipes').textContent);
const picker = $('#lp-messenger-picker');
for (const trigger of $$('[data-messenger-picker]')) {
  trigger.addEventListener('click', () => picker.showModal());
}
for (const dialog of $$('dialog')) {
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    const rect = dialog.getBoundingClientRect();
    if (event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom)) dialog.close();
  });
}
$('a[href="#price"]')?.addEventListener('click', () => { $('#price').open = true; });
if (location.hash === '#price') $('#price').open = true;
const number = n => n.toLocaleString('ru-RU', {maximumFractionDigits:2});

if ($('#film')) {
  const film = $('#film');
  const video = film.querySelector('video');
  for (const trigger of $$('[data-play]')) trigger.addEventListener('click', () => {
    film.showModal();
    video.play().catch(() => { /* The native play control remains available. */ });
  });
  film.addEventListener('close', () => video.pause());
  let portions = 4;
  for (const button of $$('[data-adjust]')) button.addEventListener('click', () => {
    portions = Math.max(1, Math.min(12, portions + Number(button.dataset.adjust)));
    $('#portion').textContent = portions + (portions === 1 ? ' порция' : portions < 5 ? ' порции' : ' порций');
    for (const e of $$('[data-grams]')) e.textContent = number(Number(e.dataset.grams)*portions/4)+' г';
    $('[data-adjust="-1"]').disabled = portions === 1;
    $('[data-adjust="1"]').disabled = portions === 12;
  });
}

function node(tag, value) {
  const el = document.createElement(tag);
  if (value !== undefined) el.textContent = value;
  return el;
}
if ($('#reader')) {
  const reader = $('#reader');
  const input = $('.search input');
  const cards = $$('[data-recipe]');
  const clean = s => s.trim().toLowerCase().replaceAll('ё','е');
  function filter() {
    const value = clean(input.value);
    let shown = 0;
    for (const card of cards) {
      card.hidden = !clean(recipes[card.dataset.recipe].title).includes(value);
      if (!card.hidden) shown++;
    }
    $('#search-status').textContent = !shown ? 'В этом примере такого блюда нет. Попробуй «паста» или «лосось».' : '';
    $('.reset').hidden = !value;
  }
  input.addEventListener('input', filter);
  $('.reset').addEventListener('click', () => { input.value = ''; filter(); input.focus(); });
  for (const card of cards) card.addEventListener('click', () => {
    const r = recipes[card.dataset.recipe];
    const picture = node('img');
    picture.src = card.querySelector('img').src;
    picture.alt = '';
    const body = node('div');
    body.className = 'reader-body';
    const name = node('h2', r.title);
    name.id = 'recipe-title';
    const ingredients = node('ul');
    for (const [ingredient, amount, unit] of r.ingredients) {
      const row = node('li', ingredient);
      row.append(node('span', number(amount)+' '+unit));
      ingredients.append(row);
    }
    const steps = node('ol');
    for (const step of r.steps) steps.append(node('li',step));
    body.append(name, node('p', r.minutes+' мин · '+r.portions+(r.portions<5?' порции':' порций')),
      node('h3','Ингредиенты'),ingredients,node('h3','Приготовление'),steps);
    $('.recipe-inside').replaceChildren(picture,body);
    reader.showModal();
    reader.scrollTop = 0;
  });
}

if ($('#groceries')) {
  const choices = $$('.day input');
  const picked = new Map();
  const categories = [
    ['Овощи и зелень', ['томаты','лук','морковь','огурцы','капуста','листья салата','болгарский перец','чеснок','шампиньоны','имбирь']],
    ['Мясо и рыба', ['филе лосося','говядина для быстрой жарки','куриное филе','свинина для жарки']],
    ['Молочные продукты и яйца', ['твёрдый сыр','сметана','яйца']],
    ['Бакалея', []]
  ];
  function updateList() {
    const groups = categories.map(() => new Map());
    const selected = choices.filter(e => e.checked);
    $('.toggle-all').textContent = selected.length === choices.length ? 'Убрать все' : 'Выбрать все';
    for (const choice of selected) {
      const dish = recipes[choice.value];
      for (const [ingredient, amount, unit] of dish.ingredients) {
        if (ingredient === 'вода') continue;
        const index = categories.findIndex(([, items]) => items.includes(ingredient));
        const group = groups[index < 0 ? groups.length-1 : index];
        const amounts = group.get(ingredient) || new Map();
        amounts.set(unit, (amounts.get(unit) || 0) + amount*2/dish.portions);
        group.set(ingredient, amounts);
      }
    }
    const list = $('#groceries');
    list.replaceChildren();
    if (!selected.length) list.append(node('p','Выбери хотя бы один ужин, чтобы увидеть продукты.'));
    const available = new Set();
    groups.forEach((g,index) => {
      if (!g.size) return;
      list.append(node('h4',categories[index][0]));
      for (const [key, amounts] of g) {
        const total = [...amounts].map(([unit,amount]) => number(amount)+' '+unit).join(' + ');
        const label = node('label');
        const field = node('input');
        field.type = 'checkbox';
        available.add(key);
        field.checked = picked.get(key) === total;
        if (!field.checked) picked.delete(key);
        field.addEventListener('change', () => {
          if (field.checked) picked.set(key,total); else picked.delete(key);
          count();
        });
        label.append(field,node('span',key),node('b',total));
        list.append(label);
      }
    });
    for (const key of picked.keys()) if (!available.has(key)) picked.delete(key);
    count();
  }
  function count() {
    const n = $$('#groceries input').length;
    $('#count').textContent = n ? 'Взято '+picked.size+' из '+n : 'Нет блюд';
  }
  choices.forEach(e => e.addEventListener('change', updateList));
  $('.toggle-all').addEventListener('click', () => {
    const checked = choices.some(e => !e.checked);
    choices.forEach(e => { e.checked = checked; });
    updateList();
  });
  updateList();
}
