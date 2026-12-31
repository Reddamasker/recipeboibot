const $ = selector => document.querySelector(selector);
const mapOnly = location.hash === '#landing-heatmap-panel' || new URL(location.href).searchParams.get('view') === 'heatmap';
if (mapOnly) {
  document.title = 'Карта кликов и прокрутки — Твои рецепты';
  $('#login h1').textContent = 'Карта кликов и прокрутки';
  $('#login .login-card > p').textContent = 'Войдите, чтобы посмотреть карту лендинга.';
  $('#full-report').hidden = true;
  $('#map-report').append($('#landing-heatmap-panel'));
  $('#map-report').hidden = false;
  $('#contour').hidden = true;
  $('#heatmap-source option[value="home"]').textContent = 'Главная · все посещения';
}
let report, busy = false, toastTimer, webLoginDiagnosticsRevision = 0;
const number = value => value === null ? 'Нет данных' : Number(value).toLocaleString('ru-RU');
const percent = value => value === null ? 'Нет данных' : `${value.toLocaleString('ru-RU')}%`;
function node(tag, className, text) { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; }
async function api(path, method = 'GET', body) {
  const response = await fetch(`/api/dashboard/${path}`, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-funnel-request': '1' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal:method === 'GET' ? window.AbortSignal?.timeout?.(25000) : undefined });
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.error || 'Не удалось загрузить данные'); error.status = response.status; throw error; }
  return data;
}
function toast(text) { clearTimeout(toastTimer); $('#toast').textContent = text; $('#toast').hidden = false; toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 3500); }
function showLogin() { window.FamilyUsageDashboard?.clear(); insights.clear(); window.CampaignJourneyDashboard?.clear(); webLoginDiagnosticsRevision++; window.UserAdJourneysDashboard?.clear(); window.CatalogVisitsDashboard?.clear(); window.LandingHeatmapDashboard?.clear(); $('#web-login-diagnostics').hidden = true; $('#dashboard').hidden = true; $('#dashboard-loading').hidden = true; $('#login').hidden = false; }
async function renderInterviews(data) {
  const panel=$('#dinner-interviews');
  if (!panel) return;
  panel.hidden=true;
  if (mapOnly || data.campaign?.slug && data.campaign.slug!=='all') return;
  const result=await api('dinner-interviews').catch(()=>undefined);
  if (data!==report || result===null || !$('#login').hidden) return;
  const body=panel.querySelector('div');
  body.replaceChildren();
  panel.hidden=false;
  const line=value=>body.append(node('p','',value));
  if (!result) return line('Нет данных об интервью.');
  const {slots}=result;
  if (slots) line(`В общей выборке ${slots.done} из ${slots.limit}. Забронировано ${slots.held}. ${slots.done+slots.held>=slots.limit?'Набор приостановлен.':'Набор открыт.'}`);
  else line('Состояние общего лимита недоступно.');
  for (const [platform,label] of [['telegram','Telegram'],['max','MAX']]) {
    const snapshot=result[platform], c=snapshot?.counts;
    if (!c) { line(label+' — нет данных.'); continue; }
    line(label+' с '+new Date(snapshot.since).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК');
    line(`В очереди ${c.queued} · отправляются ${c.sending} · принято площадкой ${c.sent} · согласия ${c.consent} · первые ответы ${c.firstAnswer} · в диалоге ${c.active} · завершили ${c.completed} · подарки ${c.gifts} · прошли отбор по содержанию ${c.qualified}.`);
    line(`Через сутки ${c.day} · после сохранения ${c.saved} · после открытия блюда ${c.opened} · после возврата ${c.returned} · из меню ${c.menu}.`);
    line(`Отложили ${c.later} · отказались ${c.no} · запретили приглашения ${c.never} · вышли ${c.stopped} · истёк срок ${c.expired} · места закончились ${c.full}.`);
    line(`Ответы ${c.answers}, голосом ${c.voices}. Среднее ожидание обработки ${c.calls?(c.waitMs/c.calls/1000).toFixed(1)+' с':'—'}. Средняя длительность интервью ${c.completed?Math.round(c.durationMs/c.completed/1000)+' с':'—'}.`);
    line(`Ошибки ${c.failures} · отказы доставки ${c.failed} · неизвестная доставка ${c.unknown} · ожидают сверки ${c.pending}.`);
  }
  line('Подтверждение доставки не показывает прочтение. Содержательность предварительно оценивает ИИ. Поиск по продуктам и время фактического выбора проверяем отдельно по примерам.');
}
async function renderPilot(data, wave) {
  const automatic = wave === 'auto';
  const panel = $(automatic ? '#survey-after-start' : wave === 2 ? '#survey-wave-two' : '#survey-pilot');
  if (!panel) return;
  panel.hidden = true;
  if (data.campaign?.slug && data.campaign.slug !== 'all') return;
  const snapshot = await api('survey-pilot'+(wave === 1 ? '' : '?wave='+wave)).catch(() => undefined);
  if (data !== report || snapshot === null || $('#login').hidden === false && !snapshot) return;
  const content = panel.querySelector('div');
  content.replaceChildren();
  panel.hidden = false;
  const line = text => content.append(node('p','',text));
  if (!snapshot) return line('Не удалось загрузить результаты опроса.');
  const labels = {
    save:'сохранить', find:'найти блюдо', menu:'составить меню', explore:'посмотреть', other:'другое',
    social:'соцсети или чат', web:'сайт', screenshot:'скриншот', paper:'бумага',
    ok:'получилось', how:'непонятно', error:'не сработало', wrong:'не подошло', later:'пока без оценки'
  };
  const choices = values => Object.entries(values).filter(([,n]) => n).map(([k,n]) => labels[k]+' — '+n).join(', ');
  if (!automatic) line('С '+new Date(snapshot.telegram.since).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Отправку подтверждает площадка. Данных о прочтении нет.');
  for (const [platform,source] of [['Telegram',snapshot.telegram],['MAX',snapshot.max]]) {
    if (!source) { line(platform+' · нет данных'); continue; }
    if (automatic) {
      const since = new Date(source.since).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'});
      const sent = source.empty.sent+source.saved.sent;
      const finished = source.empty.finished+source.saved.finished;
      line(platform+' с '+since+' МСК. Ожидают отправки — '+source.waiting+'. Площадка подтвердила — '+sent+'. Завершили опрос — '+finished+'.');
    }
    for (const [title,g] of [['без сохранений',source.empty],['с сохранениями',source.saved]]) {
      content.append(node('h3','',platform+' · '+title));
      line('Отправлено '+g.sent+' из '+g.selected+'. В очереди или отправляется — '+(g.queued+g.sending)+
        '. Отказ площадки — '+g.failed+'. Без подтверждения — '+g.unknown+'. Исключено — '+g.skipped+'.');
      line('Согласились — '+g.accepted+'. Отказались — '+g.declined+'. Выбрали цель — '+g.first+
        '. Дали оценку — '+g.second+'. Завершили — '+g.finished+'. С комментарием — '+g.comments+
        '. Сообщили о проблеме — '+g.problems+'. Активировали подарок — '+g.activated+'.');
      if (g.first) line('Цель · '+choices(g.goals));
      if (g.goals.save) line('Источник · '+choices(g.sources));
      if (g.second) line('Результат · '+choices(g.results));
      line((g.finished ? 'Среднее время от согласия до завершения — '+number(Math.round(g.seconds/g.finished))+' с. ' : '')+
        'Ошибки — '+g.failures+'. Устаревшие нажатия — '+g.rejected+'.');
      if (automatic) {
        if (g.sent) line('Средняя задержка после истечения 24 часов — '+number(Math.round(g.delaySeconds/g.sent))+' с.');
        continue;
      }
      line(g.observed24h ? 'За полные сутки после отправки у '+g.observed24h+' участников открыли приложение или действовали в нём — '+
        g.returned24h+', сохранили рецепт — '+g.saved24h+', оплатили — '+g.paid24h+'.' : 'Пока нет полных суток наблюдения.');
    }
  }
}
function renderPlacement(data) {
  const ad=data.journeyOnly ? data.campaign : data.collectionAd;
  const family=data.familyOnly?data.campaign:data.familyAd;
  const selected=data.campaign?.slug || 'all';
  const select=$('#campaign');
  select.replaceChildren(new Option('Все пользователи','all'),
    ...(family?[new Option(family.name,family.slug)]:[]),
    ...(ad?[new Option(ad.name,ad.slug)]:[]),
    ...data.campaigns.filter(c=>c.slug!==ad?.slug && c.slug!==family?.slug).map(c=>new Option(c.name,c.slug)));
  select.value=selected;
  const url=new URL(location.href);
  url.searchParams.set('campaign',selected);
  history.replaceState(null,'',url);
  $('.dashboard-details').hidden=Boolean(data.journeyOnly||data.familyOnly);
  $('#journey-all').hidden=!(data.journeyOnly||data.familyOnly);
  $('#journey-ad').hidden=!data.journeyOnly;
  $('#campaign-journey').hidden=Boolean(data.familyOnly);
  $('#family-shortcut').hidden=!family||Boolean(data.familyOnly);
  $('#family-report').hidden=!data.familyOnly;
  if(!data.familyOnly){insights.clear();window.FamilyUsageDashboard?.clear();}
  if(data.familyOnly)window.CampaignJourneyDashboard?.clear();
  else window.CampaignJourneyDashboard?.refresh(data,showLogin);
}

const familyPeriod=$('#family-period'),familyDates=$('#family-dates');
const familyFrom=$('#family-from'),familyTo=$('#family-to');
const cashboxReason={price:'Цена',method:'Способ оплаты',email:'Не хочу указывать почту',technical:'Что-то не сработало',later:'Позже',other:'Другое',skip:'Пропустили'};
const cashboxOutcome=e=>[
  e.close&&({started:'Закрыли после начала оплаты',not_started:'Закрыли без отметки начала оплаты',unknown:'Закрыли окно'})[e.close],
  e.fail&&'Касса сообщила о неудаче',e.success&&'Касса сообщила об успехе',
  e.leave&&'Уход со страницы',e.error&&({sdk:'Не загрузился скрипт',fields:'Не получены параметры',frame:'Проблема с окном'})[e.error],
  e.fallback&&'Переход на сайт кассы'
].filter(Boolean).join(' · ')||(e.window?'Окно показано, исход неизвестен':'Нет данных об окне');

function syncFamilyDates(data){
  familyPeriod.value=data.period;
  familyDates.hidden=data.period!=='custom';
  const f=data.family;
  if(!f)return;
  for(const field of [familyFrom,familyTo]){
    field.min=f.min;
    field.max=f.max;
  }
  familyFrom.value=f.from;
  familyTo.value=f.to;
}
// Pin secondary requests to the resolved Moscow days, even while editing or crossing midnight.
function familyQuery(data){
  const {from,to}=data.family;
  return new URLSearchParams({period:'custom',from,to});
}

// Owner-only per-visit diagnostics. Do not retain response data after a filter change or logout.
const insights=(()=>{
  let revision=0,page=0,currentPeriod;
  const filter=$('#fi-filter'),list=$('#fi-list'),status=$('#fi-status'),head=$('#family-insights');
  const requested=new URL(location.href).searchParams.get('details');
  let jump=!!requested;
  if(requested&&[...filter.options].some(o=>o.value===requested))filter.value=requested;
  const steps=['Магазины','Семья','Расписание','Бюджет','Вкусы и техника','Исключения','Запасы','Расчёт','Оплата'];
  const choices={price:'Дорого',menu:'Не подошло меню',shop:'Нет магазина',app:'Не хочу в бот',technical:'Ошибка на сайте',
    later:'Решу позже',exploring:'Просто смотрю',long:'Долго заполнять',payment:'Не смогли оплатить',other:'Другое'};
  const sections={offer:'Предложение',comparison:'Сравнение магазинов',questions:'Перед покупкой',footer:'Низ страницы',week:'Пример недели',dish:'Пример рецепта',pantry:'Запасы в примере'};
  const landingLabels={
    berry:'Версия с кастрюлей',berry_day:'Выбрали день в примере',berry_recipe:'Открыли блюдо из примера',
    berry_stock:'Изменили запасы в примере',berry_portions:'Изменили число порций в примере',
    berry_list:'Открыли список покупок в примере',compare:'Перешли к сравнению цен',faq:'Нажали «Вопросы»',top:'Вернулись наверх',
    terms:'Открыли условия доступа',privacy:'Открыли политику',month:'Развернули расчёт за четыре недели',
    products:'Посмотрели выгоду по продуктам',stores:'Развернули цены по магазинам',
    faq_0:'Открыли пояснение о цене недели',faq_1:'Открыли вопрос о сравнении цен',faq_2:'Открыли вопрос о числе закупок',
    faq_3:'Открыли вопрос о сумме за четыре недели',faq_4:'Открыли вопрос о получении меню',faq_5:'Открыли вопрос о стоимости доступа',
    start_header:'Нажали «Собрать меню» вверху',start_offer:'Нажали «Рассчитать своё меню» в начале страницы',
    start_edit:'Нажали «Изменить меню»',start_bottom:'Нажали «Рассчитать своё меню» после примера',
    shop_control:'A · Первый экран без выбора магазина',shop_picker:'B · Первый экран с выбором магазина',
    shop_choice:'Выбрали магазин на первом экране',
    sample_ready:'Пример рассчитан',sample_error:'Не удалось показать сравнение',meter_loaded:'Загрузился счётчик Яндекса',
    meter_hit:'Счётчик вызвал подтверждение просмотра',meter_error:'Не загрузился счётчик Яндекса',meter_stopped:'Отключили Метрику'};
  const names={notice_shown:'Показано предложение включить Метрику',notice_declined:'Отказались от Метрики',
    notice_saved:'Разрешили Метрику',view:'Открыли лендинг',quiz:'Начали анкету',calculated:'Увидели расчёт',checkout:'Начали оформление',
    waiting:'Сайт ждёт подтверждения',redirect:'Переход в бот',cancel:'Закрытие формы или возврат без оплаты',
    error:'Ошибка без уточнения',prices_error:'Не загрузились цены',menu_conflict:'Не хватает блюд для этих условий',
    menu_error:'Не удалось собрать меню',unpriced:'Нет цены на всю корзину',store_error:'Не удалось сменить магазин',
    checkout_error:'Ошибка при оформлении',status_error:'Не удалось проверить оплату',
    notice_failed:'Не удалось записать выбор по Метрике',created:'Сайт вернул заказ',
    returned:'Открыли страницу возврата',failed_return:'Вернулись без подтверждения оплаты',no_key:'Нет ключа заказа в этой вкладке',
    expired:'Срок заказа истёк',timeout:'Подтверждение оплаты не пришло за время ожидания',paid_screen:'Сайт показал подтверждение оплаты',
    storage_error:'Нет доступа к хранилищу вкладки',checkout_rejected:'Сайт отклонил параметры заказа',
    checkout_network:'Ошибка соединения при оформлении',checkout_unavailable:'Касса или выдача временно недоступна',
    checkout_limit:'Слишком много попыток',checkout_invalid:'Сайт не смог открыть переход к кассе',
    checkout_timeout:'Истекло время запроса заказа',retry_pay:'Повторили переход к оплате',resume:'Вернулись к заказу',
    pay_ready:'Доступна форма оформления',terms_seen:'Галочка условий попала на экран',
    pay_seen:'Кнопка «Оплатить» попала на экран',pay_blocked:'Попытались нажать «Оплатить» до принятия условий',
    terms_on:'Приняли условия',terms_off:'Сняли отметку об условиях'};
  const blocked=['Магазин не выбран','','Нет дней или приёмов пищи','Некорректная сумма','Не выбрана техника','Не хватает подходящих блюд','Проверьте количество запасов'];
  const provider={missing:'Операция пока не найдена. Касса могла открыться до подтверждения реквизитов. Причина неизвестна.',
    started:'Операция начата, оплата не подтверждена.',cancelled:'Операция отменена или истекло время ожидания. Деньги не получены.',
    hold:'Сумма зарезервирована.',processing:'Деньги получены, зачисление продолжается.',returned:'Средства возвращены покупателю.',
    review:'Операция приостановлена для проверки.',success:'Робокасса подтверждает оплату. Если на сайте заказ не оплачен, требуется сверка.'};
  const clock=(v,full=true)=>{
    const t=new Date(Date.parse(v)+10800000).toISOString();
    return (full?t.slice(8,10)+'.'+t.slice(5,7)+' · ':'')+t.slice(11,19);
  };
  const time=ms=>ms<1000?'< 1 с':(ms>=60000?Math.floor(ms/60000)+' мин ':'')+Math.floor(ms/1000)%60+' с';
  const rub=c=>c==null?'нет суммы':(c/100).toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₽';
  const messenger=v=>v==='max'?'MAX':'Telegram';
  const source=v=>({budget:'Меню под бюджет',list:'Список покупок',campaign:'Ссылка кампании'})[v];
  const short=k=>k.slice(0,7).toUpperCase();
  function field(dl,name,value){
    if(value!=null&&value!=='')dl.append(node('dt','',name),node('dd','',value));
  }
  function entry(out,at,text,warning=false){
    if(!text)return;
    const li=node('li',warning?'fi-warn':'');
    const t=node('time','',clock(at,false));t.dateTime=at;t.title=clock(at);
    li.append(t,node('span','',text));out.append(li);
  }
  function format(i,v,stores,brief=false){
    if(v==null)return '';
    if(i===0)return v.map(j=>stores[j]).join(', ')||'Нет выбранных магазинов';
    if(i===1)return 'Взрослых '+v[0]+' · детей '+v[1];
    if(i===2){
      const parts=[],days=['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
      for(let j=0;j<3;j++){
        const counts=days.map((d,k)=>v[k*3+j]?d+' × '+v[k*3+j]:null).filter(Boolean);
        if(counts.length){
          const regular=days.every((_,k)=>v[k*3+j]===(k<counts.length?v[j]:0));
          const text=regular&&counts.length>1?'Пн–'+days[counts.length-1]+' × '+v[j]:counts.join(', ');
          parts.push(['Завтраки','Обеды','Ужины'][j]+' — '+text);
        }
      }
      const totals='Приёмов пищи '+v.filter(Boolean).length+' · порций '+v.reduce((a,b)=>a+b,0);
      return brief?totals:[totals,...parts].join('\n');
    }
    if(i===3)return rub(v*100);
    if(i===4){
      const labels={stove:'плита',oven:'духовка',airfryer:'аэрогриль',multi:'мультиварка',microwave:'микроволновка',grill:'электрогриль',steam:'пароварка'};
      return [{any:'На ваш вкус',quick:'Побыстрее',simple:'Попроще',variety:'Разнообразнее'}[v.style],...v.devices.map(d=>labels[d])].join(', ');
    }
    if(i===5||i===6)return 'Позиций '+v;
    if(i===7&&Number.isInteger(v.base)){
      const route=[v.first,v.second].filter(Number.isInteger).map(id=>stores[id]).join(' + ');
      return route+' · '+rub(v.cost)+' за неделю · основной магазин '+stores[v.store]+' '+rub(v.base)+
        ' · экономия за неделю '+rub(v.base-v.cost)+(v.second!==null?' · из неё за второй заход '+rub(v.single-v.cost):'')+
        ' · за 4 недели '+rub(v.month);
    }
    if(i===7)return stores[v.store]+' · '+(v.cost===null?'цены неполные':rub(v.cost));
  }
  function answers(dl,values,stores,edits=[]){
    values?.forEach((v,i)=>field(dl,steps[i]+(edits[i]?' · черновик':''),format(i,v,stores)));
    const cost=values?.[7]?.cost,limit=values?.[3];
    if(cost!=null&&limit&&!edits[3]){
      const delta=cost-limit*100;
      field(dl,'К бюджету',delta===0?'Ровно по бюджету':(delta>0?'Выше на ':'Ниже на ')+rub(Math.abs(delta)));
    }
  }
  function shell(key,at,title,caption,theme=''){
    const box=node('details'),summary=node('summary');
    box.dataset.card=key;
    summary.append(node('small','',clock(at)+' · '+short(key)),node('strong',theme,title));
    if(caption)summary.append(node('span','',caption));
    box.append(summary);list.append(box);
    return box;
  }
  function renderOrder(r,stores,run){
    const text=r.claimed?'Меню получено':r.paid?'Оплачено, меню ещё не получено':r.expired?'Не оплачен · срок истёк':'Пока не оплачен';
    const box=shell(r.key,r.at,text,messenger(r.platform)+' · '+rub(r.amount)+(r.handoff?' · переход к кассе отправлен':''),r.paid?'fi-good':'fi-warn');
    const dl=node('dl');
    field(dl,'Ссылка',source(r.edition)||'Без подтверждённой метки');
    field(dl,'Визит',r.visit?short(r.visit):'Связь не установлена');
    if(r.widget?.length){
      for(const row of r.widget){
        const e=row.events;
        const duration=row.ms===null?'':(row.ms/1000).toLocaleString('ru-RU',{maximumFractionDigits:1})+' с в видимом окне';
        field(dl,'Касса · '+clock(row.at),[e.window?'Окно показано':'Показ окна не зафиксирован',
          duration,cashboxOutcome(e),e.answer?'Ответ — '+cashboxReason[e.answer]:e.survey?'Вопрос показан, ответа нет':''].filter(Boolean).join(' · '));
      }
    }else field(dl,'Встроенная касса','Нет данных о попытках');
    field(dl,'Отдельная страница оплаты',r.handoff?clock(r.handoff)+' · отправок '+r.handoffs:r.handoffs==null?'Нет данных':'Отправка не зафиксирована');
    field(dl,'Оплата',r.paid?clock(r.paid):'Подтверждения нет');
    if(r.issued)field(dl,'Выдана ссылка',clock(r.issued));
    if(r.claimed)field(dl,'Получено в боте',clock(r.claimed));
    if(r.values){
      const values=r.values.slice();
      if(stores[r.store])values[7]={store:r.store,cost:r.basket};
      answers(dl,values,stores);
    }
    box.append(dl);
    if(!r.paid){
      const btn=node('button','','Проверить в Робокассе'),note=node('p','','Показ окна не подтверждает загрузку формы. Действия внутри неё видны только по сообщениям Робокассы.');
      btn.type='button';
      btn.onclick=async()=>{
        btn.disabled=true;note.textContent='Проверяем статус…';
        try{
          const result=await api('family-payment','POST',{key:r.key});
          if(run===revision)note.textContent=provider[result.status]||'Касса не вернула статус. Повторите позже.';
        }catch(e){if(run===revision){if(e.status===401)showLogin();else note.textContent='Не удалось проверить статус. Повторите позже.';}}
        finally{btn.disabled=false;}
      };
      box.append(btn,note);
    }
  }
  function renderVisit(r,stores,since){
    const values=[],edits=[],durations=[],timeline=[],events=new Set(r.events.map(e=>e.action));
    let platform,reason,problem,stage,terms,final,latestStep,attempts=0,dropped=0;
    const kinds=new Set(r.steps.map(e=>e.kind));
    const precise=kinds.has('close')||kinds.has('failed_return');
    for(const ev of r.events){
      attempts+=ev.attempt>1?1:0;dropped=Math.max(dropped,ev.dropped);
      if(ev.action==='cancel'&&precise||ev.action==='error'&&r.events.some(e=>e.action.endsWith('_error'))||
          ev.action==='calculated'&&kinds.has('result')||ev.action==='checkout'&&kinds.has('submit'))continue;
      if(names[ev.action])timeline.push({at:ev.at,technical:ev.action==='notice_shown',text:names[ev.action]+(ev.ms!=null?' · за '+time(ev.ms):'')});
    }
    const focus={},levels=[];
    let lastStepAt=r.first;
    for(const e of r.steps){
      const {step:i,kind:k,value:v}=e;
      attempts+=e.attempt>1?1:0;dropped=Math.max(dropped,e.dropped);
      if(k==='landing'){
        if(v.startsWith('time_')){
          const code=v.slice(5);
          focus[code]=(focus[code]||0)+e.ms;
        }else if(v.startsWith('depth_'))levels.push(Number(v.slice(6)));
        else {
          const label=v.startsWith('seen_')?'На экране · '+sections[v.slice(5)]:landingLabels[v];
          if(label)timeline.push({at:e.at,text:label,technical:v.startsWith('meter_')||v==='sample_ready'});
        }
        continue;
      }
      durations[i]=(durations[i]||0)+e.ms;
      let text=names[k];
      if(k==='sample')text='Сравнили магазины в примере · '+v.map(j=>stores[j]).join(', ');
      if(k==='breakdown')text='Открыли детали · '+({month:'четыре недели',products:'выгода по продуктам',stores:'цены по магазинам'})[v];
      if(k==='open'){
        if(i===0&&stage==='close'){values.length=0;edits.length=0;platform=null;terms=null;}
        if(i<7){values[7]=null;terms=null;}
        text='Открыли шаг «'+steps[i]+'»';
      }
      if(['done','change','result'].includes(k)){
        values[i]=v;edits[i]=k==='change';
        text=steps[i]+(edits[i]?' · изменили · ':' · ')+format(i,v,stores,true);
      }
      if(k==='terms_on'||k==='terms_off')terms=k==='terms_on';
      if(k==='block')text=blocked[i];
      if(k==='platform'||k==='submit'){
        platform=messenger(v);text=(k==='submit'?'Нажали «Оплатить» · ':'Выбрали ')+platform;
      }
      if(k==='close')text='Закрыли на шаге «'+steps[i]+'»';
      if(k==='reason'){reason=choices[v];text='Ответ посетителя · '+reason;}
      if(!['reason','pause','sample','breakdown','pay_ready','terms_seen','pay_seen'].includes(k)){stage=k;latestStep=i;}
      if(e.at>lastStepAt)lastStepAt=e.at;
      if(text)timeline.push({at:lastStepAt,text});
    }
    timeline.sort((a,b)=>a.at.localeCompare(b.at));
    const paid=r.orders.some(o=>o.paid);
    const latest=timeline.slice().reverse().find(e=>!e.technical)?.text;
    const issues=timeline.filter(e=>Object.entries(names).some(([k,t])=>e.text===t&&
      (k.includes('error')||['timeout','menu_conflict','unpriced','no_key','checkout_limit','checkout_invalid','checkout_rejected',
      'checkout_network','checkout_unavailable','checkout_timeout'].includes(k)))||blocked.includes(e.text));
    problem=issues.at(-1)?.text;
    if(paid)final=r.orders.some(o=>o.claimed)?'Меню получено':'Оплата подтверждена';
    else if(stage==='close')final='Закрыли · '+steps[latestStep];
    else if(stage==='created')final='Заказ создан';
    else if(stage==='failed_return')final='Возврат без оплаты';
    else if(stage==='paid_screen'||events.has('redirect'))final='Переход к получению меню';
    else if(stage==='block')final=blocked[latestStep];
    else if(stage==='pay_blocked')final='Нажали «Оплатить» до принятия условий';
    else if(stage==='submit')final='Нажали «Оплатить»';
    else if(stage==='result'||['platform','terms_on','terms_off'].includes(stage))final='Расчёт получен';
    else if(latestStep!=null&&latestStep<7&&stage!=='open'&&stage!=='change'&&stage!=='done')final=latest;
    else if(latestStep!=null&&latestStep<7&&!issues.some(e=>e.at===r.last))final=(r.inactive?'Последний шаг':'Шаг')+' · '+steps[latestStep];
    else final=latest||'Нет данных о последнем шаге';
    const caption=[reason?'Ответ · '+reason:null,values[1]?format(1,values[1],stores):null,
      values[7]?format(7,values[7],stores):values[3]?'Бюджет '+format(3,values[3],stores):null,
      platform,problem&&problem!==final?problem:null].filter(Boolean).join(' · ');
    const totalTime=Object.values(focus).reduce((a,b)=>a+b,0);
    const depth=levels.length?Math.max(...levels):null;
    const brief=[totalTime?'На экране '+time(totalTime):null,depth?'Глубина от '+depth+'%':null].filter(Boolean).join(' · ');
    const box=shell(r.key,r.first,final,caption||brief||'Последнее событие в '+clock(r.last,false),paid?'fi-good':r.issue||stage==='close'?'fi-warn':'');
    if(reason)box.append(node('p','fi-feedback','Ответ посетителя — «'+reason+'»'));
    const dl=node('dl');
    field(dl,'Последнее действие',clock(r.last)+(r.inactive?' · нет действий от 30 мин':''));
    const elapsed=r.events.find(e=>e.action==='calculated')?.ms;
    if(elapsed!=null)field(dl,'До расчёта',time(elapsed));
    field(dl,'Источник',source(r.edition)||'Не подтверждён для этого визита');
    if(problem)field(dl,'Последняя проблема',problem);
    if(platform)field(dl,'Мессенджер',platform);
    if(terms!=null)field(dl,'Условия',terms?'Отмечены':'Отметку сняли');
    if(r.orders.length)field(dl,'Заказы',r.orders.map(o=>short(o.order)+' · '+(o.paid?'оплачен':'пока без оплаты')).join('\n'));
    else if(events.has('checkout')||stage==='created')field(dl,'Статус заказа','Нет связи с визитом. См. «Все заказы».');
    if(kinds.has('landing')){
      field(dl,'До анкеты',totalTime?'На экране '+time(totalTime):'Время не зафиксировано');
      if(depth)field(dl,'Глубина','Видно не менее '+depth+'% страницы');
      for(const [code,ms] of Object.entries(focus))field(dl,sections[code],time(ms));
    }
    answers(dl,values,stores,edits);
    box.append(dl);
    if(!r.steps.length)box.append(node('p','',r.first<since?'Этот визит начался до сбора подробностей. Сохранились только события.':'Ответы не зафиксированы.'));
    const measured=durations.slice(0,8).map((v,i)=>v?steps[i]+' '+time(v):null).filter(Boolean);
    if(measured.length)box.append(node('h4','','Время на видимых шагах'),node('p','',measured.join(' · ')));
    box.append(node('h4','','Ход визита'));
    const log=node('ol');
    for(const ev of timeline)entry(log,ev.at,ev.text);
    box.append(log);
    if(attempts||dropped)box.append(node('p','','Событий с повторной отправкой '+attempts+' · потерь зафиксировано не менее '+dropped));
  }
  function clear(){
    $('#fi-landing').hidden=true;$('#fi-landing').replaceChildren();
    revision++;list.replaceChildren();$('#fi-pages').hidden=true;
    $('#fi-count').textContent='';status.textContent='';$('#fi-help').textContent='';
  }
  async function refresh(next=0,preserve=false){
    const period=report?.familyOnly&&report.family?familyQuery(report).toString():null;
    const same=preserve&&currentPeriod===period;
    const opened=same?[...list.querySelectorAll('details[open]')].map(d=>d.dataset.card):[];
    currentPeriod=period;
    if(same)next=page;
    clear();
    if(!period||$('#dashboard').hidden)return;
    page=next;
    const run=revision,edition=$('#family-edition').value;
    for(const button of head.querySelectorAll('[data-fi]'))button.setAttribute('aria-pressed',String(filter.value===button.dataset.fi));
    status.textContent='Загружаем подробности…';
    try{
      const data=await api('family-details?'+period+'&'+new URLSearchParams({filter:filter.value,edition,page}));
      if(run!==revision||!report?.familyOnly)return;
      if(!data)throw Error();
      const {total,stores,visits,orders,pageSize,since}=data;
      $('#fi-count').textContent=(orders?'Заказов ':'Визитов ')+number(total);
      $('#fi-help').textContent=(orders?'Статус оплаты по серверному подтверждению. Без согласия заказ показан отдельно от визита.':
        'Одна карточка на визит. Подробные шаги с '+clock(since)+' мск. '+
        (edition==='all'?'Показан весь лендинг. ':'По объявлению видны только визиты с подтверждённой связью. ')+
        (filter.value==='stopped'?'Включены закрытия, проблемы и паузы от 30 минут без известного успеха. ':'')+
        'Пауза не означает отказ. Время учтено до последнего события на видимой вкладке.');
      if(filter.value==='landing'){
        $('#fi-help').textContent='Открыли страницу в выбранные даты. Начало анкеты не зафиксировано за доступное время. Визит может продолжаться. '+
          (edition==='all'?'Показан весь лендинг. ':'Только визиты с подтверждённой связью с объявлением. ')+
          (data.landingSince?'Подробности с '+clock(data.landingSince)+' мск. Время относится к самому крупному видимому блоку до последнего замера. Глубина учитывает высоту экрана.':'За эти даты подробности до анкеты ещё не собирались.');
        const group=data.landing;
        if(group?.measured){
          const panel=$('#fi-landing');panel.hidden=false;
          panel.append(node('h4','','Действия до анкеты · визитов с замерами '+number(group.measured)+' из '+number(total)));
          for(const [key,label] of [['comparison','Видели блок сравнения'],['compare','Перешли к сравнению цен'],['sample','Меняли магазины'],
            ['details','Раскрывали расчёт'],['faq','Открывали вопросы'],['price','Открывали вопрос о цене доступа'],['errors','Возникла ошибка сравнения'],
            ['depth25','Видели 25% страницы'],['depth50','Видели 50% страницы'],['depth75','Видели 75% страницы'],['bottom','Видели 95% страницы']]){
            const row=node('div'),bar=node('progress');bar.max=group.measured;bar.value=group[key];bar.setAttribute('aria-label',label);
            row.append(node('span','',label),bar,node('strong','',number(group[key])));panel.append(row);
          }
          if(group.berry?.visits){
            const sample=group.berry;
            panel.append(node('h4','','Версия с кастрюлей · '+number(sample.visits)+' визитов без старта анкеты'));
            for(const [key,label] of [['week','Видели пример недели'],['day','Меняли день'],['recipe','Открывали рецепт'],
              ['portions','Меняли число порций'],['stock','Отмечали запасы'],['list','Открывали список покупок']]){
              const row=node('div'),bar=node('progress');
              bar.max=sample.visits;bar.value=sample[key];bar.setAttribute('aria-label',label);
              row.append(node('span','',label),bar,node('strong','',number(sample[key])));panel.append(row);
            }
          }
        }
      }
      status.textContent=total?'':'За этот период совпадений нет.';
      if(visits)for(const r of visits)renderVisit(r,stores,since);
      if(orders)for(const r of orders)renderOrder(r,stores,run);
      for(const row of list.children)if(opened.includes(row.dataset.card))row.open=true;
      $('#fi-pages').hidden=total<=pageSize;
      $('#fi-prev').disabled=!page;$('#fi-next').disabled=(page+1)*pageSize>=total;
      $('#fi-page').textContent=(page+1)+' из '+Math.ceil(total/pageSize);
      if(jump){jump=false;head.scrollIntoView({block:'start'});}
    }catch(e){
      if(run!==revision)return;
      if(e.status===401)return showLogin();
      status.textContent='Подробности временно недоступны. Обновите отчёт.';
    }
  }
  $('#fi-shortcuts').addEventListener('click',e=>{
    const v=e.target.closest('[data-fi]')?.dataset.fi;
    if(v){filter.value=v;refresh();}
  });
  filter.addEventListener('change',()=>refresh());
  for(const [id,n] of [['#fi-prev',-1],['#fi-next',1]])$(id).addEventListener('click',()=>{
    void refresh(Math.max(0,page+n));head.scrollIntoView({block:'start'});
  });
  return {refresh,clear};
})();

function drawPayControls(data,edition){
  const arm=$('#pay-controls-arm').value;
  if(arm!=='all')data=data?.[arm];
  const note=$('#pay-controls-note'),body=$('#pay-controls-rows'),group=data?.[edition];
  body.replaceChildren();
  $('#pay-controls-table').hidden=$('#pay-controls-help').hidden=!group?.ready;
  if(!group){
    note.textContent='За этот период данных о видимости условий и кнопки нет.';
    return;
  }
  const scope=edition==='all'?'Весь сайт, включая визиты без метки.':'Только визиты с подтверждённой привязкой к выбранному объявлению.';
  const start=new Date(data.since).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'});
  note.textContent=`Сбор с ${start} МСК. ${scope} Даты по первому появлению формы в визите. Дальнейшие действия учтены на момент отчёта.`+
    (group.ready?'':' За выбранные даты визитов с замером нет.');
  for(const [key,label,base=group.ready] of [
    ['ready','Результат с формой оплаты'],['termsSeen','Галочка условий попала на экран'],
    ['paySeen','Кнопка «Оплатить» попала на экран'],['accepted','Приняли условия'],
    ['submitted','Начали оформление'],['blocked','Нажали неактивную кнопку до принятия условий'],
    ['acceptedAfter','После попытки приняли условия',group.blocked],
    ['submittedAfter','После попытки начали оформление',group.blocked]
  ]){
    const tr=node('tr'),th=node('th','',label);th.scope='row';
    const pct=base?(group[key]/base).toLocaleString('ru-RU',{style:'percent',maximumFractionDigits:1}):'—';
    tr.append(th,node('td','',number(group[key])),node('td','',pct));body.append(tr);
  }
}
function drawShopTest(test,edition){
  const body=$('#shop-rows'),note=$('#shop-coverage');
  body.replaceChildren();
  $('#family-shop-test').hidden=edition!=='all';
  if(edition!=='all')return;
  if(!test){note.textContent='За этот период данных сравнения нет.';return;}
  const start=new Date(test.since).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'});
  note.textContent='С '+start+' МСК. Весь сайт, включая визиты без рекламной метки. Вариант случайный 50/50. Даты по началу визита. Действия и доли считаем за первые 10 минут только для визитов, у которых этот срок прошёл.';
  for(const [key,title] of [['seen','Увидели первый экран'],['mature','Прошло 10 минут'],['picked','Выбрали магазин вверху'],
    ['quiz','Начали анкету'],['quizRate','Доля начавших'],['calculated','Увидели расчёт'],['calcRate','Доля с расчётом'],
    ['errors','Ошибки примера или расчёта']]){
    const tr=node('tr'),th=node('th','',title);
    th.scope='row';tr.append(th);
    for(const t of [test.control,test.picker]){
      const ratio=key==='quizRate'?'quiz':key==='calcRate'?'calculated':null;
      const unavailable=key==='picked'&&t===test.control||(!t.mature&&key!=='seen'&&key!=='mature');
      tr.append(node('td','',unavailable?'—':ratio?(t[ratio]/t.mature).toLocaleString('ru-RU',{style:'percent',maximumFractionDigits:1}):number(t[key])));
    }
    body.append(tr);
  }
}
$('#pay-controls-arm').addEventListener('change',()=>drawPayControls(report?.family?.payControls,$('#family-edition').value));
function drawPriceTest(family,edition) {
  const wall=$('#fp-test').value==='paywallTest',test=wall?family?.paywallTest:family?.priceTest;
  const arms=wall?['shopping','calendar']:['month','week'];
  $('#fp-a').textContent=wall?'A · Покупки':'A · 200 ₽/мес.';
  $('#fp-b').textContent=wall?'B · Календарь':'B · 50 ₽/нед.';
  const body=$('#fp-rows'),note=$('#fp-coverage'),allocation=$('#fp-allocation');
  body.replaceChildren();
  allocation.hidden=true;
  const onlyBlocks=$('#fp-cohort').value==='blocks',a=test?.allocation;
  if(!test||onlyBlocks&&!a){note.textContent='За этот период данных теста нет.';return;}
  const source=$('#fp-source').value,scenario=$('#fp-case').value;
  const rows=test.rows.filter(r=>(!onlyBlocks||r.blockAssignment)&&(source==='site'||(r.edition&&(edition==='all'||r.edition===edition)))&&
    (scenario==='all'||r.scenario===scenario));
  const stats=arms.map(v=>{
    const totals={};
    for(const k of ['seen','intent','ordered','paid','claimed','mature','paid7'])
      totals[k]=rows.filter(r=>r.variant===v).reduce((n,r)=>n+r[k],0);
    return totals;
  });
  const fraction=(n,d)=>d?(n/d).toLocaleString('ru-RU',{style:'percent',maximumFractionDigits:2}):'—';
  const date=value=>new Date(value).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'});
  note.textContent='С '+date(onlyBlocks?a.since:test.since)+' МСК. В обоих случаях 200 ₽ за 30 дней. '+
    (onlyBlocks?'Только первый показ при новом назначении. ':'Первый видимый показ за визит, включая повторные визиты. ')+
    'Каждый этап учитывается один раз на показ. Итог за 7 суток доступен после полных семи суток наблюдения.';
  if(a){
    allocation.hidden=false;
    allocation.textContent='С '+date(a.since)+' МСК каждые четыре новых браузера получают два A и два B в случайном порядке. Вариант сохраняется до 30 дней. '+
      (source==='site'&&scenario==='all'?
        'За выбранные даты по всему сайту назначено A — '+number(a[arms[0]])+', B — '+number(a[arms[1]])+'. Ошибок получения варианта — '+number(a.errors)+'. ':
        'Баланс действует по всему сайту. ')+
      'Назначение учитывается до показа. В выбранный период может попасть часть блока.';
  }
  for(const [key,title] of [['seen','Увидели цену'],['intent','Начали оформление'],['ordered','Создали заказ'],['paid','Оплатили к текущему моменту'],['claimed','Получили меню'],['rate','Оплатили из увидевших'],['mature','Прошло 7 суток'],['paid7','Оплатили за 7 суток'],['rate7','Конверсия за 7 суток']]){
    const tr=node('tr'),th=node('th','',wall&&key==='seen'?'Увидели экран оплаты':title);
    th.scope='row';tr.append(th);
    for(const t of stats)tr.append(node('td','',key==='rate'?fraction(t.paid,t.seen):key==='rate7'?fraction(t.paid7,t.mature):key==='paid7'&&!t.mature?'—':number(t[key])));
    body.append(tr);
  }
}
for(const id of ['#fp-test','#fp-source','#fp-case','#fp-cohort'])$(id).addEventListener('change',()=>drawPriceTest(report?.family,$('#family-edition').value));
function drawFamilyReport(data) {
  const f=data.family, edition=$('#family-edition').value;
  window.FamilyUsageDashboard?.refresh(f,edition,api,showLogin);
  drawPayControls(f?.payControls,edition);
  drawShopTest(f?.shopTest,edition);
  drawPriceTest(f,edition);
  const body=$('#family-steps'),spend=$('#family-spend');
  body.replaceChildren();
  spend.replaceChildren();
  $('#family-date').textContent='';
  $('#family-coverage').textContent='';
  const delivery=f?.delivery?.[edition],rows=$('#family-delivery-rows');
  rows.replaceChildren();
  $('#family-delivery-table').hidden=!delivery;
  $('#family-delivery-note').textContent='За этот период данных о передаче нет.';
  if(!f){$('#family-date').textContent='Статистика сайта пока недоступна.';return;}
  const money=n=>(n/100).toLocaleString('ru-RU',{style:'currency',currency:'RUB'});
  const date=d=>d.split('-').reverse().join('.');
  const stamp=t=>new Date(t).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  if(delivery){
    $('#family-delivery-note').textContent='Сбор с '+stamp(f.delivery.since)+' МСК. В таблице учтены только выбранные ссылки.';
    for(const [key,label] of [['valid','В ссылке есть корректный по формату yclid'],['missing','В ссылке нет yclid'],
      ['invalid','Метка yclid некорректна или повторяется'],['tagged','Просмотр с yclid передан счётчику'],
      ['hit','Счётчик сообщил об отправке просмотра с yclid'],['result','Цель показа расчёта передана счётчику'],
      ['goal','Счётчик сообщил об отправке цели'],['retried','Сайт принял расчёт после повтора']]){
      const tr=node('tr'),th=node('th','',label);
      th.scope='row';tr.append(th,node('td','',number(delivery[key])));rows.append(tr);
    }
  }
  const ad=data.spend?.[edition],selected=edition==='all'?f.tagged:f.byEdition[edition];
  const range=f.from===f.to?date(f.from):date(f.from)+' – '+date(f.to);
  $('#family-date').textContent='Директ № 717740041 · '+range+(ad?' · данные Директа на '+stamp(data.spend.at)+' МСК':'');
  for(const [label,value] of [['Показы',ad?.impressions],['Клики',ad?.clicks],['Расход с НДС',ad?.kopecks]]){
    const item=node('div','',label);
    item.append(node('strong','',value==null?(data.spend===undefined?'…':'Нет данных'):label==='Расход с НДС'?money(value):number(value)));
    spend.append(item);
  }
  const partial=Date.parse(f.since)>Date.parse(f.from+'T00:00:00+03:00');
  $('#family-coverage').textContent=(data.spend===null?'Директ временно недоступен. ':'')+
    (partial?'Метки считаем с '+stamp(f.since)+' МСК. Более ранние действия видны только в колонке «Весь сайт».':
    'В колонке «С меткой» учтены ссылки выбранной кампании или объявления. Они также входят в общий итог сайта.');
  const links=f.orderClicks?.[edition];
  $('#family-coverage').textContent+=links?
    ' Из заказов за период сейчас связаны с рекламным кликом '+number(links.orders)+', из них оплачены '+number(links.paid)+
    '. Сбор с '+stamp(f.orderClicks.since)+' МСК. Связи храним сутки до оплаты и до 21 дня с оформления при оплате. Зачёт конверсий проверяйте в Директе.':
    ' Данные о привязке покупок к клику за этот период недоступны.';
  const grant=f.funnel?.[edition];
  if(grant)$('#family-coverage').textContent+=' С '+stamp(f.funnel.since)+' МСК по выбранным ссылкам открыли анкету с аналитикой '+
    number(grant.grants)+' раз. Счётчик вернул ClientID в '+number(grant.ready)+' случаях, ошибок и тайм-аутов без восстановления — '+
    number(grant.failed)+'. Заказов с ClientID — '+number(grant.clients)+', из них оплачено — '+number(grant.paid)+
    '. Заказы с двумя идентификаторами входят в оба подсчёта. Отозванные и истёкшие связи исключены.';
  for(const [key,label] of [['view','Визиты'],['quiz','Начали анкету'],['calculated','Получили расчёт'],
    ['checkout','Начали оформление'],['orders','Создали заказ'],['paid','Оплатили'],['claimed','Получили меню'],
    ['kopecks','Оплачено'],['cancel','Закрыли форму'],['error','Столкнулись с ошибкой']]){
    const row=node('tr'),heading=node('th','',label);
    heading.scope='row';row.append(heading);
    for(const source of [selected,f.site])row.append(node('td','',key==='kopecks'?money(source[key]):number(source[key])));
    body.append(row);
  }
}
async function renderFamilyReport(data) {
  drawFamilyReport(data);
  void insights.refresh(0,true);
  if(!data.family)return;
  let result;
  try { result=await api('family-spend?'+familyQuery(data)); }
  catch(error) { if(error.status===401 && report===data)return showLogin(); }
  if(report!==data || $('#dashboard').hidden)return;
  data.spend=result?.from===data.family.from && result?.to===data.family.to ? result.stats : null;
  drawFamilyReport(data);
}
async function renderCollectionStats(data) {
  const label=$('#journey-direct');
  label.textContent='Загружаем статистику Директа…';
  let stats;
  try { ({stats}=await api('collection-ad')); }
  catch(error) { if(error.status===401 && report===data)return showLogin(); }
  if(report!==data)return;
  label.textContent=stats ? 'Директ за всё время · Показы — '+number(stats.impressions)+' · Клики — '+number(stats.clicks)+
    ' · '+(stats.stale?'последние данные за ':'обновлено ')+new Date(stats.syncedAt).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК'
    : 'Статистика Директа временно недоступна. Ниже показаны данные сайта и ботов.';
}
function render(data) {
  report = data;
  void renderInterviews(data);
  void renderPilot(data,'auto');
  void renderPilot(data,1);
  void renderPilot(data,2);
  const preview = data.ownerSurveyPreview, panel = $('#owner-survey');
  if (panel) {
    panel.hidden = !preview;
    if (preview) {
      const [counts, note] = panel.querySelectorAll('p');
      counts.textContent = 'Запуски — ' + preview.runs + '. Приглашение доставлено — ' + preview.delivered
        + '. Согласились — ' + preview.accepted + '. Отказались — ' + preview.declined
        + '. Ответили на первый вопрос — ' + preview.answered + '. Завершили — ' + preview.finished
        + '. Пропустили отзыв — ' + preview.skipped + '. Пробные активации — ' + preview.activated + '.';
      note.textContent = 'С ' + new Date(preview.since).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })
        + ' МСК. Считаем прохождения одного владельца. Среднее время от согласия до завершения — '
        + (preview.seconds == null ? 'нет данных' : number(preview.seconds) + ' с')
        + '. Устаревшие нажатия — ' + preview.rejected + '. Ошибки — ' + preview.failures + '.';
    }
  }
  renderPlacement(data);
  if(data.journeyOnly||data.familyOnly) {
    window.LandingHeatmapDashboard?.clear();
    $('#dashboard-loading').hidden=true;
    $('#login').hidden=true;
    $('#dashboard').hidden=false;
    $('#contour').textContent=data.familyOnly?'Сайт':'Telegram и MAX';
    $('#updated').textContent='Обновлено '+new Date(data.generatedAt).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК';
    if(data.familyOnly)void renderFamilyReport(data);
    else void renderCollectionStats(data);
    return;
  }
  window.UserAdJourneysDashboard?.refresh(data);
  window.CatalogVisitsDashboard?.refresh(data);
  window.LandingHeatmapDashboard?.refresh(data,showLogin);
  renderProductAnalytics(data);
  $('#page-error').textContent = data.remoteFunnel?.error || '';
  $('#page-error').hidden = !data.remoteFunnel?.error;
  renderLandingStats(data);
  renderDirectStats(data.directStats);
  renderAttribution(data.attribution || []);
  $('#attribution').closest('section').hidden = data.platform === 'max';
  renderPriceExperiment(data.priceExperiment);
  renderRecipeActivity(data);
  $('#dashboard-loading').hidden = true; $('#login').hidden = true; $('#dashboard').hidden = false;
  $('#contour').textContent = data.preview ? 'Демо данные' : data.platform === 'max' ? 'MAX-бот' : data.platform === 'combined' ? 'Telegram и MAX' : data.contour === 'main' ? 'Основной бот' : 'Тестовый бот';
  const time = value => new Date(value).toLocaleTimeString('ru-RU', { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit' });
  $('#updated').textContent = `Бот: ${time(data.generatedAt)} МСК${data.directStats ? ` · Директ: ${data.directStats.syncedAt ? `${time(data.directStats.syncedAt)} МСК` : 'ожидаем данные'}` : ''}`;
  if (data.remoteFunnel) $('#updated').textContent += data.remoteFunnel.generatedAt ? ` · MAX: ${time(data.remoteFunnel.generatedAt)} МСК` : ' · MAX: недоступен';

  const coverage = data.advertisingCoverage;
  const advertisingNote = data.directStats?.aggregate
    ? coverage.includedCampaignCount < coverage.campaignCount ? `Есть данные по ${coverage.includedCampaignCount} из ${coverage.campaignCount} кампаний Директа` : `По всем кампаниям Директа: ${coverage.campaignCount}`
    : data.clickSource === 'direct' ? 'По статистике Директа' : 'По статистике площадки';
  const metrics = [ ['Показы рекламы', data.impressions, advertisingNote], [data.clickSource === 'direct' ? 'Клики рекламы' : 'Обращения к ссылке', data.clicks, data.clickSource === 'direct' ? advertisingNote : 'Включая повторные открытия'], ['Запустили бота', data.totals.starts, data.platform === 'combined' ? data.remoteFunnel?.status === 'error' ? 'Учтён только Telegram' : 'Аккаунты Telegram и MAX' : 'Уникальные пользователи'], ['Результат подбора', data.totals.firstRecipe, 'Рецепт или предложенные варианты'], ['Выбрали рецепт', data.totals.selectedRecipe, 'Выбрали блюдо из предложенных'], ['Начали триал', data.totals.trial, 'Активировали 7 дней'], ['Оплатили', data.totals.paid, 'Подтверждённые оплаты'] ];
  if(data.campaignPlatformOutcomes)for(const metric of metrics.slice(2))metric[0]='Telegram: '+metric[0];
  $('#metrics').replaceChildren(...metrics.map(([label, value, note]) => { const card = node('article', 'metric'), title = node('p', 'metric-label'); title.append(node('span', 'stage-dot'), document.createTextNode(label)); card.append(title, node('p', `metric-number${value === null ? ' unknown' : ''}`, number(value)), node('p', 'metric-note', note)); return card; }));
  const ordered = [['Запустили бота', data.ordered.starts], ['Результат подбора', data.ordered.firstRecipe], ['Начали триал', data.ordered.trial], ['Оплатили', data.ordered.paid]];
  $('#funnel').replaceChildren(...ordered.map(([label, value]) => { const row = node('div', 'funnel-row'), track = node('div', 'bar-track'), bar = node('div', 'bar'); bar.style.width = `${data.ordered.starts ? value / data.ordered.starts * 100 : 0}%`; track.append(bar); row.append(node('span', 'funnel-label', label), track, node('span', 'funnel-count', number(value))); return row; }));
  $('#funnel-note').textContent = !data.campaign ? data.directStats?.aggregate ? 'Показы и клики — по кампаниям Директа. Запуски и следующие этапы включают всех пользователей, в том числе органику. Конверсия из клика учитывает только рекламные запуски.' : 'Общий запуск включает органику. Для оценки рекламы выберите отдельное размещение.' : `Новые пользователи этого размещения.${data.returningStarts ? ` Повторных пользователей: ${number(data.returningStarts)}.` : ''}`;
  if (data.remoteFunnel?.error) $('#funnel-note').textContent += ' ' + data.remoteFunnel.error;
  if (data.platform === 'max') $('#funnel-note').textContent += ' Источник определяется по метке запуска MAX. Отдельное открытие чата неизвестно.';
  if(data.campaignPlatformOutcomes)$('#funnel-note').textContent+=' Карточки, основная воронка и её конверсии относятся к Telegram. Trial и оплаты обоих ботов показаны отдельно в разделе «Результаты размещения по платформам». Клики между платформами не складываются.';
  const c = data.conversions;
  const conversions = [['Показ → клик', c.clickFromImpression], [data.clickSource === 'direct' ? 'Клик → запуск' : 'Обращение → запуск', c.startFromClick], ['Запуск → подбор', c.firstRecipeFromStart], ['Подбор → триал', c.trialAfterRecipe], ['Триал → оплата', c.paidAfterTrial], ['Подбор → выбор блюда', c.selectionFromRecipe]];
  if(data.campaignPlatformOutcomes)for(const conversion of conversions.slice(1))conversion[0]='Telegram: '+conversion[0];
  $('#conversions').replaceChildren(...conversions.map(([label, value]) => { const row = node('div', 'conversion'); row.append(node('span', 'conversion-label', label), node('span', `conversion-value${value === null ? ' empty' : ''}`, percent(value))); return row; }));
  $('#placement-count').textContent = `${data.campaigns.length} размещений`;
  $('#empty-placements').hidden = Boolean(data.campaigns.length); $('#placements').closest('.table-scroll').hidden = !data.campaigns.length;
  $('#placements').replaceChildren(...data.campaigns.map(campaign => { const row = node('tr'), title = node('td', '', campaign.name); title.append(node('small', '', campaign.slug)); const actions = node('td');
    const choices = [['Открыть воронку', () => load(campaign.slug)], ['Скопировать ссылку', () => copyLink(campaign.slug)]];
    if (campaign.statsSource !== 'direct') choices.push(['Внести статистику', () => editStats(campaign)]);
    for (const [label, action] of choices) { const button = node('button', 'secondary', label); button.addEventListener('click', action); actions.append(button); }
    row.append(title, node('td', '', number(campaign.impressions)), node('td', '', number(campaign.reach)), actions); return row;
  }));
  $('#tracking-note').textContent = `Учёт рекламных переходов начат ${new Date(data.trackingSince).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })}. Старые клики не восстановлены.${data.historicalStartsWithoutDate ? ` Старых запусков без точной даты: ${number(data.historicalStartsWithoutDate)}.` : ''}`;
  $('#payment-note').textContent = data.testPaidUsers || data.unclassifiedPaidUsers ? `Не включены в оплаты: тестовые пользователи — ${data.testPaidUsers}; старые платежи без подтверждённого режима — ${data.unclassifiedPaidUsers}.` : '';

}
function renderRecipeActivity(data) {
  const a = data.recipeActivity || {};
  const metrics = [
    ['Вернулись за рецептом', a.returnedAnyRecipeUsers, `Без двойного счёта: ${percent(a.anyReturnRate ?? null)} от ${number(a.engagedRecipeUsers ?? null)} аккаунтов с результатом или открытием`, true],
    ['За новым результатом', a.returnedRecipeUsers, `В другой день: ${percent(a.returnRate ?? null)} получивших результат`],
    ['К прежнему рецепту', a.rereadRecipeUsers, 'Открыли в другой день ранее открытый, доставленный целиком или сохранённый рецепт'],
    ['Открыли полный рецепт', a.fullRecipeUsers, `Аккаунты; открытий: ${number(a.fullRecipeOpens ?? null)}`],
    ['Получили результат', a.recipeUsers, 'Аккаунты; отдельный запрос или открытая подборка'],
    ['Подготовлено рецептов', a.preparedRecipes, 'Варианты подбора и отдельные запросы'],
    ['Повторный подбор', a.repeatRecipeUsers, 'Два и более, включая тот же день'],
    ['Добавлено в коллекцию', a.savedRecipes, `Добавили пользователи: ${number(a.savedRecipeUsers ?? null)}`],
    ['Старые напоминания настраивали', a.notificationUsers, `Рассылка отключена. Сохранённых включённых расписаний: ${number(a.notificationsEnabledUsers ?? null)}`]
  ];
  $('#recipe-activity').replaceChildren(...metrics.map(([label, value, note, key]) => {
    const card = node('article', `metric${key ? ' key-metric' : ''}`);
    card.append(node('p', 'metric-label', label), node('p', `metric-number${value == null ? ' unknown' : ''}`, number(value ?? null)), node('p', 'metric-note', note));
    return card;
  }));
  const since = value => value ? new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) + ' МСК' : 'нет данных';
  $('#activity-note').textContent = 'Возврат — новый результат или открытие прежнего рецепта в другой календарный день по Москве. Общий итог объединяет аккаунты внутри платформы. Все числа за всё время с выбранным источником; это не D1/D7 retention и не факт приготовления.'
    + (data.platform === 'combined' ? data.remoteFunnel?.status === 'error' ? ' Сейчас учтён только Telegram.' : ' Учтены аккаунты Telegram и MAX.' : '')
    + ` Начало учёта открытий: ${since(a.trackingSince)}.${a.trackingSinceMax ? ` MAX: ${since(a.trackingSinceMax)}.` : ''}`
    + ' Старые открытия неизвестны; первый наблюдаемый просмотр сохранённого в прошлый день рецепта уже подтверждает возвращение к нему. Часть старых запросов очищена. Сумма платформ — аккаунты, без сопоставления людей.';
  const j = data.trialJourney || {};
  $('#trial-journey').replaceChildren(...[
    ['Увидели предложение', j.offered], ['Затем нажали начать', j.clicked],
    ['Затем активировали триал', j.activated], ['Затем открыли рецепт', j.opened],
    ['Нажали начать, все пути', j.clickUsers], ['Активировали, все пути', j.activationUsers],
    ['Оплатили без триала', j.paidWithoutTrialUsers]
  ].map(([label, value]) => {
    const card = node('article', 'metric');
    card.append(node('p', 'metric-label', label), node('p', 'metric-number', number(value ?? null)), node('p', 'metric-note', 'Аккаунты'));
    return card;
  }));
}
function renderLandingStats(data) {
  const stats = data.landingStats;
  $('#landing-panel').hidden = !stats;
  if (!stats) return;
  const metrics = [['Открытия лендинга', stats.totalViews, 'Видимая страница в браузере'], [data.campaign ? 'Из этого размещения' : 'С рекламными метками', data.campaign ? stats.views : stats.taggedViews, 'По меткам страницы'], ['Переходы в Telegram', stats.telegramClicks, 'С лендинга, по выбранному фильтру'], ['Переходы в MAX', stats.maxClicks ?? null, 'Нажатия, не старты. Подтверждённые старты, trial и оплаты — в результатах размещения по платформам. Привязка новых переходов с ' + (stats.maxAttributionSince ? new Date(stats.maxAttributionSince).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) + ' МСК' : 'недоступной даты')], ['Запустили Telegram-бота', stats.starts, 'Подтверждённый новый запуск после перехода']];
  for(const item of stats.directLinks||[]) {
    const label=item.platform==='max'?'MAX':'Telegram';
    metrics.push([`${label}: доставка нажатий`,item.received,`Прямые ссылки с ${stats.directLinksSince?new Date(stats.directLinksSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК':'неизвестной даты'}. Подготовка ссылки не считается нажатием. Доставка дольше 5 секунд: ${number(item.delayed)}; сообщения о потере очереди: ${number(item.dropped)}; недоступное хранилище: ${number(item.storageErrors)}. Полностью недоставленные события неизвестны.`]);
    if(item.platform==='telegram')metrics.push(['Telegram: переход подтверждён запуском',item.recoveredWithoutReceipt,'Запуск пришёл без события нажатия. Включён в переходы один раз; время перехода ограничено временем запуска.']);
  }
  for (const item of stats.startOutcomes || []) {
    const label=item.platform==='max'?'MAX':'Telegram';
    const since=item.trackingSince ? new Date(item.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК' : 'нет данных';
    const platformMetrics = [
      [`${label}: к новым пользователям`,item.newUsers,'Переходы с первым запуском чата. Считаются метки, а не аккаунты.'],
      [`${label}: к прежним пользователям`,item.existingUsers,'Переходы только с повторными запусками; первый рекламный источник аккаунта сохранён.'],
      [`${label}: без запуска`,item.withoutStart,`Пока нет подтверждения. Полный учёт с ${since}. Из них моложе суток: ${number(item.pending24h)}. Это не доказанный отказ.`],
      [`${label}: старая история без подтверждения`,item.historicalUnknown,'Переходы до полного учёта повторов. Причина неизвестна.'],
      [`${label}: все запуски по меткам лендинга`,item.launches,`Включая повторные, с ${since}. Повторная доставка того же события не увеличивает счётчик.`],
      [`${label}: исключения и неполные данные`,item.status==='ready'?item.excludedInternal+item.missingToken:null,`Внутренние проверки: ${number(item.excludedInternal)}. Без метки: ${number(item.missingToken)}. Метки с новым и повторным запуском: ${number(item.bothKinds)} — включены в новые.`]
    ];
    metrics.push(...platformMetrics.map(([title,value,note])=>[title,value,item.status==='ready'?note:'Подтверждения запусков сейчас недоступны. Отсутствие данных не означает ноль запусков.']));
  }
  $('#landing-metrics').replaceChildren(...metrics.map(([label, value, note]) => { const card = node('article', 'metric'); card.append(node('p', 'metric-label', label), node('p', 'metric-number', number(value)), node('p', 'metric-note', note)); return card; }));
  $('#landing-status').textContent = `Учёт начат ${new Date(stats.trackingSince).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} МСК. Предыдущие открытия неизвестны. Повторное открытие страницы считается отдельно. Mini App не считается открытием лендинга.`;
  if (stats.maxTrackingSince) $('#landing-status').textContent += ` Переходы в MAX считаются с ${new Date(stats.maxTrackingSince).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} МСК, прежние переходы неизвестны. Одно посещение может перейти в обе платформы; их счётчики не складываются в уникальных посетителей.`;
  $('#landing-html-loads').textContent = `Серверных загрузок HTML: ${number(stats.htmlLoads)}. Они могут включать Mini App и не подтверждают просмотр лендинга. Просмотр засчитывается, когда видимая страница отправила событие из браузера; при выключенном JavaScript событие не поступит. Известные проверки ссылок исключены.`;
}
function renderDirectStats(stats) {
  $('#direct-panel').hidden = !stats;
  if (!stats) return;
  $('#direct-panel h2').textContent = stats.aggregate ? 'Яндекс Директ — общий итог' : 'Яндекс Директ';
  const money = value => value === null ? 'Нет данных' : `${Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₽`;
  $('#direct-values').textContent = `Показы: ${number(stats.impressions)} · Клики в Директе: ${number(stats.clicks)} · Расход с НДС: ${money(stats.costRub)} · Средний клик с НДС: ${money(stats.cpcRub)}`;
  const updated = stats.syncedAt ? `${stats.aggregate ? 'Данные всех учтённых кампаний не старше' : 'Последний импорт'}: ${new Date(stats.syncedAt).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} МСК.` : 'Первый импорт ещё не завершён.';
  $('#direct-status').textContent = `${updated} ${stats.status === 'error' ? stats.error : stats.status === 'waiting' ? 'Отчёт готовится.' : 'Автоматическое обновление каждые 5 минут.'} Статистика площадки может поступать с задержкой. Уникальный охват на поиске недоступен.`;
  if (stats.aggregate) $('#direct-status').textContent += ` Учтено кампаний: ${stats.includedCampaignCount} из ${stats.campaignCount}.`;
  $('#link-requests').textContent = report.platform === 'max'
    ? 'Прямая ссылка в MAX: обращения к промежуточной странице не собираются. Клики берутся из Директа, запуск — из события MAX.' : `Обращения к рекламной ссылке: ${number(report.linkRequests)}. Включают повторные открытия и проверки ссылки; это не число оплаченных кликов.`;
  $('#direct-sync').disabled = report.preview || report.contour !== 'main';
}
$('#direct-sync').addEventListener('click', () => load(undefined, { sync: true }));
function renderPriceExperiment(experiment) {
  $('#price-experiment').hidden = !experiment;
  if (!experiment) return;
  const money = value => value === null ? 'Нет данных' : `${Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₽`;
  $('#price-variants').replaceChildren(...experiment.rows.map(variant => {
    const row = node('tr'), title = node('td', '', `${variant.variant} · ${variant.variant === 'B' ? 'Код выдан' : 'Код не выдан'}`);
    title.append(node('small', '', variant.variant === 'B' ? experiment.promoCode : 'Ввод кода разрешён'));
    const matured = node('td', '', percent(variant.maturedPaidFromTrial));
    matured.append(node('small', '', `${number(variant.maturedPaid)} из ${number(variant.maturedTrials)}`));
    row.append(title, ...['starts', 'firstRecipe', 'trial', 'exposed', 'paid', 'monthlyPaid', 'threeMonthsPaid', 'promoPaid'].map(key => node('td', '', number(variant[key]))), node('td', '', money(variant.revenueRub)), node('td', '', money(variant.revenuePerUserRub)), matured);
    return row;
  }));
}
function renderAttribution(groups) {
  $('#empty-attribution').hidden = Boolean(groups.length);
  $('#attribution').closest('.table-scroll').hidden = !groups.length;
  $('#attribution').replaceChildren(...groups.map(group => {
    const row = node('tr'), campaign = node('td', '', group.campaign || 'Без UTM-кампании');
    campaign.append(node('small', '', [group.placement, group.source, group.medium].filter(Boolean).join(' / ')));
    row.append(campaign, node('td', '', group.ad || 'Без метки'), node('td', '', group.keyword || 'Без метки'), ...['clicks', 'starts', 'firstRecipe', 'selectedRecipe', 'trial', 'paid'].map(key => node('td', '', number(group[key]))));
    return row;
  }));
}
async function load(slug, { sync = false } = {}) {
  // The protected map endpoint checks the session itself. Never wait for the
  // full cross-platform funnel or the default advertising placement on this link.
  if (mapOnly) {
    if (!window.LandingHeatmapDashboard) {
      $('#dashboard-loading h1').textContent = 'Не удалось загрузить карту';
      return;
    }
    $('#login').hidden = true;
    $('#dashboard-loading').hidden = true;
    $('#dashboard').hidden = false;
    return window.LandingHeatmapDashboard.refresh({}, showLogin);
  }
  if (busy) return;
  const requested = new URL(location.href).searchParams.get('campaign');
  const initial = !report && slug === undefined && !requested;
  slug ??= (report ? $('#campaign').value : requested) || 'all';
  const familyRequest=slug==='ya-family-menu-202612';
  if(familyRequest && familyPeriod.value==='custom' && !familyDates.reportValidity())return;
  busy = true; $('#campaign').disabled=true; familyPeriod.disabled=true; $('#refresh').disabled = true; $('#page-error').hidden = true;
  if(familyRequest)for(const field of familyDates.elements)field.disabled=true;
  $('#direct-sync').disabled = true;
  try {
    if (sync && report?.directStats && !report.preview && report.contour === 'main') {
      try { await api('direct-sync', 'POST', { campaign: slug }); } catch (error) { if (error.status === 401) throw error; toast(error.message); }
    }
    const query=new URLSearchParams(initial?{initial:1}:{campaign:slug});
    if(familyRequest){
      query.set('period',familyPeriod.value);
      if(familyPeriod.value==='custom'){
        query.set('from',familyFrom.value);
        query.set('to',familyTo.value);
      }
    }
    const data = await api('funnel?'+query);
    if(data.familyOnly)data.period=familyPeriod.value;
    else if(report?.familyOnly)syncFamilyDates(report);
    render(data);
    if(data.journeyOnly||data.familyOnly)return;
    void loadWebLoginDiagnostics();
    void loadGeneratedCatalog();
  }
  catch (error) {
    if (error.status === 401) showLogin();
    else if ($('#dashboard').hidden && $('#login').hidden) {
      report = null;
      $('#dashboard-loading h1').textContent = 'Не удалось загрузить отчёт';
    } else if (!$('#login').hidden) {
      $('#login-error').textContent = 'Не удалось загрузить отчёт. Обновите страницу.';
    } else { if(report)$('#campaign').value=report.campaign?.slug||'all'; $('#page-error').textContent = error.message; $('#page-error').hidden = false; }
  }
  finally {
    if(report?.familyOnly)syncFamilyDates(report);
    busy=false; $('#campaign').disabled=false; familyPeriod.disabled=false; $('#refresh').disabled=false;
    if(familyRequest)for(const field of familyDates.elements)field.disabled=false;
    $('#direct-sync').disabled=!report || report.preview || report.contour!=='main';
  }
}
async function loadWebLoginDiagnostics() {
  const revision=++webLoginDiagnosticsRevision,panel=$('#web-login-diagnostics'),content=$('#web-login-diagnostics-content'),status=$('#web-login-diagnostics-status');
  try {
    const data=await api('web-login-prototype');
    if(revision!==webLoginDiagnosticsRevision)return;
    if(data===null){panel.hidden=true;content.replaceChildren();status.textContent='';return;}
    if(!data||data.internalOnly!==true||data.platform!=='max'||!data.counts||!Array.isArray(data.client)||!data.timing||!Number.isFinite(Date.parse(data.trackingSince)))throw Error('Invalid prototype report');
    panel.hidden=false;content.replaceChildren();
    status.textContent='Отдельная диагностика технического стенда за последние '+number(data.windowDays)+' дней. Сбор с '+new Date(data.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. В основную воронку не входит; фильтр рекламного размещения не применяется.';
    const known=value=>Number.isSafeInteger(value)&&value>=0?value:null;
    const events=event=>data.client.filter(row=>row.event===event).reduce((total,row)=>total+row.count,0);
    const seconds=value=>value===null||!Number.isFinite(value)?'Нет данных':(value/1000).toLocaleString('ru-RU',{maximumFractionDigits:1})+' с';
    function table(headers,rows){const wrap=node('div','table-scroll'),table=node('table'),head=node('thead'),headRow=node('tr'),body=node('tbody');headers.forEach(label=>headRow.append(node('th','',label)));head.append(headRow);table.append(head);for(const values of rows){const row=node('tr');values.forEach(value=>row.append(node('td','',value)));body.append(row);}table.append(body);wrap.append(table);content.append(wrap);}
    table(['Наблюдение','Количество'],[
      ['Видимые экраны',events('screen_view')],['Нажатия «Войти»',events('login_clicked')],['Созданные запросы',known(data.created)],['Приглашения отправлены в MAX',known(data.delivered)],['Подтверждения владельца',known(data.approvedTotal)],['Входы завершены браузером',known(data.counts.consumed)],['Явные отказы',known(data.counts.denied)],['Истёкшие запросы',known(data.counts.expired)],['Отменённые запросы',known(data.counts.cancelled)],['Ошибки клиента',events('client_error')],['Сообщения о потерях очереди',events('queue_loss')]
    ].map(([label,value])=>[label,number(value)]));
    const mature=known(data.mature),completed=known(data.completedMature),rate=mature&&completed!==null?Math.round(completed/mature*1000)/10:null;
    content.append(node('p','panel-note','Завершено среди запросов с полностью закончившимся сроком наблюдения: '+number(completed)+' из '+number(mature)+' ('+percent(rate)+'). Знаменатель — запросы, у которых уже наступил исходный срок истечения, независимо от раннего успеха или отказа. Незавершённые запросы с действующим сроком сюда не входят.'));
    table(['Время между этапами','Замеры','Медиана','p95'],[['Создание → отправка','delivery'],['Отправка → решение','decision'],['Решение → завершение','completion']].map(([label,key])=>[label,number(known(data.timing[key]?.samples)),seconds(data.timing[key]?.p50),seconds(data.timing[key]?.p95)]));
    content.append(node('p','panel-note','Один запрос — одна попытка входа, не отдельный человек. Отправка в MAX не подтверждает прочтение. Подтверждения учитываются и после истечения либо отмены запроса. Время измеряется только для завершённых переходов. Ошибки клиента и сообщения о потерях — нижняя оценка; отказавший клиент может не прислать диагностику. Прототип не выдаёт доступ к рецептам, триалу или платежам.'));
  } catch(error) {
    if(revision!==webLoginDiagnosticsRevision)return;
    if(error.status===401){showLogin();return;}
    if(error.status===404){panel.hidden=true;content.replaceChildren();return;}
    panel.hidden=false;content.replaceChildren();status.textContent='Диагностика входа сейчас недоступна. Отсутствующие данные не заменены нулями.';
  }
}
async function copyLink(slug) {
  const link = report.campaigns.find(c => c.slug === slug)?.link || new URL(`/go/${slug}`, location.origin).href;
  try { await navigator.clipboard.writeText(link); toast('Рекламная ссылка скопирована'); }
  catch { toast(link); }
}
function addCampaign() { $('#campaign-form').reset(); $('#campaign-form .error').textContent = ''; $('#campaign-dialog').showModal(); }
function editStats(campaign) { const form = $('#stats-form'); form.elements.slug.value = campaign.slug; form.elements.impressions.value = campaign.impressions ?? ''; form.elements.reach.value = campaign.reach ?? ''; $('#stats-name').textContent = campaign.name; form.querySelector('.error').textContent = ''; $('#stats-dialog').showModal(); }
$('#login-form').addEventListener('submit', async event => { event.preventDefault(); const button = event.currentTarget.querySelector('button'); button.disabled = true; $('#login-error').textContent = ''; try { await api('login', 'POST', { password: $('#password').value }); $('#password').value = ''; await load(new URL(location.href).searchParams.get('campaign') || undefined); } catch (error) { $('#login-error').textContent = error.message; } finally { button.disabled = false; } });
$('#logout').addEventListener('click', async () => { try { await api('logout', 'POST', {}); showLogin(); } catch (error) { toast(error.message); } });
$('#campaign').addEventListener('change', () => load()); $('#refresh').addEventListener('click', () => load(undefined, { sync: true }));
familyPeriod.addEventListener('change',()=>{
  familyDates.hidden=familyPeriod.value!=='custom';
  if(familyDates.hidden)void load();
});
familyDates.addEventListener('input',event=>{
  if(event.target.validity.valid && familyFrom.value && familyTo.value && familyFrom.value>familyTo.value){
    if(event.target===familyFrom)familyTo.value=familyFrom.value;
    else familyFrom.value=familyTo.value;
  }
});
familyDates.addEventListener('submit',event=>{event.preventDefault();void load();});
$('#family-edition').addEventListener('change',()=>{if(report?.familyOnly){drawFamilyReport(report);void insights.refresh();}});
$('#add-campaign').addEventListener('click', addCampaign); $('#empty-add').addEventListener('click', addCampaign);
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
for (const [selector, endpoint, method, body] of [ ['#campaign-form', 'campaigns', 'POST', form => ({ slug: form.elements.slug.value.trim(), name: form.elements.name.value.trim() })], ['#stats-form', 'stats', 'PUT', form => ({ slug: form.elements.slug.value, impressions: Number(form.elements.impressions.value), reach: form.elements.reach.value === '' ? null : Number(form.elements.reach.value) })] ]) {
  $(selector).addEventListener('submit', async event => { event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button[type="submit"]'); button.disabled = true; form.querySelector('.error').textContent = ''; try { const input = body(form), result = await api(endpoint, method, input); form.closest('dialog').close(); await load(input.slug); toast(endpoint === 'campaigns' ? 'Ссылка создана — скопируйте её в таблице размещений' : 'Статистика сохранена'); } catch (error) { if (error.status === 401) { form.closest('dialog').close(); showLogin(); } else form.querySelector('.error').textContent = error.message; } finally { button.disabled = false; } });
}
load(new URL(location.href).searchParams.get('campaign') || undefined);
setInterval(() => {
  if(report?.familyOnly && ($('#usage-orders details[open]') || $('#fi-list details[open]') || familyDates.contains(document.activeElement) ||
    (!familyDates.hidden && (report.period!=='custom'||familyFrom.value!==report.family?.from||familyTo.value!==report.family?.to))))return;
  if ((report || mapOnly) && !document.hidden && !$('#dashboard').hidden) void load();
}, 60000);

function renderProductAnalytics(data) {
  const select = $('#product-platform'), container = $('#product-metrics');
  const platforms = data.productAnalytics?.platforms || [];
  const previous = select.value;
  select.replaceChildren(...platforms.map(p => { const option=node('option','',p.platform==='max'?'MAX':'Telegram');option.value=p.platform;return option; }));
  if(platforms.some(p=>p.platform===previous))select.value=previous;
  const draw=()=>{
    container.replaceChildren();const a=platforms.find(p=>p.platform===select.value);
    if(!a){$('#product-status').textContent='Данные этой платформы недоступны.';return;}
    $('#product-status').textContent='Новый сбор с '+new Date(a.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Аккаунты — по выбранному размещению. Исторические данные отмечены отдельно. '+(data.remoteFunnel?.error||'');
    const labels={welcome_collection:'Из приветствия в коллекцию',welcome_discover:'Из приветствия в подбор',import_sources:'Выбор источника рецепта',boot:'Вход в приложение',home:'Главная',request:'Запрос / подбор',onboarding:'Сохранение анкеты',household:'Для кого готовим',time:'Время приготовления',exclusions:'Исключения продуктов',taste:'Вкусы: выбор и сохранение блюд',intake:'Пожелания в чате',confirmation:'Подтверждение в чате',notifications:'Напоминания',collection:'Коллекция',benefits:'Возможности',trial:'Пробный доступ',offer:'Тарифы',checkout:'Оформление оплаты',payment_result:'Возврат с оплаты',recipe:'Рецепт',import:'Импорт',other:'Прочее'};
    const seconds=n=>n===null?'Нет данных':(n/1000).toLocaleString('ru-RU',{maximumFractionDigits:1})+' с';
    function table(title, headers, rows, note, open=false, className='') {
      const box=node('details',('methodology '+className).trim());box.open=open;box.append(node('summary','',title));
      const scroll=node('div','table-scroll'),t=node('table'),head=node('thead'),tr=node('tr');headers.forEach(h=>tr.append(node('th','',h)));head.append(tr);t.append(head);
      const body=node('tbody');for(const row of rows){const tr=node('tr');row.forEach(v=>tr.append(node('td','',v)));body.append(tr);}t.append(body);scroll.append(t);box.append(scroll,node('p','panel-note',note));container.append(box);
    }
    if(data.campaignPlatformOutcomes) {
      const quality=data.campaignPlatformOutcomes.platforms;
      table('Результаты размещения по платформам',['Показатель','Telegram','MAX'],[
        ['Состояние',...quality.map(p=>p.status==='ready'?'Данные получены':'Недоступно')],
        ['Новые запуски',...quality.map(p=>number(p.starts))],
        ['Начали trial',...quality.map(p=>number(p.trial))],
        ['Подтверждённая оплата',...quality.map(p=>number(p.paid))],
        ['Запуск → trial',...quality.map(p=>percent(p.trialFromStart))],
        ['Запуск → оплата',...quality.map(p=>percent(p.paidFromStart))],
        ['Возвращающиеся аккаунты, отдельно',...quality.map(p=>number(p.returningStarts))]
      ],'Новые аккаунты выбранного размещения за всю доступную историю; первое размещение аккаунта не меняется. Trial и настоящая оплата подтверждены сервером после первого запуска, внутренние аккаунты и тестовые оплаты исключены. Это вся когорта источника, а не только пользователи, сохранившие рецепт с нового сайта. Одинаковый человек в Telegram и MAX считается двумя аккаунтами; строки платформ и конверсии из клика не складываются. Для сравнения качества нужны одинаковые завершённые сроки наблюдения. Ноль означает проверенное отсутствие результата; «Недоступно» — отсутствие проверенных данных MAX. Основные карточки и воронка выше показывают Telegram; селектор платформы меняет подробные продуктовые показатели ниже.',true);
      container.lastElementChild.classList.add('campaign-quality-report');
    }
    const entry=a.appEntry;
    table('Вход в приложение',['Показатель','Значение'],entry?[
      ['Попытки входа, запросов',entry.attempts],['Успешные ответы входа',entry.successes],['Успешно вошли, аккаунтов',entry.users],
      ['После входа увидели экран, аккаунтов',entry.visibleUsers],['Ошибки входа, запросов',entry.errors],['Из них до определения аккаунта',entry.unidentifiedErrors],
      ['Время ответа входа: медиана / 95% быстрее',seconds(entry.timing.p50)+' / '+seconds(entry.timing.p95)]
    ]:[],entry?'Сбор с '+new Date(entry.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Вход в приложение не означает запуск чата бота. Повторное открытие увеличивает запросы, но не число аккаунтов. Показ раздела учитывается отдельно. С версии от 8 декабря 2026 года экран загрузки и сообщение об ошибке входа исключены из показов. Время измеряется до ответа сервера. При фильтре размещения показаны только подтверждённые аккаунты этого размещения; ошибки неизвестных аккаунтов доступны только без фильтра. Внутренние определённые аккаунты исключены; до определения аккаунта отделить внутреннюю попытку невозможно.':'Данные входа этой версии недоступны.',true);
    const paths=a.welcomePaths;
    const destinations=[['Конкретный рецепт','find'],['Из продуктов дома','products'],['Сохранение из соцсетей','social'],['Меню на неделю','draft']];
    table('Цели при запуске бота',['Цель','Вошли из чата','Сменили цель в приложении','Увидели экран','Получили результат','Ошибка','Закрыли при загрузке','95% показов быстрее'],paths?destinations.map(([label,key])=>{
      const r=paths[key];return [label,r.chat,r.switch,r.shown,r.result,r.error,r.cancelled,seconds(r.p95)];
    }):[],paths?'Уникальные аккаунты по цели с '+new Date(paths.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Вход фиксируется после авторизации. Результат поиска и подбора — видимая карточка, меню — подтверждение сохранения. Для соцсетей учитывается новый импорт после показа инструкции в течение суток до следующего выбора цели. Закрытие при загрузке отслеживается для черновика меню.':'Данные о новых маршрутах пока недоступны.');
    table('Новые аккаунты по целям',['Цель','Вошли из чата','Увидели экран','Получили результат'],paths?destinations.map(([label,key])=>{
      const r=paths[key];return [label,r.new_chat,r.new_shown,r.new_result];
    }):[],paths?'Аккаунты, созданные после начала сбора. Один человек может выбрать несколько целей.':'Данные пока недоступны.',true);
    const goals=a.welcomeGoals;
    table('Каталог с лендинга «Твои рецепты»',['Действие','Аккаунтов'],
      goals?.catalogSince ? [['Увидели рецепты из полного каталога',number(goals.goal_catalog)]] : [],
      goals?.catalogSince ? 'С '+new Date(goals.catalogSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Каждый аккаунт учитывается один раз, когда первая карточка появилась на экране. В MAX каталог открывается без запуска чата.' : 'Данные об открытии каталога пока недоступны.');
    const goalRows=[['Рецепт на сегодня','goal_today'],['Конкретное блюдо','goal_dish'],['Рацион на неделю','goal_week']];
    table('Прежние кнопки приветствия',['Цель','Открыли, аккаунтов'],goalRows.map(([label,step])=>[label,goals?number(goals[step]):'Нет данных']),
      goals?'С '+new Date(goals.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Каждый аккаунт учитывается один раз по каждой цели после появления рецепта дня, поля поиска или недельного меню на экране.':'Данные о выборе цели пока недоступны.');
    table('Шаги и ошибки',['Шаг','Видели, аккаунтов','Отправлено в чат, аккаунтов','Действовали, аккаунтов','Без действия 24 ч','Операции','Ошибки','Медиана','95% быстрее'],[...a.steps,...(a.welcomeSteps||[])].map(r=>[labels[r.step],r.viewed,r.prompts,r.submitted,r.inactive,r.operations,r.errors,seconds(r.p50),seconds(r.p95)]),
      'Единый вход с сайта: приглашение — шаг «Главная», переходы по четырём кнопкам показаны в таблице «Цели при запуске бота». Выбор источника и форма импорта учитываются отдельно. Переход в чат не подтверждает отправку рецепта. Показ — видимый экран Mini App; отправка в чат не означает прочтение. Действие — отправка формы, переход шага или запрос. Строки отражают разные маршруты, не одну линейную воронку. «Без действия 24 ч» — после последнего показа минимум сутки не зарегистрировано действие или переход на другой экран; это сигнал для разбора, а не доказанный уход. Ошибки включают отказы доступа. Время импорта включает раскрытие коротких ссылок Instagram. Если получить адрес публикации не удалось, попытка учитывается как ошибка. Если рецепт сохранён, обрыв связи при отправке подтверждения в чат не считается ошибкой импорта. Время операций измеряется на сервере.',true);
    const ai=a.catalogGeneration;
    table('Создание с ИИ после пустого поиска',['Показатель','Значение'],ai?[
      ['Предложения в чате или на видимом экране',ai.offered],['Доставлены в чат',ai.offeredChat],['Видели в приложении',ai.emptyVisible],
      ['Нажали создать',ai.clicked],['Началась генерация',ai.started],['Рецепт готов',ai.ready],
      ['Кнопка готовой карточки доставлена в чат',ai.delivered],['Открыта полная карточка',ai.visible],['Сохранено в коллекцию',ai.saved],
      ['Отказ доступа / лимит',ai.denied+' / '+ai.limited],['Отказ модели / ошибки',ai.refused+' / '+ai.failed],
      ['Время до готовности текста, 95-й процентиль',ai.p95===null?'Нет данных':seconds(ai.p95)],
      ['Текстовые запросы / без сведений о расходе',ai.calls+' / '+ai.unmetered],['Входные / выходные токены с известным расходом',ai.input+' / '+ai.output],
      ['Токены текста на одно сохранение',ai.saved && !ai.unmetered?Math.round((ai.input+ai.output)/ai.saved):'Нет данных'],
      ['Запросы обложек / ошибки',ai.covers?ai.covers.calls+' / '+ai.covers.failed:'Нет данных'],
      ['Обложки без сведений о расходе',ai.covers?ai.covers.unmetered:'Нет данных']
    ]:[],ai?'Сбор с '+new Date(ai.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Каждый этап учитывается один раз на предложение. Расход включает несохранённые рецепты и неудачные попытки.'+(ai.covers?' Запросы обложек учитываются отдельно с '+new Date(ai.covers.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК.':'')+' Сумма в рублях зависит от модели и тарифа провайдера.':'Сбор для этой версии недоступен.',true);
    const search=a.catalogSearch;
    const searchRows=s=>[
      s.started,s.answered,s.empty,s.answered?(100*s.empty/s.answered).toFixed(1)+'%':'Нет данных',
      s.offered,s.followups,s.opened,s.alternativeOpened,s.errors,s.p95==null?'Нет данных':s.p95<1000?s.p95+' мс':seconds(s.p95)
    ];
    const searchLabels=['Запросы','Ответы','Без точного совпадения','Доля пустых ответов',
      'Предложены другие варианты','Уточнения / переходы к другим вариантам','Открыли карточку',
      'Открыли другой вариант','Ошибки','95% ответов за'];
    const chatValues=search&&searchRows(search.chat),appValues=search&&searchRows(search.app);
    table('Результаты поиска блюд',['Показатель','Чат','Приложение'],
      search?searchLabels.map((s,i)=>[s,chatValues[i],appValues[i]]):[],
      search?'Сбор с '+new Date(search.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+
        ' МСК. В чате считаем доставленные ответы, в приложении — видимую выдачу. Каждый поиск считаем один раз. В чате учитываем короткие уточнения, в приложении — выбор других вариантов. За полные сутки после первого поиска '+
        (search.mature?'из '+search.mature+' пользователей впервые сохранили рецепт '+search.firstSaved+', начали пробный период '+search.trial+'.':'данных пока нет.'):
        'Сбор для этой версии недоступен.',true,'catalog-search-report');
    const chat=a.chatCatalog;
    table('Поиск блюда в чате',['Показатель','Количество'],chat?[
      ['Поиски по названию',chat.search],['Доставлены кнопки с блюдами',chat.matched],['Доставлена кнопка уточнения',chat.missing],
      ['Увидели пустую выдачу',chat.emptyVisible],['Открыли карточку',chat.opened],['Сохранили рецепт',chat.saved],
      ['После пустой выдачи открыли карточку за 10 минут, аккаунтов',chat.eligible?chat.recovered+' из '+chat.eligible:'Нет данных'],
      ['Предложен выбор при сохранении',chat.choice],['Выбрали «Найти рецепт»',chat.find],['Выбрали «Добавить свой»',chat.add],
      ['Закрыли выбор без ответа',chat.cancel],['Получили пояснение',chat.help],['Ошибки доставки',chat.error],
      ['Ошибки открытия',chat.launchErrors],['95% ответов доставлены за',chat.p95==null?'Нет данных':seconds(chat.p95)]
    ]:[],chat?'Сбор с '+new Date(chat.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Открытие и сохранение считаем один раз на поиск после показа карточки или записи в коллекцию. Для доли за 10 минут берём первую видимую пустую выдачу из чата каждого аккаунта и только завершённые интервалы.':'Данные о поиске в чате для этой версии недоступны.',true);
    container.lastElementChild.classList.add('filter-counts-report');
    const picks=a.recipePicks;
    if(picks){
      const responses=picks.prepared+picks.catalog+picks.empty;
      table('Сравнение рецептов в Mini App',['Показатель','Поиски'],[
        ['Запустили поиск по названию',picks.start],['Сервер подготовил тройку',picks.prepared],
        ['Доля троек среди ответов',responses?(100*picks.prepared/responses).toFixed(1)+'%':'Нет данных'],
        ['Обычная выдача',picks.catalog],['Пустая выдача',picks.empty],['Увидели подборку',picks.visible],
        ['95% подборок показаны за',picks.p95==null?'Нет данных':seconds(picks.p95)],['Раскрыли остальные варианты',picks.more],
        ...['1','2','3','Other'].flatMap((key,i)=>[['Открыли · '+(['лидер','2 место','3 место','остальные'][i]),picks['open'+key]],['Сохранили · '+(['лидер','2 место','3 место','остальные'][i]),picks['save'+key]]]),
        ['Ошибки поиска',picks.error]
      ],'Сбор с '+new Date(picks.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Каждый тип действия учитывается один раз на поиск. Показы Директа считаются отдельно.',true);
    }
    const filters=a.catalogFilters;
    table('Подбор по условиям в Mini App',['Показатель','Количество'],filters?[
      ['Открыли фильтр',filters.open],['Увидели ненулевой прогноз',filters.count],['Увидели нулевой прогноз',filters.zero],
      ['95% прогнозов показаны за',seconds(filters.p95)],['Ошибки подсчёта',filters.error],
      ['Закрыли без применения',filters.cancel],['Применили без подсказки',filters.apply],
      ['Показы подсказки',filters.hint],['Воспользовались подсказкой',filters.accept],['Увидели рецепты после неё',filters.recovered]
    ]:[],filters?'Сбор с '+new Date(filters.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Считаем действия, а не аккаунты. Прогноз появляется до применения условий. Подсказка может появиться в фильтре и в пустой выдаче. Успех означает показ непустого списка по запросу после нажатия. Открытие и сохранение блюда считаются отдельно.':'Данные о фильтрах этой версии недоступны.',true);
    container.lastElementChild.classList.add('filter-counts-report');
    const guide=a.forwardGuide;
    table('Как переслать рецепт боту',['Открыли, аккаунтов','Увидели инструкцию','Ошибка загрузки','95% показов быстрее'],guide?[[guide.opened,guide.visible,guide.errors,seconds(guide.p95)]]:[],guide?'Сбор с '+new Date(guide.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Показ подтверждается после загрузки кадров.':'Данные этой версии недоступны.',true);
    if(a.platform==='telegram' && a.familyWeb){
      const f=a.familyWeb,v=f.visits;
      table('Семейное меню на сайте · '+(f.live?'рабочая касса':f.preview?'локальная проверка':'тестовая касса'),['Этап','Количество'],[
        ['Визиты с видимой страницей',v.view],['Открыли анкету',v.quiz],['Увидели расчёт',v.calculated],
        ['Нажали кнопку оплаты',v.checkout],['Увидели ожидание подтверждения',v.waiting],['Начали переход в бот',v.redirect],
        ['Закрыли анкету или отказались от оплаты',v.cancel],['Столкнулись с ошибкой',v.error],
        ['Создано заказов',f.created],[f.live?'Подтверждено оплат':'Подтверждено тестовых оплат',f.paid],['Заказов привязано к боту',f.claimed],
        ...['telegram','max'].filter(k=>f[k]).map(k=>[(k==='max'?'MAX':'Telegram')+' · заказы / оплаты / привязки',
          [f[k].created,f[k].paid,f[k].claimed].join(' / ')]),
        ['От анкеты до расчёта, медиана / 95%',seconds(f.calculation.p50)+' / '+seconds(f.calculation.p95)],
        ['От заказа до подтверждения, медиана / 95%',seconds(f.confirmation.p50)+' / '+seconds(f.confirmation.p95)],
        ['Повторно доставлено событий',f.retries],['Известные потери событий',f.dropped],['Ошибки записи с запуска сервера',f.writeFailures]
      ],'Сбор с '+new Date(f.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+
        ' МСК. Каждый шаг браузера учитывается один раз за анонимный визит. Заказы считаются отдельно по данным сервера. После привязки исключаем внутренние аккаунты. Тестовые платежи не входят в выручку.',true);
      if(f.botOrders){
        const b=f.botOrders;
        table('Семейное меню в ботах'+(f.live?'':' · тест'),['Бот','Заказы','Оплаты','Доступ выдан'],
          ['telegram','max'].filter(k=>b[k]).map(k=>[k==='max'?'MAX':'Telegram',b[k].created,b[k].paid,b[k].claimed]),
          'С '+new Date(b.since).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Только заказы из мини-приложений, без заказов сайта и внутренних аккаунтов. Оплата по подтверждению кассы.',true);
      }
      if(f.widget){
        const w=f.widget;
        const date=t=>new Date(t).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'});
        table(f.live?'Встроенная касса · рабочий сайт':'Встроенная касса · только тест',['Этап','Результат'],[
          ['Попытки / показаны окна',w.total+' / '+w.windows],['Закрыли / из них с отметкой начала платежа',w.closed+' / '+w.started],
          ['Ошибки открытия / переходы на сайт кассы',w.errors+' / '+w.fallback],['Ответы кассы об успехе / неудаче',w.success+' / '+w.failed],
          ['Время в видимом окне, медиана',seconds(w.median)],['Показали вопрос / получили ответ',w.surveys+' / '+w.answers],
          ['Повторно доставлено / известные потери',w.retries+' / '+w.dropped]
        ],'С '+date(w.from)+' МСК, до 30 дней. Показ окна не подтверждает загрузку формы. Каждое открытие учитывается отдельно. Статус заказа определяет сервер.',true);
        const anchor=f.live?'family-cashbox':'test-cashbox';
        container.lastElementChild.id=anchor;
        if(location.hash==='#'+anchor&&!window.testCashboxFocused){
          window.testCashboxFocused=true;
          $('.dashboard-details').open=true;
          requestAnimationFrame(()=>document.getElementById(anchor)?.scrollIntoView({block:'start'}));
        }
        table('Последние попытки оплаты',['Заказ, МСК','Попытка, МСК','Выдача','Что произошло','Видимое время','Ответ','Оплата заказа'],
          w.rows.map(r=>[date(r.placed),date(r.at),r.platform,cashboxOutcome(r.events),seconds(r.ms),cashboxReason[r.events.answer]||(r.events.survey?'Нет ответа':'—'),r.paid?'Подтверждена':'Нет подтверждения']),
          'До 40 попыток. Для повторов одного заказа указано одно время создания. Закрытие вкладки может остаться незамеченным. Ответ на вопрос добровольный.',true);
      }
      if(f.diagnosticsSince)table('Семейное меню · диагностика',['Что произошло','Визиты'],[
        ...(f.live?[
          ['Увидели настройки Метрики',v.notice_shown],['Отказались',v.notice_declined],
          ['Согласие сохранено',v.notice_saved],['Не удалось подтвердить сохранение',v.notice_failed]
        ]:[]),
        ['Не загрузились цены',v.prices_error],['Не нашлось блюд под выбранные условия',v.menu_conflict],
        ['Ошибка подбора',v.menu_error],['Не хватает цен для покупки',v.unpriced],['Ошибка пересчёта магазина',v.store_error],
        ['Не открылась оплата',v.checkout_error],['Не удалось проверить оплату',v.status_error]
      ],'С '+new Date(f.diagnosticsSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+
        ' МСК. Каждый случай учитываем один раз за визит. Один визит может попасть в несколько строк. Отсутствие ответа не считается отказом. Показ и выбор не подтверждают загрузку счётчика.',true);
    }
    if(a.platform==='telegram' && a.familyWeb?.live) {
      const ads=a.familyAds;
      const adRows=(ads?.rows||[]).map(r=>[r.campaign,r.ad||'Без номера',r.visits,r.quiz,r.calculated,
        r.checkout,r.orders,r.paid,r.claimed,number(r.kopeks/100),r.errors]);
      table('Семейное меню из Директа · с согласием на Метрику',['Кампания','Объявление','Визиты','Анкеты','Расчёты','К оплате',
        'Заказы','Оплаты','Получили меню','Оплачено, ₽','Ошибки'],adRows,
        ads ? 'С '+new Date(ads.since).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+
          ' МСК, до 30 дней. Только визиты с рекламной меткой и согласием. Шаги считаются по визитам. Здесь видны заказы только с прежней версии страницы. Новые связи с кликом смотрите в отчёте семейного меню. Внутренние заказы исключаем после привязки. Суммы до возвратов и комиссий.'+
          (ads.truncated?' Показаны первые 100 строк.':adRows.length?'':' Подходящих визитов пока нет.') :
          'Связь с рекламными переходами пока недоступна.',true);
    }
    const workspace=a.workspace;
    const workspaceLabels={collections:'Подборки',meal_plan:'Меню питания',groceries:'Покупки'};
    const workspaceActionLabels={
      'collections.saveCatalog':'Сохранить из каталога','collections.create':'Создать подборку','collections.rename':'Переименовать подборку','collections.delete':'Удалить подборку','collections.setRecipes':'Изменить состав подборки',
      'collections.updateCard':'Изменить личную карточку','collections.setPhoto':'Добавить личное фото','collections.removePhoto':'Убрать личное фото','collections.askRecipe':'Получить ответ о рецепте','collections.archiveRecipe':'Удалить рецепт из коллекции',
      'plan.add':'Добавить запись в меню','plan.update':'Изменить запись в меню','plan.delete':'Удалить запись из меню','plan.apply':'Применить план',
      'groceries.addManual':'Добавить свой продукт','groceries.updateManual':'Изменить свой продукт','groceries.fromRecipe':'Добавить покупки из рецепта','groceries.fromPlan':'Добавить покупки из меню',
      'groceries.setChecked':'Изменить отметку покупки','groceries.removeItem':'Удалить позицию','groceries.removeSource':'Убрать источник покупок','groceries.clearChecked':'Убрать отмеченное'
    };
    table('Подборки, меню и покупки',
      ['Раздел','Показы / аккаунты','Начато / аккаунты','Сохранено сервером','Видимый успех','Отмены / ошибки','Без видимого подтверждения','Медиана / p95'],
      workspace?Object.entries(workspace.features).map(([feature,r])=>[workspaceLabels[feature],r.views+' / '+r.viewers,r.started+' / '+r.actors,r.serverConfirmed,r.visibleConfirmed,r.cancelled+' / '+r.errors,r.unobserved,seconds(r.visibleTiming.p50)+' / '+seconds(r.visibleTiming.p95)]):[],
      workspace?'Сбор с '+new Date(workspace.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Один показ — одна видимая навигация, повторный рендер не добавляет показ. Сохранение — подтверждённая сервером команда, включая успешную команду без изменения данных; повтор того же ID не добавляет результат. Видимый успех требует начала действия, ответа сервера и фактически видимого подтверждения с одним ID. Время — от действия до такого показа; скрытые вкладки его не создают. Чтение, созданный план и отметка позиции не означают приготовление или фактическую покупку. Фильтры источника и внутренних аккаунтов сохранены; аккаунты разных платформ не складываются.':'Данные подборок, меню и покупок недоступны для этой версии платформы; это не нулевое использование.');
    container.lastElementChild.classList.add('workspace-report');
    if(workspace){
      table('Действия с подборками, меню и покупками',['Действие','Начали','Сохранено','Увидели успех','Отменили','Ошибки'],
        Object.values(workspace.features).flatMap(r=>Object.entries(r.actions).map(([action,c])=>[workspaceActionLabels[action],c.started,c.serverConfirmed,c.visibleConfirmed,c.cancelled,c.errors])),
        'Одна команда учитывается один раз для каждого исхода. После ошибки повтор может завершиться успешно, поэтому исходы не являются взаимоисключающими и не складываются в число действий. Отмена формы может произойти до отправки запроса. Тексты подборок, блюд и продуктов, даты меню и количества в отчёт не передаются.');
      table('Полнота наблюдений рабочего пространства',['Раздел','Сообщённый видимый успех','Исходы без начала / подтверждения'],
        Object.entries(workspace.features).map(([feature,r])=>[workspaceLabels[feature],r.clientSucceeded,r.unmatchedOutcomes]),
        'Сообщение клиента об успехе отдельно не подтверждает запись. Во второй колонке исходов — отмена или ошибка без наблюдаемого начала, либо успех без начала или серверной записи. Потеря телеметрии и отмена до отправки могут давать такие наблюдения; они не объявляются ошибками сохранения. Очередь не блокирует действия.');
    }
    const interactions=workspace?.interactions,preview=interactions?.kinds.groceries_preview,share=interactions?.kinds.groceries_share;
    const plannerLabels={smart_plan_preview:'Открыть черновик',smart_plan_redo:'Подобрать заново',smart_plan_replace:'Заменить ужин',smart_plan_add:'Заполнить день',smart_plan_remove:'Освободить день'};
    const plannerRows=interactions?.smartPlanSince ? Object.entries(plannerLabels).map(([kind,label])=>{
      const r=interactions.kinds[kind];
      return [label,r.started,r.matchedVisible,r.cancelled,r.errors,seconds(r.visibleTiming.p50),seconds(r.visibleTiming.p95)];
    }) : [];
    table('Умный план на неделю',['Действие','Начали','Увидели результат','Отменили','Ошибки','Медиана','95% быстрее'],plannerRows,
      interactions?.smartPlanSince?'Сбор с '+new Date(interactions.smartPlanSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Каждый показ связан с началом того же действия. Подтверждение недели учитывается в строке «Применить план», перенос продуктов — в строке «Добавить покупки из меню».':'Данные планировщика для этой версии платформы недоступны.');
    const familyLabels={family_prices:'Загрузить цены магазинов',family_setup:'Открыть настройки семьи',family_plan:'От настроек до готовой недели',family_generate:'Рассчитать меню',family_swap:'Заменить блюдо',family_recipe:'Открыть рецепт',family_budget:'Разобрать бюджет недели',family_instructions:'Открыть шаги приготовления',family_groceries:'Показать покупки',family_check:'Изменить отметку покупки',family_offer:'Посмотреть семейный тариф'};
    if(interactions?.recipesSince)Object.assign(familyLabels,{family_source_mine:'Только мои рецепты',family_source_mix:'Мои и новые блюда',family_source_new:'Только новые блюда',family_lookup:'Открыть цены ингредиента',family_market:'Поиск во ВкусВилле',family_market_empty:'Поиск без результатов'});
    if(interactions?.unifiedSince)Object.assign(familyLabels,{family_profile:'Открыть профиль',family_save:'Сохранить изменения недели и отметки покупок',family_offer:'Посмотреть условия семейного доступа'});
    if(interactions?.estimateSince)Object.assign(familyLabels,{family_estimate:'Бесплатный расчёт в боте за 4 недели',family_checkout:'Открыть кассу в боте'});
    const familyRows=interactions?.familyMenuSince ? Object.entries(familyLabels).map(([kind,label])=>{
      const r=interactions.kinds[kind];
      return [label,r.started,r.matchedVisible,r.cancelled,r.errors,seconds(r.visibleTiming.p50),seconds(r.visibleTiming.p95)];
    }) : [];
    table('Семейное меню и бюджет',['Действие','Начали','Увидели результат','Отменили','Ошибки','Медиана','95% быстрее'],familyRows,
      interactions?.familyMenuSince?(interactions.estimateSince?'Расчёт в боте с '+new Date(interactions.estimateSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Открытие окна кассы не подтверждает оплату. ':'')+(interactions.recipesSince?'Личные рецепты и цены ингредиентов с '+new Date(interactions.recipesSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. ':'')+(interactions.unifiedSince?'Единое меню и профиль с '+new Date(interactions.unifiedSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. ':'')+'Сбор с '+new Date(interactions.familyMenuSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Время измеряется от начала действия до видимого результата. Просмотр тарифа не подтверждает оплату. Суммы, состав семьи, запасы и исключения не собираются.':'Для этой версии платформы данные семейного меню недоступны.');
    table('Предпросмотр продуктов',['Начали','Видимые показы / с началом','Отменили','Ошибки','Исходы без начала','Замеры','Медиана / 95% быстрее'],
      preview?[[preview.started,preview.visible+' / '+preview.matchedVisible,preview.cancelled,preview.errors,preview.unmatchedOutcomes,preview.visibleTiming.samples,seconds(preview.visibleTiming.p50)+' / '+seconds(preview.visibleTiming.p95)]]:[],
      interactions?'Отдельный сбор с '+new Date(interactions.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Один запрос предпросмотра — один случайный ID. Время считается только при начале и реально видимом результате с тем же ID и аккаунтом; повторы исхода не добавляют замер. Скрытый список не является показом. Предпросмотр ничего не сохраняет и не входит в ожидание полного рецепта. Старые данные не восстановлены; фильтры аккаунтов и размещения сохранены.':'Эта версия платформы ещё не передаёт отдельные данные предпросмотра; отсутствие данных не означает ноль.');
    table('Поделиться покупками',['Начали','Скопировано','Передано интерфейсу отправки','Показано для ручного копирования','Отменили','Ошибки','Исходы без начала'],
      share?[[share.started,share.copied,share.handedOff,share.manualCopyShown,share.cancelled,share.errors,share.unmatchedOutcomes]]:[],
      share?'Скопировано — успешный Clipboard API и реально видимое подтверждение «Список скопирован»; скрытая вкладка не даёт подтверждения. Передано интерфейсу отправки — успешное завершение Promise системного интерфейса, без подтверждения доставки получателю. Ручное копирование — реально видимый текст, без утверждения, что он скопирован. Каждый исход учитывается один раз для аккаунта и ID; разные исходы одной попытки могут сочетаться. Нет серверного сохранения, содержимое списка и адресат не собираются.':'Отдельные данные отправки покупок недоступны для этой версии платформы.');
    table('Ошибки по шагам и версиям',['Шаг','Код','Версия','События'],(a.errors||[]).map(r=>[labels[r.step],r.code,r.version,r.count]),'Тексты сообщений и содержимое запросов не собираются. Коды относятся к операциям приложения и чата. 401/403 — вход, доступ, отключённая функция чата или отказ платформы доставить ответ; 402 — ограничение доступа. Отказ ИИ-генерации в чате учитывается как 403 шага «Запрос», без готового рецепта и AI-вызова; отдельно от других 403 не выделяется. 422 — отказ проверки рецепта, в том числе по безопасности, или отказ модели; это не готовый рецепт. Причина безопасности отдельно сохраняется в техническом учёте AI-вызовов, без текста запроса. 5xx требуют проверки журнала: исторические записи могут включать восстановленные ошибки. С 21.10.2026 отказ MAX 403 завершает текущую задачу без повторов; новые сообщения пользователя обрабатываются отдельно.');
    table('Ожидание результата',['Измерение','Замеры','Медиана','95% быстрее'],[['Запрос → подборка или полный рецепт',a.timing.visible.samples,seconds(a.timing.visible.p50),seconds(a.timing.visible.p95)],['Запрос → превью первого рецепта перед триалом',a.timing.preview.samples,seconds(a.timing.preview.p50),seconds(a.timing.preview.p95)],['Обработка сообщения → полная доставка рецепта',a.timing.delivered.samples,seconds(a.timing.delivered.p50),seconds(a.timing.delivered.p95)]],
      'Только завершённые наблюдаемые пути. Превью не является полным рецептом; доставка в чат не является просмотром. Фоновая подготовка и неоткрытые результаты не дают замер видимого результата.');
    if (a.latency) {
      const l=a.latency, metric=(label,t)=>[label,t.samples,t.within4s,percent(t.samples?t.within4s/t.samples*100:null),seconds(t.p50),seconds(t.p95)];
      const modeNames={catalog:'Готовый рецепт',generated:'Генерация',cache:'Повтор готового ответа',mixed:'Смешанная подборка',empty:'Нет подходящего результата',unknown:'Другой / прежний путь'};
      table('Цель: результат за 4 секунды',['Серверный путь','Замеры','≤4 с','Доля','Медиана','95% быстрее'],Object.entries(l.server).map(([k,t])=>metric(modeNames[k],t)),
        `Сбор с ${new Date(l.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})} МСК. Начато в Mini App: ${l.started}; завершено на сервере: ${l.completed}; с ошибкой: ${l.failed}; без наблюдаемого показа: ${l.unobserved}. Время сервера не равно полному открытию; ошибки и отсутствие результата не считаются успехом. Фоновые запросы не входят в знаменатель.`);
      table('Что пользователь увидел за 4 секунды',['Видимый результат','Замеры','≤4 с','Доля','Медиана','95% быстрее'],Object.entries(l.visible).map(([k,t])=>metric({selection:'Подборка / карточки выбора',full:'Полный рецепт',preview:'Превью перед триалом'}[k],t)),
        'Доли — среди наблюдаемых показов соответствующего типа. Карточки выбора и превью не засчитываются как полный рецепт. Не включает время дальнейшего решения пользователя об активации триала.');
      table('Время этапов обработки',['Этап','Замеры','≤4 с','Доля','Медиана','95% быстрее'],Object.entries(l.stages).map(([k,t])=>metric({interpretation:'Разбор пожелания',generation:'Генерация текста',validation:'Проверка соответствия',nutrition:'Расчёт КБЖУ',catalog:'Подбор из каталога с проверкой'}[k],t)),
        'Завершённые этапы до ответа сервера, включая повторные попытки и ошибки, отдельно для выбранной платформы и источника. Проверка входит во время каталога: строки нельзя суммировать. Фоновая подготовка после ответа исключена.');
    } else table('Цель: результат за 4 секунды',['Состояние'],[['Данные этой версии недоступны']],'Отсутствие нового сбора не означает нулевое время.');
    const names={onboarding_started:'Начали знакомство',onboarding_completed:'Завершили знакомство',taste_preferences_completed:'Сохранили вкусы',taste_preferences_skipped:'Пропустили вкусы',dinner_intake_confirmed:'Подтвердили пожелания',recommendation_accepted:'Выбрали рекомендацию',recommendation_rejected:'Отклонили рекомендацию',dinner_retry:'Запросили замену',recipe_cooked:'Отметили «приготовил»'};
    table('Полезность и отказы — доступная история',['Действие','Аккаунты'],Object.entries(a.quality).map(([k,v])=>[names[k]||k,v]),'Каждый аккаунт учитывается один раз в строке. «Приготовил» — отметка пользователя. История ограничена сохранившимися событиями. «Сохранили вкусы» включает прежние списки и новый выбор блюд; это аккаунты, не число лайков.');
    const reasons={dislike:'Не понравилось',recently_ate:'Было недавно',ingredients:'Ингредиенты',time:'Время',complexity:'Сложность',other:'Другая причина'};
    table('Причины отказа — доступная история',['Причина','События'],Object.entries(a.reasons).map(([k,v])=>[reasons[k]||k,v]),'Повторные отказы учитываются отдельно. «Было недавно» — отметка пользователя, не факт приготовления; кнопка доступна с 16.10.2026, сохранённые события прежнего сценария также учитываются. Свободный текст в отчёт не попадает.');
    table('Оплата после видимого предложения',['Последовательный этап','Аккаунты'],['Увидели тарифы','Нажали оплатить','Получен настоящий заказ','Сервер выдал переход к провайдеру','Подтверждена оплата'].map((label,i)=>[label,a.checkout.ordered[i]]),
      'Этапы по времени внутри аккаунта после начала нового сбора. Выдача страницы перехода не подтверждает загрузку провайдера. Заказ может быть ранее созданным и повторно открытым. Тестовые заказы исключены. Выбор тарифа: '+a.checkout.plan_selected+' аккаунтов. Все пути за доступную историю: создали заказ '+a.checkout.orders+', оплатили '+a.checkout.paid+'. Статусы заказов: '+JSON.stringify(a.checkout.statuses)+'. Возвраты по ссылкам успеха/ошибки: '+a.checkout.returnSuccess+' / '+a.checkout.returnFail+' аккаунтов; это не подтверждение платежа или отказа банка.');
    table('Возвращение к полному рецепту: D1 и D7',['Первое наблюдаемое открытие','Аккаунты','Созрели D1','Вернулись D1','D1','Созрели D7','Вернулись D7','D7'],a.retention.map(r=>[r.date,r.users,r.d1Eligible,r.d1,percent(r.d1Rate),r.d7Eligible,r.d7,percent(r.d7Rate)]),
      'Возврат — открытие любого полного рецепта точно на следующий или седьмой московский календарный день после первого наблюдаемого открытия. Знаменатель включает только аккаунты, для которых целевой день полностью завершился. Это когорты первого наблюдаемого использования Mini App, не регистрации; старые чтения чата неизвестны. Последние 60 когорт.');
    const catalogNames={catalog_list:'Видели выдачу',catalog_search:'Поиск',catalog_empty:'Пустая выдача',catalog_filter:'Выдача с фильтрами',catalog_open:'Открыли полный рецепт',catalog_favorite_add:'Добавили в избранное',catalog_favorite_remove:'Убрали из избранного',catalog_share:'Скопировали ссылку',catalog_print:'Запросили печать'};
    const journey=a.catalogJourney;
    table('Рецепт на сайте → сохранение в боте',['Этап','Переходы'],journey?[
      ['Увидели подборку или сразу рецепт',journey.visible],['Увидели полный рецепт',journey.fullRecipe],
      ['Нажали «Сохранить в боте»',journey.saveIntent],['Выбрали Telegram или MAX',journey.platformSelected],
      ['Получили ссылку перехода',journey.handoffReady],['Подтверждён запуск бота',journey.botStarted],['Рецепт сохранён в коллекцию',journey.saved],
      ['Запуски новых / возвращающихся аккаунтов',journey.newStarts+' / '+journey.returningStarts],
      ['Видимый вход → рецепт / запуск / сохранение',percent(journey.recipeRate)+' / '+percent(journey.startRate)+' / '+percent(journey.saveRate)],
      ['Завершили 24 ч / без запуска за 24 ч',journey.eligible24h+' / '+journey.withoutStart24h],
      ['Переходы с ошибкой',journey.failed],['Серверные результаты без полной наблюдаемой цепочки',journey.unmatchedOutcomes],
      ['До рецепта: медиана / 95% быстрее',seconds(journey.entryToRecipe.p50)+' / '+seconds(journey.entryToRecipe.p95)],
      ['От выдачи ссылки до запуска: медиана / 95% быстрее',seconds(journey.handoffToStart.p50)+' / '+seconds(journey.handoffToStart.p95)],
      ['От выдачи ссылки до сохранения: медиана / 95% быстрее',seconds(journey.handoffToSaved.p50)+' / '+seconds(journey.handoffToSaved.p95)],
    ]:[],journey?'Сбор с '+new Date(journey.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Единица — случайный переход внутри сессии вкладки, не уникальный человек. Прямой вход в полный рецепт допускается. Считается последовательная цепочка для одной платформы; повторы не удваивают этап. Полученная ссылка не доказывает открытие мессенджера. Запуск и сохранение подтверждаются сервером; сохранение не означает прочтение. Фильтр размещения относится к метке входа на сайт. Связанные внутренние аккаунты исключены; анонимные внутренние посещения распознать нельзя. «Без запуска» не устанавливает причину ухода. Старые визиты не восстановлены. Подтверждения с другого сайта, без местного входа: запусков '+journey.targetOnlyStarts+', сохранений '+journey.targetOnlySaved+'; в эту воронку они не добавляются.':'Для этой версии или выбранного источника сквозные данные недоступны. Отсутствие данных не означает ноль.',true);
    if(journey)table('Куда сохраняют рецепт с этого сайта',['Платформа','Выбрали','Ссылка готова','Запуск','Сохранён','С ошибкой'],journey.platforms.map(r=>[r.platform==='max'?'MAX':'Telegram',r.selected,r.ready,r.started,r.saved,r.failed]),'Платформа в селекторе выше означает сайт, где начался путь; строки — выбранный бот. Подтверждения MAX возвращаются в исходный контур. Один переход с выбором обеих платформ присутствует в обеих строках; строки не суммировать. Задержки считаются только для наблюдаемых завершённых цепочек. Это диагностическая конверсия сайта, а не конверсия из рекламного клика.');
    table('Публичный каталог — отдельно от ботов',['Действие','События','Сессии браузера'],(a.catalog||[]).map(r=>[catalogNames[r.event],r.events,r.visits]),a.catalog?'Анонимные сессии вкладки, не люди и не аккаунты. Без поисковых фраз и содержимого рецептов. Избранное остаётся в браузере. Автоматические обращения отсекаются частично; анонимные внутренние посещения отличить нельзя.':'Для каталога нет привязки к аккаунту или рекламному запуску. Выберите «Все пользователи», чтобы увидеть отдельную статистику каталога.');
    const b=a.catalogBenefits;
    table('Экран преимуществ в каталоге',['Показатель','Значение'],b?[
      ['Видимые показы',b.views],['Сессии вкладки с показом',b.visits],['Показы с закрытием',b.closes],['Показы с нажатием кнопки перехода',b.ctas],['CTR: нажатия / видимые показы',percent(b.ctr)],
      ['До закрытия: медиана / 95% быстрее',seconds(b.closeTiming.p50)+' / '+seconds(b.closeTiming.p95)],
      ['До нажатия: медиана / 95% быстрее',seconds(b.ctaTiming.p50)+' / '+seconds(b.ctaTiming.p95)],['Действия без соответствующего показа',b.unmatchedActions]
    ]:[],b?'Сбор с '+new Date(b.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК, за всю доступную историю. Каждый видимый показ имеет отдельный случайный ID; повторная отправка не удваивает счётчик. Закрытие и нажатие связываются с тем же показом. Нажатие не подтверждает открытие бота, запуск, пробный доступ или оплату. При отсутствии показов CTR недоступен. Время — от видимого показа до действия, включая время в фоновой вкладке. Анонимные внутренние посещения неотличимы; рекламные фильтры и исключения аккаунтов к ним неприменимы. Действия без показа исключены из CTR и могут указывать на потерю событий.':a.catalog?'Данные экрана преимуществ недоступны для этой версии платформы.':'Показатели анонимного каталога доступны только в режиме «Все пользователи».');
    container.lastElementChild.classList.add('benefits-report');
    table('Работа сервиса — доступная история',['Показатель','Значение'],[['AI-вызовы',a.provider.calls],['Ошибки AI',a.provider.errors],['Входные токены',a.provider.input],['Выходные токены',a.provider.output],['Вызовы с полным учётом расхода',a.provider.complete],...Object.entries(a.imports).map(([k,v])=>['Импорт: '+k,v]),...Object.entries(a.notifications).map(([k,v])=>['Старое напоминание: '+k,v])],
      'Расход токенов не равен стоимости в рублях. Импорт — одна задача на источник, включая пины Pinterest и клипы Одноклассников. Один клип по ссылкам OK и VK не создаёт два рецепта. Повтор после ошибки обновляет прежнюю задачу; попытки и время учитываются отдельно в шаге «Импорт». Кадры видео Pinterest читаются как источник рецепта, а не только как обложка. Для клипов Одноклассников используются описание и расшифровка звука. Повторное распознавание фото увеличивает AI-вызовы, но не число импортов. Непрочитанный рецепт учитывается как failed, а не ready. Ошибки, очереди и успешные действия показаны отдельно; отправленное напоминание не считается прочитанным.');
    const video=a.videoNutrition;
    table('Импорт рецептов из видео',['От принятия импорта','Число','Медиана','p95'],video?[
      ['Карточка доступна',video.card.samples,seconds(video.card.p50),seconds(video.card.p95)],
      ['КБЖУ доступны',video.nutrition.samples,seconds(video.nutrition.p50),seconds(video.nutrition.p95)]
    ]:[],video?'Сбор с '+new Date(video.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Время до сохранения ингредиентов и шагов и до первого расчёта на порцию. Ошибок расчёта: '+video.failures+'. Доставка в чат и открытие пользователем учитываются отдельно.':'Данные о времени готовности карточек и КБЖУ пока недоступны.');
    const photos=a.photoImports;
    table('Рецепты из фото',['Показатель','Значение'],photos?[
      ['Импорты из одного / нескольких фото',photos.single+' / '+photos.multiple],
      ['Изображений в этих импортах',photos.images],['Готово / ошибка / обработка',photos.ready+' / '+photos.failed+' / '+photos.pending],
      ['Наборы в чате: начаты / отменены',photos.drafts+' / '+photos.cancelled],
      ['Сборка: попытки / медиана / p95, мс',photos.assemblyTiming.samples+' / '+(photos.assemblyTiming.p50??'нет данных')+' / '+(photos.assemblyTiming.p95??'нет данных')]
    ]:[],photos?'Сбор с '+new Date(photos.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Один набор источников — одна задача, повторная отправка не создаёт импорт. Изменение состава или порядка фото — новый источник. Старые импорты без числа фото исключены. Начало и отмена набора — действия в чате, не просмотры; истечение 24 часов не считается явной отменой. Ошибки и время обработки — в шаге «Импорт», видимый результат — отдельно.':'Данные импорта нескольких фото недоступны для этой версии платформы.');
    container.lastElementChild.classList.add('photo-import-report');
    const reminders=a.trialReminders;
    const digest=a.trialDigest;
    table('История ежедневных подборок — рассылка отключена',['Показатель','Значение'],digest?[
      ['Аккаунты / расписание включено автоматически',digest.enrolled+' / '+digest.autoEnabled],
      ['Доставлено приветствий / приглашений настроить вкусы',digest.welcomeSent+' / '+digest.personalizationSent],
      ['Подборки: созданы / полностью доставлены / остановлены',digest.batches+' / '+digest.batchesSent+' / '+digest.batchesFailed],
      ['Доставлено карточек рецептов',digest.cardsSent],['Отключали подборки, аккаунтов',digest.optedOut],
      ['Сообщения: ошибка / неизвестный результат / ожидают / отменены',digest.failed+' / '+digest.unknown+' / '+digest.waiting+' / '+digest.cancelled],
      ['Задержка доставки: медиана / 95% быстрее',seconds(digest.deliveryTiming.p50)+' / '+seconds(digest.deliveryTiming.p95)]
    ]:[],digest?'Сценарий отключён 10 ноября 2026. Сохранена история; новые подборки не отправляются. Сбор с '+new Date(digest.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. Только аккаунты, созданные после включения сценария. Одна подборка содержит до трёх отдельных карточек; звук только у первой. Доставка не означает чтение. Неопределённый сетевой результат не повторяется. Отключение — хотя бы один отказ в чате или настройках. Время — от запланированной отправки до подтверждения каждого сообщения. Действуют фильтры аккаунтов и размещения. Видимость редактора и сохранение вкусов — в прежнем шаге «Вкусы»; переход из конкретной рассылки отдельно не измеряется.':'Сценарий отключён. История на платформе не собиралась или данные её версии недоступны.');
    table('Триал: приглашение добавить свой рецепт',['Показатель','Значение'],reminders?[
      ['Аккаунты в цепочке',reminders.enrolled],['Доставлено сообщений / аккаунтов',reminders.sent+' / '+reminders.sentUsers],
      ['Сообщения с нажатием «Добавить»',reminders.clicked],['Отключили цепочку, аккаунтов',reminders.optedOut],
      ['Ошибки / неизвестный результат / отправляется',reminders.failed+' / '+reminders.unknown+' / '+reminders.waiting],
      ['Завершили 24 ч после первой доставки',reminders.eligible24h],['Добавили свой рецепт за эти 24 ч',reminders.added24h],
      ['Доля добавивших среди завершивших 24 ч',percent(reminders.rate24h)],
      ['Задержка доставки: медиана / 95% быстрее',seconds(reminders.deliveryTiming.p50)+' / '+seconds(reminders.deliveryTiming.p95)],
      ['До нажатия: медиана / 95% быстрее',seconds(reminders.clickTiming.p50)+' / '+seconds(reminders.clickTiming.p95)]
    ]:[],reminders?'Сбор с '+new Date(reminders.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК. MAX: только новые триалы с этой даты; отправка ждёт подключения чата. Через 24 часа после начала триала, затем раз в 48 часов, до трёх сообщений; после своего рецепта или отказа цепочка останавливается. Доставка не означает прочтение. Нажатие учитывается один раз на сообщение. Результат — свой рецепт, добавленный в течение 24 часов после первой подтверждённой доставки; учитываются только завершённые окна. Это последовательность действий, не доказанный эффект рассылки. Готовые рецепты каталога и сгенерированные рецепты исключены. Действуют фильтры аккаунтов и размещения.':'Данные этой версии платформы недоступны.');
    const healthRows=(h,label)=>[[label+' — ошибки клиента',h.clientErrors],[label+' — ошибки входа до определения аккаунта',h.authErrors],[label+' — приняты после повторной отправки',h.retried],[label+' — отброшено по отчётам клиентов',h.dropped],[label+' — ожидало отправки в последних отчётах',h.pending],[label+' — последнее принятое событие',h.lastEvent?new Date(h.lastEvent).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'}):'Нет событий']];
    table('Качество сбора',['Показатель','Значение'],[...healthRows(a.health,'Аккаунты'),...(a.publicHealth?healthRows(a.publicHealth,'Анонимные сессии'):[]),['Ошибки записи после запуска сервера',a.writeFailures]],
      'Очередь ограничена 80 событиями и 24 часами, повторная отправка не удваивает события. Показатели потерь — нижняя оценка: полностью закрытая вкладка или клиент без связи может не прислать диагностику. «Ожидают» — последняя известная очередь, не её текущее состояние. Версии клиента: '+(a.health.versions.join(', ')||'пока нет')+'.');
  };
  select.onchange=draw;draw();
}

async function loadGeneratedCatalog() {
  const target=$('#generated-catalog-report');
  if(!target)return;
  try{
    const data=await api('generated-catalog');
    target.replaceChildren();
    if(!data.available){target.textContent='Нет актуальных данных: синхронизация ещё не выполнена или задерживается.';return;}
    target.append(node('p','', 'Опубликовано новых карточек: '+number(data.count)+'. Обновлено: '+new Date(data.report.generatedAt).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК.'));
    for(const p of data.report.platforms)target.append(node('p','', (p.platform==='max'?'MAX':'Telegram')+': кандидатов '+number(p.total)+', опубликовано '+number(p.published)+', повторов '+number(p.duplicate)+', отклонено '+number(p.rejected)+', ожидают '+number(p.pending)+', ошибок проверки '+number(p.error)+'. Среднее время последней проверки: '+(p.meanReviewMs===null?'нет данных':Math.round(p.meanReviewMs/1000)+' с')+'. Начало учёта: '+new Date(p.since).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК.'));
  }catch{target.textContent='Не удалось получить данные пополнения каталога.';}
}
