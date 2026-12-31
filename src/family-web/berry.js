// Fixed public example. Only the six displayed package choices can seed the private form.
(() => {
  // Keep the planner and checkout in kopecks. Round only the displayed amount.
  const rubles=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:0});
  const money=n=>n>0&&n<50?'меньше 1 ₽':rubles.format(n/100)+' ₽';
  window.familyBerryMoney=money;
  const packs={q:400,r:500,g:500,v:500,h:100,o:400};
  window.familyBerryStock=keys=>Object.fromEntries(Object.entries(packs)
    .filter(([k])=>Array.isArray(keys)&&keys.includes(k)));

  window.mountFamilyBerry=(state,refresh)=>{
    const $=s=>document.querySelector(s), D=FamilyMenuData, E=FamilyMenuEngine;
    const days=['в понедельник','во вторник','в среду','в четверг','в пятницу','в субботу','в воскресенье'];
    const row=(label,text)=>'<div class="price-row"><span>'+label+'</span><b>'+text+'</b></div>';
    let day=2,slot=2,portions=3;
    const stock=new Set();
    function recipe(){
      const id=state.plan[day][slot], [name,items]=D.dishes[id];
      $('#berry-recipe-label').textContent=E.menus[slot]+' '+days[day]+' · '+D.minutes[id]+' мин';
      $('#berry-recipe-name').textContent=name;
      $('#berry-ingredients').innerHTML='<p>На '+portions+(portions===1?' порцию':portions<5?' порции':' порций')+'</p>'+
        Object.entries(items).map(([k,n])=>row(D.items[k].name,n*portions+' '+D.items[k].unit)).join('');
      $('#berry-guide').textContent=D.guide[id];
      const img=$('.berry-recipe img');
      img.src=id===11?'/assets/family-berry/pasta.webp':pictures[id];
      img.classList.toggle('berry-photo',id!==11);
      $('.berry-recipe details').open=false;
    }
    function meals(){
      for(const b of document.querySelectorAll('[data-berry-day]'))b.setAttribute('aria-pressed',+b.dataset.berryDay===day);
      $('#berry-meals').innerHTML=state.plan[day].map((id,i)=>
        '<button type="button" data-meal="'+i+'"><span><small>'+E.menus[i]+' · '+D.minutes[id]+' мин</small>'+
        D.dishes[id][0]+'</span><span aria-hidden="true">↗</span></button>').join('');
      $('.berry-dishes').innerHTML=state.plan[day].map((id,i)=>'<img src="'+pictures[id]+'" alt="" loading="lazy" class="dish-'+i+'">').join('');
      recipe();
    }
    $('#berry-days').innerHTML=E.days.map((d,i)=>'<button data-berry-day="'+i+'" aria-pressed="false">'+d+'</button>').join('');
    $('#berry-days').addEventListener('click',e=>{
      const b=e.target.closest('[data-berry-day]');
      if(b){day=+b.dataset.berryDay;meals()}
    });
    $('#berry-meals').addEventListener('click',e=>{
      const b=e.target.closest('[data-meal]');
      if(!b)return;
      slot=+b.dataset.meal;
      recipe();
      $('.berry-recipe details').open=true;
      $('.berry-recipe').focus({preventScroll:true});
      $('.berry-recipe').scrollIntoView();
    });
    meals();
    $('#berry-stock').innerHTML=Object.entries(packs).map(([k,n])=>
      '<button data-pack="'+k+'" type="button" aria-pressed="false">'+(k==='v'?'Масло':D.items[k].name)+
      '<small>'+n+' '+D.items[k].unit+'</small></button>').join('');
    $('#berry-stock').addEventListener('click',e=>{
      const b=e.target.closest('[data-pack]');
      if(!b)return;
      const key=b.dataset.pack;
      if(stock.has(key))stock.delete(key);else stock.add(key);
      state.home=window.familyBerryStock([...stock]);
      b.setAttribute('aria-pressed',stock.has(key));
      refresh();
    });
    for(const button of document.querySelectorAll('[data-portion]')){
      button.addEventListener('click',()=>{
        portions=Math.min(6,Math.max(1,portions+Number(button.dataset.portion)));
        state.counts=state.counts.map(()=>[portions,portions,portions]);
        $('#berry-count').value=portions;
        $('[data-portion="-1"]').disabled=portions===1;
        $('[data-portion="1"]').disabled=portions===6;
        recipe();
        refresh();
      });
    }
    function updateLinks(label){
      for(const link of document.querySelectorAll('.berry-return'))link.textContent=label+' ↑';
    }
    function render(planner){
      const result=$('#result');
      const report=planner.routes(state,state.home,state.shops);
      $('#context').textContent='Та же неделя по последним известным ценам · '+portions+(portions===1?' порция':portions<5?' порции':' порций')+
        ' на блюдо · '+(stock.size?'с учётом запасов':'без запасов');
      if(report.missing){
        updateLinks('Выбрать другой магазин');
        window.familyLandingDiagnostic?.('sample_error');
        result.innerHTML='<h3>Не хватает цен для примера</h3><p>Выберите другой основной магазин или нажмите «Рассчитать для моей семьи».</p>';
        return;
      }
      const {winner,main,coverage}=report;
      const tally=[0,0], groups=[[],[]];
      for(const item of winner.rows){
        for(const p of item.purchases){
          tally[p.trip]+=p.cost;
          const pack=p.pack.size?p.n+' × '+p.pack.size:p.qty;
          groups[p.trip].push(row(D.items[item.k].name+'<small>'+E.stores[p.store]+' · '+pack+' '+D.items[item.k].unit+'</small>',money(p.cost)));
        }
      }
      const change=main.cost-winner.cost;
      const warning=E.priceWarning({staleDates:[...new Set([...main.staleDates,...winner.staleDates])]});
      updateLinks('За неделю '+(warning?'≈ ':'')+money(winner.cost)+' · К расчёту');
      const names=[winner.id,winner.other].filter(Number.isInteger).map(id=>E.stores[id]);
      const trips=['Первая закупка','К пятнице'];
      result.innerHTML='<p class="eyebrow">'+names.join(' + ')+'</p><h3>Продукты на неделю</h3>'+
        '<div class="week-price">'+(warning?'≈ ':'')+money(winner.cost)+'</div>'+
        (warning?'<p class="note" data-price-warning></p>':'')+
        (coverage.some(x=>x.cost===null)?'<p class="fine">Не у всех магазинов есть цены на всю корзину.</p>':'')+
        trips.map((name,i)=>row(name,money(tally[i]))).join('')+
        (change>0?'<div class="berry-saving">'+row('Только «'+E.stores[state.store]+'»',money(main.cost))+row('Экономия за неделю',money(change))+'</div>':'')+
        '<p class="fine">Без доставки и стоимости доступа. Цены зависят от адреса и наличия.</p>'+
        '<details class="berry-list"><summary>Список покупок</summary>'+
        trips.map((name,i)=>groups[i].length?'<h4>'+name+'</h4>'+groups[i].join(''):'').join('')+'</details>';
      if(warning)result.querySelector('[data-price-warning]').textContent=warning;
      window.familyLandingDiagnostic?.('sample_ready');
    }
    return {render,selection:()=>({initialCount:portions,initialStock:[...stock]})};
  };
})();
