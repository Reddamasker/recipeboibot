(() => {
  const panel=document.getElementById('offer-comparison');
  if(!panel)return;
  const table=document.getElementById('offer-table');
  const status=document.getElementById('offer-status');
  const labels={video:'Из видео',collection:'Коллекция',menu:'Меню и покупки'};
  const integer=n=>n===null?'—':n.toLocaleString('ru-RU');
  const percent=(n,d)=>n===null||!d?'—':(100*n/d).toLocaleString('ru-RU',{maximumFractionDigits:1})+'%';
  const money=n=>n===null?'—':(n/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+' ₽';
  const unit=(cost,n)=>cost===null||!n?'—':money(cost/n);
  const el=(tag,text)=>{const a=document.createElement(tag);if(text!=null)a.textContent=text;return a;};
  let revision=0;
  const intent=document.getElementById('menu-intents');
  const box=document.getElementById('intent-table'),note=document.getElementById('intent-status');
  const date=d=>d.split('-').reverse().join('.');
  function drawIntent(data){
    const labels={ready:'Готовое меню',planner:'Приложение'};
    const rows=data.rows;
    if(rows.length!==2||rows[0].name!=='ready'||rows[1].name!=='planner')throw Error();
    const grid=el('table'),body=el('tbody'),head=el('thead'),titles=el('tr');
    const corner=el('th','Показатель');corner.scope='col';titles.append(corner);
    for(const r of rows){
      const cell=el('th'),link=el('a',labels[r.name]+' ↗');cell.scope='col';
      link.href='/my-recipes/'+(r.name==='ready'?'week':'menu')+'/';link.target='_blank';link.rel='noopener';
      cell.append(link);titles.append(cell);
    }
    head.append(titles);grid.append(head,body);
    function section(text){const tr=el('tr'),th=el('th',text);th.colSpan=3;tr.className='intent-period';tr.append(th);body.append(tr);}
    function line(title,get,strong=false){
      const tr=el('tr'),th=el('th',title);th.scope='row';tr.append(th);
      if(strong)tr.className='intent-primary';
      for(const row of rows)tr.append(el('td',get(row)));
      body.append(tr);
    }
    const count=(label,k)=>line(label,r=>integer(r[k]));
    section((data.placement==='search'?'Поиск':'Сети')+' · с '+date(data.from)+' по '+date(data.to)+' · МСК');
    count('Показы','impressions');count('Клики','clicks');line('Расход с НДС',r=>money(r.kopecks));
    line('Цена клика',r=>unit(r.kopecks,r.clicks));count('Визиты','visits');
    count('Первые запуски','liveStarts');count('Первые меню','liveMeals');count('Первые списки','liveLists');
    section(data.closed?'Полные 24 часа · с '+date(data.from)+' по '+date(data.closed):'Полные 24 часа · ждём завершения первых суток');
    line('Расход за эти дни',r=>money(r.cost));count('Первые запуски','starts');
    line('Цена запуска',r=>unit(r.cost,r.starts));count('Первые меню','meals');
    line('Цена первого меню',r=>unit(r.cost,r.meals),true);
    count('Списки из меню','lists');line('Цена первого списка',r=>unit(r.cost,r.lists));
    section(data.retained?'Возврат на 7-й день · с '+date(data.from)+' по '+date(data.retained):'Возврат на 7-й день · период ещё не завершён');
    count('Новые аккаунты','base');count('Вернулись','returns');
    line('Доля вернувшихся',r=>percent(r.returns,r.base));
    box.replaceChildren(grid);
  }
  const placement=document.getElementById('intent-placement');
  placement?.addEventListener('change',()=>document.getElementById('journey-filters').requestSubmit());
  async function loadIntent(params,current,onAuth){
    if(!intent)return;
    intent.hidden=false;note.textContent='Получаем результаты двух групп меню…';
    try{
      const selected=new URLSearchParams(params);
      selected.set('placement',placement?.value||'search');
      const answer=await fetch('/api/dashboard/menu-intents?'+selected,{credentials:'same-origin',cache:'no-store'});
      if(current!==revision)return;
      if(answer.status===401&&onAuth)return onAuth();
      if(!answer.ok)throw Error();
      const data=await answer.json();
      if(current!==revision)return;
      if(data.outside){note.textContent='Выбери даты с 17 декабря 2026 года.';return;}
      if(data.placement!==selected.get('placement'))throw Error();
      drawIntent(data);
      const notes=['За свежие дни результаты предварительные. Для сравнения цен используются завершённые сутки.'];
      if(data.unavailable.length)notes.push('Нет подтверждения от '+data.unavailable.join(', ')+'. Результаты ботов скрыты.');
      if(!data.directReady)notes.push('Директ пока не вернул все расходы.');
      if(data.unmatched)notes.push('Не совпали метки у '+data.unmatched+' визитов.');
      const lost=data.rows.reduce((n,r)=>n+r.missing,0);
      if(lost)notes.push('Без корректного Yclid — '+lost+'.');
      note.textContent=notes.join(' ');
    }catch{if(current===revision){box.replaceChildren();note.textContent='Сравнение меню временно недоступно.';}}
  }
  function clear(){revision++;if(intent){intent.hidden=true;box.replaceChildren();note.textContent='';}panel.hidden=true;table.replaceChildren();status.textContent='';}
  function render(rows){
    for(const [key,title] of Object.entries(labels)){
      const ads=rows.filter(r=>r.name===key);
      if(ads.length!==2)throw Error();
      const sum=field=>ads.some(r=>r[field]===null)?null:ads.reduce((v,r)=>v+r[field],0);
      const card=el('article');
      const heading=el('a',title+' ↗');heading.href='/my-recipes/'+key+'/';heading.target='_blank';heading.rel='noopener';
      card.append(heading);
      const list=el('dl');
      const add=(name,value)=>list.append(el('dt',name),el('dd',value));
      add('Показы',integer(sum('impressions')));
      add('Клики Директа',integer(sum('clicks')));
      add('Расход с НДС',money(sum('kopecks')));
      add('Визиты',integer(sum('visits')));
      add('Переходы в бот',integer(sum('transitions')));
      add('Визиты с запуском',integer(sum('starts')));
      add('Первые за 24 ч',integer(sum('first')));
      add('Из клика в первый запуск',percent(sum('first'),sum('clicks')));
      add('Цена первого запуска',unit(sum('kopecks'),sum('first')));
      add('Визиты с сохранением',integer(sum('saves')));
      add('Цена сохранения',unit(sum('kopecks'),sum('saves')));
      card.append(list);
      const detail=el('details');detail.append(el('summary','По объявлениям'));
      for(const row of ads){
        const name=row.format==='responsive'?'Комбинаторное':'Баннер';
        detail.append(el('b',name+' № '+row.id),el('p',money(row.kopecks)+' · кликов '+integer(row.clicks)+' · визитов '+row.visits+' · первых запусков '+integer(row.first)+' · с сохранением '+integer(row.saves)));
      }
      card.append(detail);table.append(card);
    }
  }
  async function refresh(params,onAuth){
    clear();
    if(params.get('campaign')!=='ya-my-recipes-202612')return;
    panel.hidden=false;status.textContent='Получаем расходы и подтверждения от ботов…';
    const current=revision;
    void loadIntent(params,current,onAuth);
    try{
      const answer=await fetch('/api/dashboard/offer-comparison?'+params,{credentials:'same-origin',cache:'no-store'});
      if(current!==revision)return;
      if(answer.status===401&&onAuth)return onAuth();
      if(!answer.ok)throw Error();
      const data=await answer.json();
      if(current!==revision)return;
      if(data.outside){status.textContent='Тест начался 17 декабря 2026 года. Выбери даты после начала теста.';return;}
      render(data.rows);
      const messages=[data.from.split('-').reverse().join('.')+' — '+data.to.split('-').reverse().join('.')+' · МСК.'];
      if(!data.complete24h)messages.push('Свежие клики ещё не получили полные 24 часа. Данные предварительные.');
      if(!data.directReady)messages.push('Директ пока не вернул расходы и клики.');
      if(data.unavailable.length)messages.push('Нет подтверждения от '+data.unavailable.join(', ')+'. Итоги по ботам скрыты.');
      const lost=data.rows.reduce((n,r)=>n+r.withoutYclid,0);
      if(lost)messages.push('Визитов без корректного Yclid — '+lost+'.');
      if(data.unmatched)messages.push('Не совпали метки страницы и объявления у '+data.unmatched+' визитов.');
      status.textContent=messages.join(' ');
    }catch{if(current===revision){table.replaceChildren();status.textContent='Сравнение временно недоступно. Обнови отчёт.';}}
  }
  window.OfferDashboard={refresh,clear};
})();
