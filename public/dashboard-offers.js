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
  function clear(){revision++;panel.hidden=true;table.replaceChildren();status.textContent='';}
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
