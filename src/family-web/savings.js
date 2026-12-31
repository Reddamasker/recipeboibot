(() => {
  'use strict';
  const $=s=>document.querySelector(s), E=FamilyMenuEngine, D=FamilyMenuData;
  const name=i=>E.stores[i], mark=i=>FamilyStoreMark(i);
  const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const money=window.familyBerryMoney??(n=>(n/100).toLocaleString('ru-RU',{minimumFractionDigits:n%100?2:0,maximumFractionDigits:2})+' ₽');
  const row=(l,r,c='')=>'<div class="price-row '+c+'"><span>'+l+'</span><b>'+r+'</b></div>';
  const down='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const label=i=>'<span class="chain">'+mark(i)+name(i)+'</span>';
  const title=cart=>name(cart.id)+(cart.other!==undefined?' + '+name(cart.other):'');
  const storeIds=[6,0,1,2,7,3,4,8,5,10,9,11,12];
  function controls(state,area){
    const primary=state.store;
    const ids=storeIds.filter(i=>i!==primary);
    return `<label class="picker"><span class="caption">Основной магазин</span>
      <span class="select-frame">${mark(primary)}<select aria-label="Основной магазин" data-primary>
      ${storeIds.map(i=>'<option value="'+i+'" '+(i===primary?'selected':'')+'>'+name(i)+'</option>').join('')}</select>${down}</span></label>
      <div class="near-title"><div class="caption">Куда ещё удобно зайти?</div><small>Можно выбрать несколько сетей или оставить только основную. Для доставки сравниваем цены товаров без курьерских услуг.</small></div>
      <div class="neighbours" role="group" aria-label="Магазины рядом">${ids.map(i=>`<button type="button" class="pick" data-fq="nearby:${i}" data-near="${i}" aria-pressed="${state.shops.includes(i)}">${mark(i)}<span>${name(i)}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4 10-10"/></svg></button>`).join('')}</div>
      ${area!=='inline'?'':'<p class="fine">При смене основного магазина заново подбираем меню под ваш бюджет. Во всех сравнениях блюда и порции одинаковые.</p>'}`;
  }

  function changePrimary(state,id){
    const old=state.store,switched=state.shops.includes(id);
    state.store=id;
    state.shops=[id,...state.shops.filter(k=>k!==id&&k!==old),...(switched&&old!==id?[old]:[])];
  };
  function render(state,result) {
    const multi=state.shops.length>1;
    if(result.missing)return '<h3>Не хватает цен для сравнения</h3><p>Выберите другой основной магазин. В сети «'+name(state.store)+'» нет цен на часть списка.</p>';
    const {weeks,amount}=result, w=weeks[0], cart=w.chosen, base=w.baseline;
    const paired=cart.other!==undefined;
    const partial=w.coverage.filter(c=>c.cost===null);
    const explanation=cart.cost===0?'Всё необходимое уже есть дома.':
      !multi?'Отметьте ещё один магазин, чтобы сравнить стоимость покупок.':
      paired&&[11,12].includes(cart.other)?'Часть продуктов дешевле заказать в «'+name(cart.other)+'». Доставка в сумму не входит.':
      paired?'Ещё один заход в «'+name(cart.other)+'» '+(cart.when===1?'к пятнице':'в начале недели')+'.':
      cart.id!==state.store?'Выгоднее взять весь список в сети «'+name(cart.id)+'».':
      'Дополнительный заход на этой неделе не даёт экономии.';
    let forecast='';
    if(multi&&amount!==null&&amount>0){
      forecast=`<section class="forecast"><p>Возможная экономия за 4 недели</p><strong>${money(amount)}</strong></section>`;
    }else if(multi&&amount===null){
      forecast='<p class="note">Для прогноза на четыре недели не хватает цен.</p>';
    }else if(multi&&amount<=0){
      forecast='<p class="note">За четыре недели дополнительной экономии не получается. Можно покупать в одном магазине.</p>';
    }
    const diff=state.limit*100-cart.cost;
    const panel=`<div class="receipt-line cap"><span>Продукты на неделю</span><span>${w.plan.counts.flat().reduce((s,n)=>s+n,0)} порц.</span></div>
      <div class="week-price">${money(cart.cost)}</div>
      ${result.staleDates.length?`<p class="note" data-price-warning>${esc(E.priceWarning(result))}</p>`:''}
      <p class="route">${label(cart.id)}${paired?' + '+label(cart.other):''}</p>
      <p class="route-note">${explanation}</p>
      ${multi&&w.delta>0?row('Только «'+name(state.store)+'»',money(base.cost))+row('Экономия за неделю',money(w.delta),'positive'):''}
      ${paired&&w.single.id!==state.store?'<p class="fine">Из них '+money(w.single.cost-cart.cost)+' даёт второй заход. Остальное можно сэкономить, просто сменив сеть на «'+name(w.single.id)+'».</p>':''}
      ${diff<0?'<p class="over">Выше бюджета на '+money(-diff)+'</p>':''}
      ${forecast}`;
    const month=multi&&amount!==null?`<details data-month><summary>Расчёт за четыре недели</summary>
      <div class="by-week"><span>Неделя</span><span>${name(state.store)}</span><span>По плану</span><span>Разница</span>
      ${weeks.map((x,i)=>'<span>'+(i+1)+'</span><span>'+money(x.baseline.cost)+'</span><span>'+money(x.chosen.cost)+'</span><b>'+money(x.delta)+'</b>').join('')}</div>
      <p>Меню меняется каждую неделю. Учитываем остатки продуктов, которые можно хранить. Для всех недель используем последние известные цены.</p></details>`:'';
    const compare=multi?`<details><summary>Цены по магазинам за неделю</summary>${w.coverage.map(c=>row(label(c.id),c.cost===null?c.found+' из '+c.required+' цен':(c.staleDates.length?'≈ ':'')+money(c.cost))+(c.cost!==null&&c.staleDates.length?'<small>Устаревшие цены от '+esc(c.staleDates.join(', '))+'</small>':'')).join('')}
      ${paired?'<hr>'+row(title(cart),money(cart.cost),'positive'):''}
      <p>Сравниваем покупки для одинаковых блюд и порций. В одной сети может быть дешевле купить весь список.</p></details>`:'';
    const drivers=cart.rows.map((r,i)=>({name:D.items[r.k].name,delta:base.rows[i].cost-r.cost})).filter(x=>x.delta>0).sort((a,b)=>b.delta-a.delta);
    const proof=paired?'<details data-products><summary>На чём можно сэкономить</summary>'+drivers.map(r=>row(esc(r.name),money(r.delta),'positive')).join('')+'<p>Разница в стоимости продуктов за первую неделю по сравнению с покупкой всего списка в сети «'+name(state.store)+'».</p></details>':'';
    const extra=month+proof+compare+(partial.length?'<p class="fine price-gap">Часть цен отсутствует в сетях '+partial.map(c=>name(c.id)).join(', ')+'. Для них сравниваем только известные позиции.</p>':'');
    return panel+'<div class="savings-details">'+extra+'</div>';
  }
  const state={...E.fresh(),store:6,shops:[6,7]};
  let S,plans,edited=false;
  const hero=$('.hero-shop'),picker=hero?.querySelector('select');
  function syncPicker(){
    if(!hero||hero.hidden)return;
    picker.value=String(state.store);
    hero.querySelector('.hero-shop-mark').innerHTML=mark(state.store);
  }
  function setupHero(withPicker){
    if(!hero||!picker)return;
    if(withPicker){
      for(const i of storeIds)picker.add(new Option(name(i),String(i)));
      picker.addEventListener('change',()=>{
        if(picker.value==='')return;
        adjust(Number(picker.value),true,true);
      });
      hero.hidden=false;
    }
    $('.hero').dataset.shopTest=withPicker?'shop_picker':'shop_control';
  }
  const berry=window.mountFamilyBerry?.(state,()=>{if(S)show()});
  window.FamilyComparison={controls,changePrimary,render,setupHero,selection:()=>({initialShop:state.store,nearby:state.shops.slice(),...berry?.selection()})};
  function show(refresh=false){
    if(berry){
      if(refresh||!$('#shops').firstChild)$('#shops').innerHTML=controls(state,'berry');
      else $('#shops').querySelectorAll('[data-near]').forEach(b=>b.setAttribute('aria-pressed',state.shops.includes(+b.dataset.near)));
      berry.render(S);
      return;
    }
    if(refresh)plans=S.planWeeks(state);
    const report=S.compare(plans,state.home,state.shops);
    $('#shops').innerHTML=controls(state,'inline');
    $('#result').innerHTML=render(state,report);
    $('#context').textContent='Пример на троих · '+FamilyOptions.schedule(state.counts)+' · Бюджет на неделю '+money(state.limit*100);
    if(edited||report.missing)return;
    const first=report.weeks[0];
    if(!first.delta||!report.amount||report.amount<0)return;
    $('#ex-base').textContent=money(first.baseline.cost);
    $('#ex-both').previousElementSibling.textContent=title(first.chosen);
    $('#ex-both').textContent=money(first.chosen.cost);
    $('#ex-gain').textContent=money(first.delta);
    $('#ex-month').textContent='≈ '+money(Math.round(report.amount/100)*100);
    // Keep the installed landing shell compatible during a rolling update.
    $('#ex-warning')?.remove?.();
    const warning=E.priceWarning(report);
    if(warning)$('#ex-month').parentElement?.insertAdjacentHTML('afterend',
      '<p class="fine" id="ex-warning" data-price-warning>'+esc(warning)+'</p>');
    $('#sample').hidden=false;
  }
  function adjust(id,primary,fromHero=false){
    if((!S&&!fromHero)||!storeIds.includes(id))return;
    if(primary){
      changePrimary(state,id);
      // The untouched example's second chain was never chosen by this visitor.
      if(fromHero&&!edited)state.shops=[id];
    }
    else state.shops=state.shops.includes(id)?state.shops.filter(k=>k!==id):[...state.shops,id];
    edited=true;
    if(primary)syncPicker();
    // The form can use this selection while the public example is still loading.
    try{
      if(fromHero)window.familyLandingDiagnostic?.('shop_choice');
      window.familyDetail?.(7,'sample',state.shops.slice());
    }catch{/* Diagnostics cannot block the comparison. */}
    if(!S)return;
    try{
      show(primary);
      if(!fromHero&&(!berry||primary))$('#shops '+(primary?'[data-primary]':'[data-near="'+id+'"]'))?.focus({preventScroll:true});
    }catch{unavailable();}
  }
  function unavailable(){
    window.familyLandingDiagnostic?.('sample_error');
    $('#context').textContent='Не удалось сравнить цены для примера.';
    $('#result').textContent=berry?'Нажмите «Рассчитать для моей семьи», чтобы загрузить цены заново.':'Нажмите «Рассчитать своё меню», чтобы загрузить цены заново.';
  }
  $('#shops').addEventListener('change',e=>{if(e.target.matches('[data-primary]'))adjust(Number(e.target.value),true)});
  $('#shops').addEventListener('click',e=>{const el=e.target.closest('[data-near]');if(el)adjust(Number(el.dataset.near),false)});
  {
    fetch('/api/family-menu/catalog',{cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000)})
      .then(r=>r.ok?r.json():null).then(prices=>{
        if(!prices?.stores||prices.region!=='Москва')throw Error();
        S=FamilySavings(prices,Date.parse(prices.asOf));
        show(true);
        if(!berry)window.familyLandingDiagnostic?.('sample_ready');
      }).catch(unavailable);
  }
})();
