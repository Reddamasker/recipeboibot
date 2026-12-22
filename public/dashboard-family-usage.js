(() => {
  const $=id=>document.getElementById(id);
  const el=(tag,text,cl)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cl)n.className=cl;return n;};
  const source=$('usage-source'),platform=$('usage-platform'),status=$('usage-status'),list=$('usage-orders'),pages=$('usage-pages');
  if(!source)return;
  const time=at=>new Date(at).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const day=['Пн','Вт','Ср','Чт','Пт','Сб','Вс'],meal=['завтрак','обед','ужин'];
  const screens={week:'Меню недели',budget:'Бюджет',groceries:'Покупки',setup:'Настройки',recipe:'Карточка блюда',swap:'Замена',offer:'Условия доступа'};
  const names={groceries_share:'Поделиться списком',groceries_preview:'Предпросмотр покупок',meal_plan:'Календарь меню',groceries:'Раздел покупок',collections:'Мои рецепты',family_prices:'Загрузка меню и цен',
    family_budget:'Бюджет недели',family_recipe:'Карточка блюда',family_groceries:'Список покупок',family_check:'Отметка продукта',
    family_swap:'Замена блюда',family_instructions:'Приготовление',family_profile:'Профиль',family_setup:'Настройки меню',
    family_plan:'Составление недели',family_generate:'Пересчёт меню',family_save:'Синхронизация недели',family_lookup:'Поиск продукта',
    family_market:'Предложения магазинов',family_market_empty:'Нет предложений',family_offer:'Условия доступа',
    family_estimate:'Расчёт стоимости',family_checkout:'Касса',family_source_mine:'Мои блюда',family_source_new:'Новые блюда',
    family_source_mix:'Смешанное меню',menu_saved:'Изменения недели сохранены на сервере',client_error:'Ошибка приложения',
    'plan.add':'Добавление в календарь','plan.update':'Изменение записи','plan.delete':'Удаление из календаря',
    'plan.apply':'Применение плана','collections.saveCatalog':'Сохранение рецепта в коллекцию','collections.updateCard':'Правка карточки',
    'collections.archiveRecipe':'Архивация рецепта','groceries.setChecked':'Отметка в личном списке','groceries.fromPlan':'Список из плана',
    'groceries.fromRecipe':'Покупки из рецепта','groceries.addManual':'Добавление покупки','groceries.removeItem':'Удаление покупки'};
  const sources={budget:'Сайт · Меню под бюджет',list:'Сайт · Список покупок',campaign:'Сайт · Метка кампании',site:'Сайт без метки',bot:'Заказ в боте'};
  const results={copied:'скопировано',handed_off:'передано устройству',manual_copy_shown:'показан текст для копирования',started:'начало',visible:'показано',success:'выполнено',error:'ошибка',cancelled:'отмена'};
  let data,edition,request,login,revision=0,page=0;
  function describe(p){
    const m=p.menu||{},parts=[];
    if(m.week)parts.push('Неделя '+m.week);
    if(m.day!=null)parts.push(day[m.day]+(m.meal!=null?' · '+meal[m.meal]:''));
    if(m.view)parts.push(({week:'Открыт план',day:'День попал на экран',trip:m.trip?'Закупка к пятнице':'Первая закупка',
      resume:'Снова на экране · '+screens[m.panel],undo:'Отмена правки',restore:'Восстановлен исходный план'})[m.view]);
    else{
      let name=names[p.kind]||(p.kind.startsWith('collections.')?'Изменение коллекции':'Работа со списком покупок');
      if(m.checked!=null)name=m.checked?'Отметить купленным':'Снять отметку';
      if(p.kind==='family_swap'&&p.title)name=p.result==='visible'?'Новое блюдо':'Исходное блюдо';
      parts.push(name);
      if(p.title)parts.push(p.title);
      if(!['menu_saved','client_error'].includes(p.kind))parts.push(results[p.result]);
      if(p.ms!=null)parts.push((p.ms/1000).toLocaleString('ru-RU',{maximumFractionDigits:2})+' с');
    }
    return parts.join(' · ');
  }
  function button(text,run){
    const b=el('button',text,'secondary');b.type='button';b.onclick=run;return b;
  }
  function render(row,r,opened){
    const box=el('article',null,'usage-order'),u=row.usage;
    box.append(el('h4',(row.platform==='max'?'MAX':'Telegram')+' · '+(row.amount/100).toLocaleString('ru-RU')+' ₽ · '+time(row.paid)),
      el('p',(sources[row.source]||'Заказ сайта')+' · № '+row.key+' · '+(row.claimed?'Активация '+time(row.claimed):'Доступ ещё не активирован'),'panel-note'));
    if(!u){
      if(row.claimed)box.append(el('p','История временно недоступна. Счётчики неизвестны.','usage-error'));
      return box;
    }
    const c=u.counts;
    const stats=el('div',null,'usage-stats');
    for(const [key,title] of [['sessions','Сеансы'],['days','Дни активности'],['recipes','Открытия блюд'],['shopping','Списки покупок'],['swaps','Замены'],['checks','Смена отметки'],['writes','Записи недель'],['errors','Ошибки']]){
      const cell=el('span',title);cell.prepend(el('b',String(c[key])));stats.append(cell);
    }
    box.append(stats,el('p','Сохранённых правок недель — '+u.revisions+'. Сейчас отмечено покупок — '+u.checked+'.'));
    const visible=u.events.filter(p=>p.result==='visible');
    const meals=[...new Set(visible.filter(p=>p.kind==='family_recipe'&&p.title).map(p=>p.title))];
    const weeks=new Map();
    for(const {menu:m} of visible){
      if(m?.view!=='week'&&m?.view!=='day')continue;
      if(!weeks.has(m.week))weeks.set(m.week,new Set());
      if(m.view==='day')weeks.get(m.week).add(m.day);
    }
    if((meals.length||weeks.size)&&u.total>r.windowSize)box.append(el('p','В выбранной части хронологии','panel-note'));
    for(const [w,days] of [...weeks].sort((a,b)=>a[0]-b[0])){
      const labels=[...days].sort().map(i=>day[i]).join(', ');
      box.append(el('p','Неделя '+w+(days.size?' · на экране '+labels:' · план открыт')));
    }
    if(meals.length)box.append(el('p','Открытые блюда · '+meals.join(', ')));
    const note='Детализация с '+time(u.since)+'. '+(row.claimed<u.since?'Часть пути прошла до начала сбора. ':'')+
      (u.clipped?'Показаны данные по последним 5 000 событиям. ':'')+(c.dropped?'Приложение сообщило о потере событий. ':'')+
      'Нули означают отсутствие записей.';
    box.append(el('p',note,'panel-note'));
    if(!u.total){box.append(el('p','Пока нет зарегистрированных действий.'));return box;}
    const detail=el('details'),ol=el('ol');
    detail.open=opened;
    detail.append(el('summary','Хронология · '+u.total+' записей'),ol);
    for(const p of u.events){
      const li=el('li',null,p.result==='error'?'usage-error':'');
      const t=el('time',time(p.at));t.dateTime=p.at;
      li.append(t,el('span',describe(p)));ol.append(li);
    }
    if(u.total>r.windowSize){
      const nav=el('div',null,'usage-controls');
      if(u.offset>0)nav.append(button('Новее',()=>load(row.key,u.offset-r.windowSize)));
      if(u.total>u.offset+r.windowSize)nav.append(button('Раньше',()=>load(row.key,u.offset+r.windowSize)));
      detail.append(nav);
    }
    box.append(detail);return box;
  }
  function clear(){
    revision++;data=null;page=0;list.replaceChildren();pages.replaceChildren();status.textContent='';
  }
  async function load(key,offset=0){
    if(!data)return;
    const id=++revision;
    list.replaceChildren();pages.replaceChildren();status.textContent='Загружаем активность…';
    const q=new URLSearchParams({period:'custom',from:data.from,to:data.to,page,source:edition==='all'?source.value:edition,platform:platform.value});
    if(key){q.set('key',key);q.set('offset',offset);}
    try{
      const r=await request('family-usage?'+q);
      if(id!==revision)return;
      status.textContent='Оплаченных заказов — '+r.total+' · '+(edition==='all'?source.selectedOptions[0].textContent:sources[edition])+' · обновлено '+time(r.at)+' мск';
      for(const row of r.items)list.append(render(row,r,key===row.key||(!key&&r.total===1)));
      if(page>0)pages.append(button('Назад',()=>{page--;load();}));
      if((page+1)*r.pageSize<r.total)pages.append(button('Далее',()=>{page++;load();}));
    }catch(e){
      if(id!==revision)return;
      if(e.status===401)return login();
      list.replaceChildren();status.textContent='Не удалось загрузить данные после оплаты.';
      pages.append(button('Повторить',()=>load()));
    }
  }
  for(const s of [platform,source])s.addEventListener('change',()=>{page=0;load();});
  window.FamilyUsageDashboard={clear,refresh(f,ad,api,showLogin){
    if(data===f&&edition===ad)return;
    clear();if(!f)return;
    data=f;edition=ad;request=api;login=showLogin;source.hidden=ad!=='all';
    void load();
  }};
})();
