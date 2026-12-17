(() => {
  const $ = id => document.getElementById(id);
  let campaign, onAuth, revision = 0;
  const count = n => n === null ? 'Нет данных' : n.toLocaleString('ru-RU');
  const rate = n => n === null ? '—' : n.toLocaleString('ru-RU') + '%';
  const el = (tag, text, className) => { const n=document.createElement(tag);n.textContent=text;if(className)n.className=className;return n; };
  const labels=['Сайт','Выбор мессенджера','Вход в продукт','Первый сохранённый рецепт','Возврат','Оплата'];
  const notes=['Посещения лендинга','Выбрали Telegram или MAX','Открыли Mini App или запустили чат','Сохранили после входа','Видимый экран в другой день','Реальная оплата после возврата'];
  async function refresh(data,login) {
    if(data) {
      onAuth=login;
      const selected=data.campaign?.slug || 'all';
      if(campaign!==selected) {
        $('journey-from').value=data.journeyOnly ? data.campaign.since : '2026-11-10';
        $('journey-to').value=new Date(Date.now()+10800000).toISOString().slice(0,10);
      }
      campaign=selected;
    }
    if(!campaign)return;
    const current=++revision;
    $('campaign-journey-body').replaceChildren();
    $('campaign-journey-extra').textContent='';
    $('campaign-journey-status').textContent='Загружаем воронку…';
    const params=new URLSearchParams({campaign,from:$('journey-from').value,to:$('journey-to').value});
    window.OfferDashboard?.refresh(params,onAuth);
    try {
      const response=await fetch('/api/dashboard/campaign-journey?'+params,{credentials:'same-origin'});
      if(current===revision && response.status===401 && onAuth)return onAuth();
      const report=await response.json();
      if(current!==revision)return;
      if(!response.ok)throw Error(report.error || 'Не удалось загрузить воронку');
      for(let i=0;i<labels.length;i++) {
        const tr=el('tr',''), title=el('th','');title.scope='row';
        title.append(el('span',(i+1)+'. '+labels[i]),el('small',notes[i]));tr.append(title);
        for(const p of report.platforms) {
          const cell=el('td',''), value=el('strong',count(p.counts[i]));
          const progress=el('div','','journey-progress');progress.style.setProperty('--progress',(p.fromSite[i]??0)+'%');
          cell.append(value,progress,el('small',i ? rate(p.conversions[i])+' от шага · '+rate(p.fromSite[i])+' от сайта' : 'Общий вход на сайт'));if(i===2 && p.firstEntries!=null)cell.append(el('small','Из них впервые — '+count(p.firstEntries)));tr.append(cell);
        }
        $('campaign-journey-body').append(tr);
      }
      $('campaign-journey-status').textContent='Посещения '+report.from.split('-').reverse().join('.')+' — '+report.to.split('-').reverse().join('.')+' · Действия по '+new Date(report.generatedAt).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК';
      if(report.transitionVisits!=null) {
        $('campaign-journey-status').textContent+=' · Посещения с переходом в любой мессенджер без повторов — '+count(report.transitionVisits)+'.';
      }
      const extras=report.platforms.map(p=>{
        const name=p.platform==='max'?'MAX':'Telegram';
        if(p.status!=='ready')return name+': подтверждения недоступны. Переходы известны, дальнейшие этапы не равны нулю.';
        const incomplete=p.unlinkedCardSaves ? ' Для '+count(p.unlinkedCardSaves)+' сохранений из карточек последующие действия не удалось связать с аккаунтом.' : '';
        return name+' · оплатили после входа '+count(p.paidAfterStart)+', из них вне полной цепочки '+count(p.paidOutsideChain)+'. Старая история без подтверждения '+count(p.historicalUnknown)+', без метки '+count(p.missingToken)+', исключено внутренних посещений '+count(p.excludedInternal)+'. Учёт запусков чата с '+new Date(p.trackingSince).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК.'+incomplete;
      });
      if(report.campaign==='ya-my-recipes-202612')extras.unshift('Учитываем общие кнопки и полученные ссылки из карточек рецептов. На каждом этапе одно посещение учитывается один раз для каждого мессенджера. Вход подтверждает сервер при успешной авторизации в Mini App или запуске чата. Если человек сделал и то и другое, первый вход засчитываем один раз.');
      if(report.platforms.some(p=>p.unlinkedCardSaves)) {
        $('campaign-journey-status').textContent+=' Для части сохранений из карточек возвраты и оплаты подтверждены не полностью.';
      }
      $('campaign-journey-extra').replaceChildren(...extras.map(text=>el('p',text)));
    } catch(error) {
      if(current!==revision)return;
      $('campaign-journey-status').textContent=error.message;
    }
  }
  $('journey-from').value='2026-11-10';
  $('journey-to').value=new Date(Date.now()+10800000).toISOString().slice(0,10);
  $('journey-filters').addEventListener('submit',event=>{event.preventDefault();void refresh();});
  window.CampaignJourneyDashboard={refresh,clear(){window.OfferDashboard?.clear();revision++;campaign=null;$('campaign-journey-body').replaceChildren();}};
})();
