(() => {
  'use strict';
  const $=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)];
  const D=FamilyMenuData, E=FamilyMenuEngine.withPrices(snapshot,Date.parse(snapshot.asOf)), state=E.fresh();
  const names=['Понедельник','Вторник','Среда','Четверг','Пятница','Суббота','Воскресенье'];
  const colors=['#d62528','#158a46','#db2340','#ec671b','#da8209','#bf2026','#eab000','#db213d','#124587','#178744','#467337','#315eee','#f24673'];
  const rub=n=>Number.isSafeInteger(n)?(n/100).toLocaleString('ru-RU',{minimumFractionDigits:n%100?2:0,maximumFractionDigits:2})+' ₽':'—';
  const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const icon=id=>`<svg aria-hidden="true"><use href="#${id}"/></svg>`;
  const mark=i=>`<span class="icon" style="color:${colors[i]}">${setupShopMark(i)}</span>`;
  let count=3, shop=6, day=0;
  $('#shop').innerHTML=E.stores.map((name,i)=>`<option value="${i}">${name}</option>`).join('');
  $('#marks').innerHTML=[0,1,2,6,7,9,12,3,4,5,8,10,11].map(i=>
    `<button type="button" data-store="${i}">${mark(i)}${E.stores[i]}</button>`).join('');
  $('#days').innerHTML=E.days.map((d,i)=>`<button type="button" aria-label="${names[i]}" data-day="${i}">${d}</button>`).join('');
  function render() {
    state.counts=state.plan.map(row=>row.map(()=>count));
    const b=E.basket(state,shop), costs=E.mealShares(state,shop)?.[day];
    $('#shop').value=shop;
    $('#people').textContent=count;
    all('[data-adjust]').forEach(btn=>{btn.disabled=count+Number(btn.dataset.adjust)<1 || count+Number(btn.dataset.adjust)>6;});
    all('[data-store]').forEach(btn=>btn.setAttribute('aria-pressed',String(Number(btn.dataset.store)===shop)));
    all('[data-day]').forEach(btn=>btn.setAttribute('aria-pressed',String(Number(btn.dataset.day)===day)));
    $('#date').textContent=names[day];
    $('#store').innerHTML=mark(shop)+E.stores[shop];
    $('#status').textContent=b.missing?'Цены на продукты':'Продукты на семь дней';
    $('#total').textContent=b.missing?`${b.found} из ${b.required}`:rub(b.cost);
    $('#split').textContent=b.missing?'Для итога не хватает цен. Посмотрите список или выберите другую сеть.':
      `Сейчас ${rub(b.a)} · К пятнице ${rub(b.b)}`;
    $('#region').textContent=(shop===9?'Общие цены «ВкусВилла». Город и наличие не подтверждены.':
      shop===12?'«Самокат», Москва, Театральная площадь, 1.':'Москва.')+' Расчёт на 18.12.2026, без доставки и домашних запасов.';
    $('#dishes').innerHTML=state.plan[day].map((id,i)=>`<button type="button" class="dish" data-dish="${id}">
      <img src="${pictures[id]}" alt=""><span><small>${E.menus[i]} · ${D.minutes[id]} мин</small><b>${D.dishes[id][0]}</b></span>
      <strong>${rub(costs?.[i])}</strong>${icon('chevron')}</button>`).join('');
    $('#day-total').innerHTML=`<span>За день<small>${count} ${count===1?'порция':count<5?'порции':'порций'} на блюдо</small></span><b>${costs?rub(costs.reduce((x,y)=>x+y,0)):'Нет итога'}</b>`;
    $('#explainer').textContent=b.missing?'Рецепты доступны. Стоимость блюд появится при полной корзине.':
      'Цена блюда — его доля в недельной закупке. Нажмите на блюдо, чтобы открыть рецепт.';
  }
  function show(html){
    $('#content').innerHTML=html;
    $('#reader').showModal();
    $('#reader').scrollTop=0;
  }
  function recipe(id) {
    const [name,parts]=D.dishes[id];
    const rows=Object.entries(parts).map(([k,n])=>`<li><span>${D.items[k].name}</span><b>${n*count} ${D.items[k].unit}</b></li>`);
    show(`<img class="cover" alt="" src="${pictures[id]}"><div class="inside"><h2 id="title">${name}</h2>
      <p>${D.minutes[id]} мин · Порций на блюдо — ${count}</p><ul>${rows.join('')}</ul><h3>Как приготовить</h3><p>${D.guide[id]}</p></div>`);
  }
  function list() {
    const b=E.basket(state,shop);
    const lines=b.rows.map(r=>{
      const pack=r.pack;
      const desc=r.missing?'Нет подтверждённой цены':`${esc(pack.label)}<br>
        ${pack.size?`${r.first+r.next} уп. × ${rub(pack.cost)}`:`${r.first+r.next} г · ${rub(pack.cost)}/кг`} ·
        <a target="_blank" rel="noopener noreferrer" href="${esc(pack.u)}">${new URL(pack.u).hostname}</a> · ${esc(pack.age)}`;
      return `<li><span>${D.items[r.k].name}<small>${desc}</small></span><b>${r.missing?'—':rub(r.a+r.b)}</b></li>`;
    });
    show(`<div class="inside"><h2 id="title">Список покупок</h2><p>${E.stores[shop]} · ${b.missing?`Есть цены на ${b.found} из ${b.required}`:rub(b.cost)}</p>
      <p class="fine">${esc($('#region').textContent)}${shop===12?' Для капусты 1–1,5 кг взят минимальный вес.':''}</p>
      <ul>${lines.join('')}</ul></div>`);
  }
  $('#marks').addEventListener('click',e=>{
    const button=e.target.closest('[data-store]');
    if(!button)return;
    shop=Number(button.dataset.store);
    render();
    $('#example').scrollIntoView();
    $('#shop').focus({preventScroll:true});
  });
  $('#shop').addEventListener('change',e=>{shop=Number(e.target.value);render();});
  all('[data-day]').forEach(btn=>btn.addEventListener('click',()=>{day=Number(btn.dataset.day);render();}));
  all('[data-adjust]').forEach(btn=>btn.addEventListener('click',()=>{
    count=Math.min(6,Math.max(1,count+Number(btn.dataset.adjust)));render();
  }));
  $('#dishes').addEventListener('click',e=>{
    const button=e.target.closest('[data-dish]');
    if(button)recipe(Number(button.dataset.dish));
  });
  $('#show-list').addEventListener('click',list);
  $('#reader').addEventListener('click',e=>{if(e.target===$('#reader'))$('#reader').close();});
  all('[data-step]').forEach((btn,i)=>btn.addEventListener('click',()=>{
    all('[data-step]').forEach(el=>el.setAttribute('aria-pressed',String(el===btn)));
    all('.stage img').forEach((el,j)=>{el.hidden=i!==j;});
  }));
  render();
})();
