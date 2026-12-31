// Public site. Never put preferences, the browser key or a Telegram claim in site URLs.
(() => {
  const $=s=>document.querySelector(s), pay=$('#payment');
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const live=familyPageMode==='live' && location.origin==='https://dishfinder.ru';
  const local=familyPageMode==='preview' && location.hostname==='127.0.0.1' && location.protocol==='http:';
  const sandbox=familyPageMode==='test' && location.origin==='https://recipeboibot-test.89-223-123-75.sslip.io';
  const offline=familyPageMode==='offline' && location.protocol==='file:';
  const validOrder=(o,id)=>o && o.id===id && uuid.test(id) && o.mode===familyPageMode && [200,349].includes(o.priceRub) &&
    (o.platform===undefined||o.platform==='telegram'||o.platform==='max') && (live||local||sandbox);
  const base='/api/family-menu/', prefix='fw-checkout:';
  const track=name=>window.familyTrack?.(name);
  const detail=(name,value)=>{try{window.familyDetail?.(8,name,value);}catch{}};
  const supportMail='support@dishfinder.ru';
  pay.classList?.add('ym-hide-content','ym-disable-keys','ym-disable-clickmap');
  if($('#pay-message').style)$('#pay-message').style.cssText='white-space:pre-line;overflow-wrap:anywhere';
  let generation=0, opening=false, orderContext=null, skipAutoLaunch=null;
  // The provider window can disappear without a completion callback. Verify
  // the existing order only, never restart payment on a timer or navigation.
  let watching=null, wakeTimer, checking=false, queuedWake=false;
  const visible=()=>document.visibilityState!=='hidden';
  function stopWatching(){
    if(wakeTimer!==undefined)clearTimeout(wakeTimer);
    wakeTimer=undefined;
    watching=null;
  }
  function scheduleWake(ms){
    if(!watching||!visible())return;
    if(wakeTimer!==undefined)clearTimeout(wakeTimer);
    wakeTimer=setTimeout(()=>{wakeTimer=undefined;void probe();},ms);
  }
  function watch(params,stopFrame,immediate=false){
    if(!(live||sandbox))return;
    stopWatching();
    watching={params,stopFrame,run:generation,attempt:0};
    scheduleWake(immediate?0:3000);
  }
  function wake(){
    if(!visible()||!watching)return;
    watching.attempt=0;
    scheduleWake(120);
  }
  async function probe(){
    const job=watching;
    if(!job||job.run!==generation||!visible())return;
    if(checking){queuedWake=true;return;}
    checking=true;
    try{
      const data=await request(base+'status',job.params);
      if(job!==watching||job.run!==generation||!visible()||!validOrder(data,job.params.id))return;
      if(data.status==='expired'){stopWatching();return;}
      if(['paid','claimed','review'].includes(data.status)){
        stopWatching();
        job.stopFrame?.();
        await resume(job.params.id,false,false,data);
      }
    }catch(error){
      if(job===watching&&[403,404,410].includes(error.status))stopWatching();
    }finally{
      checking=false;
      if(queuedWake){queuedWake=false;wake();}
      else if(job===watching&&job.run===generation&&++job.attempt<45)
        scheduleWake(job.attempt<16?3000:10000);
    }
  }
  for(const name of ['focus','online'])window.addEventListener(name,wake);
  document.addEventListener?.('visibilitychange',wake);
  async function request(path,data) {
    const response=await fetch(path,{cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000),
      ...(data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})});
    if(!response.ok)throw Object.assign(Error('Сервис временно недоступен. Попробуйте ещё раз.'),{status:response.status});
    return response.json();
  }
  function panel(title,message,buttons,help=false) {
    detail('reset');
    $('#pay-title').textContent=title;
    const order=orderContext;
    if(order&&!help){
      // Keep help next to the main action on small screens. Preserve the
      // separate survey's choice order, which the cashbox uses for styling.
      const position=buttons.length>4?buttons.length:Math.min(buttons.length,1);
      buttons=[...buttons.slice(0,position),['Нужна помощь',()=>openHelp(order)],...buttons.slice(position)];
    }
    $('#pay-message').textContent=message+(order?'\n\nЕсли бот не отвечает, напишите на '+supportMail+'. ':'');
    if(order){
      const link=document.createElement('a');
      link.href='https://dishfinder.ru/help';
      link.target='_blank';
      link.rel='noopener noreferrer';
      link.textContent='Как связаться с поддержкой';
      // Leaving for help must cancel the delayed messenger redirect.
      link.addEventListener('click',()=>{skipAutoLaunch=generation;});
      $('#pay-message').append?.(link);
    }
    $('#pay-actions').replaceChildren();
    if(pay.style&&$('#pay-actions').style){
      pay.style.maxHeight=order?'92dvh':'';
      $('#pay-actions').style.gap=order&&buttons.length>=4?'6px':'';
    }
    for(const [i,[label,action]] of buttons.entries()) {
      const button=document.createElement('button');
      button.type='button';
      button.className=i===0?'button':'more';
      button.textContent=label;
      button.addEventListener('click',async()=>{
        if(button.disabled)return;
        button.disabled=true;
        try{await action();}finally{button.disabled=false;}
      });
      $('#pay-actions').append(button);
    }
    if(!pay.open)pay.showModal();
    pay.scrollTop=0;
  }
  function close() {
    stopWatching();
    generation++;
    orderContext=null;
    detail('reset');
    history.replaceState(null,'','/family-menu/');
    pay.close();
  }
  pay.addEventListener('cancel',e=>{e.preventDefault();close();});
  const back=['Вернуться на сайт',close];
  const cashbox=(params,priceRub)=>{
    orderContext=params;
    const run=++generation;
    return startFamilyCashbox(params,{priceRub,live,request,panel,pay,back,resume,track,validOrder,
      observeOrder:stopFrame=>{if(generation===run)watch(params,stopFrame);},
      active:()=>generation===run,onHelp:()=>openHelp(params)});
  };

  // Keep the order key in this tab. The help flag prevents an automatic
  // redirect on browser restore. Only the user's explicit action resumes it.
  async function openHelp(params,operation={action:'open',requestKey:crypto.randomUUID()}){
    stopWatching();
    const run=++generation;
    orderContext=params;
    try {sessionStorage.setItem(prefix+'help:'+params.id,'1');}catch{}
    const check=['Проверить заказ',()=>{
      try {sessionStorage.removeItem(prefix+'help:'+params.id);}catch{}
      return resume(params.id,true);
    }];
    const show=(title,body,actions)=>panel(title,body,actions,true);
    const retry=['Повторить',()=>openHelp(params,operation)];
    const submit=(category,message)=>openHelp(params,{action:'submit',category,message,requestKey:crypto.randomUUID()});
    const form=()=>{
      const field=document.createElement('textarea');
      field.maxLength=3000;
      field.className='ym-hide-content ym-disable-keys';
      field.style.cssText='width:100%;font:inherit;padding:12px;border:1px solid var(--line);border-radius:12px;resize:vertical;min-height:110px';
      field.setAttribute('aria-label','Описание проблемы');
      show('Что случилось?','Опишите проблему. Не указывайте данные карты или коды.',[
        ['Отправить',()=>field.value.trim()?submit('other',field.value.trim()):field.focus()],
        ['Назад',()=>openHelp(params)],back]);
      $('#pay-actions').prepend(field);
      field.focus();
    };
    const choices=[['Не открывается меню',()=>submit('menu_unavailable')],
      ['Оплатил, доступа нет',()=>submit('paid_no_access')],['Другая проблема',form]];
    show('Помощь с заказом',operation.action==='submit'?'Сохраняем обращение…':'Проверяем обращения…',[back]);
    try {
      const {support}=await request(base+'support',{...params,...operation});
      if(generation!==run)return;
      if(support===null&&operation.action!=='submit'){
        show('Что случилось?','Выберите причину. Повторно платить не нужно.',[...choices,check,back]);
        return;
      }
      const label={open:'Сохранено. Ответ появится в этом окне заказа.',answered:'Получен ответ.',confirmed:'Вопрос решён.'};
      if(!support||!/^[a-f0-9]{10}$/i.test(support.number)||!Object.hasOwn(label,support.status))throw Error();
      const message=label[support.status]+' Повторно платить не нужно.'+(support.reply?'\n\n'+support.reply:'');
      show('Обращение №'+support.number,message,[
        ['Обновить статус',()=>openHelp(params,{action:'status',requestKey:crypto.randomUUID()})],
        ['Добавить подробности',form],check,back]);
    }catch{
      if(run===generation)show('Не удалось проверить обращение',
        'Повторите попытку в этой вкладке. Если деньги списались, не платите ещё раз.',[retry,check,back]);
    }
  }
  function fail(id) {
    track('status_error');
    track('error');
    panel('Не удалось проверить оплату','Если вы уже оплатили доступ, не платите повторно. Проверьте статус в той же вкладке.',[['Проверить ещё раз',()=>resume(id)],back]);
  }
  async function continuePaid(result,id,run) {
    let href=result.botUrl;
    const max=result.platform==='max', messenger=max?'MAX':'Telegram';
    if(local && result.mode==='preview') {
      if(result.status==='paid')await request('/preview/family-claim',{token:result.claimToken});
      href='/preview/family-menu';
    } else {
      const expected=max?'https://max.ru/id500912857935_bot':live?'https://t.me/Recipeboibot':'https://t.me/recipeboi_test_bot';
      const prefix=expected+(live?'?start=fl_':'?start=fm_');
      const valid=result.status==='paid'
        ? typeof href==='string' && href.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(href.slice(prefix.length))
        : href===expected+(live||max?'?start=family_menu':'');
      if(!(live||sandbox)||!valid)throw Error('Неверный переход');
    }
    if(run!==generation)return;
    const launchKey=prefix+'launched:'+id;
    let launched=false;
    try {launched=sessionStorage.getItem(launchKey)==='1';}catch{}
    const go=()=>{
      if(generation!==run)return;
      // A blocked external app launch may show a browser error instead of
      // throwing. On Back keep the order and help visible without looping.
      try {sessionStorage.setItem(launchKey,'1');}catch{}
      launched=true;
      try{
        if(live&&orderContext?.id===id)void fetch(base+'redirect',{method:'POST',credentials:'omit',
          keepalive:true,referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(4500),
          headers:{'Content-Type':'application/json'},body:JSON.stringify({id,checkoutKey:orderContext.checkoutKey})}).catch(()=>{});
      }catch{}
      try{track('redirect');location.assign(href);}
      catch{panel('Не удалось открыть '+messenger,'Заказ сохранён. Повторная оплата не нужна.',[['Попробовать ещё раз',go],back]);}
    };
    panel('Ваше меню готово',local?'Открываем меню в локальной копии тестового бота. Списаний нет.':
      launched?'Если '+messenger+' не открылся, повторите переход или нажмите «Нужна помощь». Повторно платить не нужно.':
        'Откройте '+messenger+', запустите бота и нажмите «Открыть моё меню». Не пересылайте эту ссылку другим людям.',
      [[local?'Открыть моё меню':'Перейти в '+messenger,go],['Обновить ссылку',()=>resume(id)]]);
    if(result.status==='paid'&&!launched)setTimeout(()=>{if(visible()&&skipAutoLaunch!==run&&generation===run&&pay.open&&!launched)go();},950);
  }
  async function resume(id,failed=false,simulate=false,known=null) {
    stopWatching();
    const run=++generation;
    orderContext=null;
    try{
      const checkoutKey=uuid.test(id)&&sessionStorage.getItem(prefix+id);
      if(!/^[a-f0-9]{64}$/.test(checkoutKey)) {
        detail('no_key');
        panel('Откройте вкладку с заказом','Проверить оплату можно в той же вкладке, где вы начали заказ.'+(live?' Если она закрыта, напишите на support@dishfinder.ru. Повторно платить не нужно.':''),live?[[recoveryLabel,recoveryForm],back]:[back]);
        return;
      }
      const params={id,checkoutKey};
      if(live||sandbox){
        orderContext=params;
        if(sessionStorage.getItem(prefix+'help:'+id)==='1')return openHelp(params);
        panel('Проверяем заказ','Ждём ответ сервера…',[]);
      }
      const status=async()=>{
        const order=await request(base+'status',params);
        if(!validOrder(order,id))throw Error('Неверный заказ');
        return order;
      };
      let result=known||await status();
      if(run!==generation)return;
      if(result.status==='pending' && failed) {
        watch(params);
        detail('failed_return');
        track('cancel');
        panel('Оплата не завершена','Меню пока не передано в бот. Если деньги списались, проверьте статус. Повторно платить не нужно.',
          [['Вернуться к оплате · '+result.priceRub+' ₽',()=>{detail('retry_pay');return local?resume(id,false,true):cashbox(params,result.priceRub);}],['Проверить статус',()=>resume(id)],back]);
        detail('ask',pay.querySelector('.inside'));
        return;
      }
      if(result.status==='pending'&&simulate&&local&&result.mode==='preview'){
        panel('Тестовая оплата','Семейное меню на 30 дней — '+result.priceRub+' ₽. Это локальная имитация платежа. Данные карты не нужны, деньги не спишутся.',
          [['Подтвердить тестовый платёж',async()=>{
            try{await request('/preview/family-pay',params);if(generation===run)await resume(id);}
            catch{fail(id);}
          }],['Отменить оплату',()=>resume(id,true)]]);
        return;
      }
      if(result.status==='pending'){
        panel('Проверяем оплату','Ждём подтверждения от платёжной системы. Не закрывайте эту вкладку.',[['Проверить сейчас',()=>resume(id)]]);
        track('waiting');
        for(let i=0;i<15&&result.status==='pending';i++) {
          await new Promise(resolve=>setTimeout(resolve,2400));
          if(run!==generation)return;
          result=await status();
        }
      }
      if(run!==generation)return;
      if(result.status==='review')return panel('Нужна проверка оплаты',
        'Повторно платить не нужно. Обратитесь в поддержку, чтобы проверить статус платежа и возможного возврата.',
        [[recoveryLabel,recoveryForm],back]);
      if(['paid','claimed'].includes(result.status)){
        if(result.status==='claimed')try{
          if(sessionStorage.getItem(prefix+'latest')===id)sessionStorage.removeItem(prefix+'latest');
        }catch{}
        detail('paid_screen');return await continuePaid(result,id,run);}
      if(result.status==='expired'){detail('expired');return panel('Срок заказа истёк','Чтобы обновить цены, составьте меню ещё раз.',[back]);}
      watch(params);
      detail('timeout');
      panel('Пока нет подтверждения','Если платёж прошёл, повторная оплата не нужна. Вернитесь к проверке чуть позже.',[['Проверить статус',()=>resume(id)],back]);
    }catch(error){if(generation===run){
      if(!known&&orderContext?.id===id&&(error?.name==='TimeoutError'||error?.name==='TypeError'||error?.status>=500))watch(orderContext);
      fail(id);
    }}
  }
  let continued=window.familyResumeQuiz;
  function begin(prices,source) {
    let key=null,previous='';
    const initial=continued?{initialShop:continued.initialShop,nearby:continued.nearby,
      ...(window.familyBerryStock?{initialCount:continued.initialCount,initialStock:continued.initialStock}:{})}:window.FamilyComparison?.selection();
    continued=null;
    window.startFamilyQuiz({prices,live,...initial,
      ...(source.hasAttribute('data-use-example')?{initialCount:Number($('#people').value),initialShop:Number($('#shop').value)}:{}),
      onPay:async data=>{
        if(!(live||sandbox||local))throw Error('В файле доступен только пример меню. Оплата отключена.');
        const value=JSON.stringify(data);
        if(!key||previous!==value) {
          key=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
          previous=value;
        }
        let stage='storage_error';
        try {
          sessionStorage.setItem(prefix+'probe','ok');
          sessionStorage.removeItem(prefix+'probe');
          track('checkout');
          const basketCost=data.comparison===1?data.quote[0][1]:FamilyMenuEngine.withPrices(prices,Date.parse(prices.asOf)).basket(data.state).cost;
          let orderClick,edition,measurement,priceReceipt;
          if(live)try{priceReceipt=window.familyPriceReceipt?.();}catch{}
          if(live)try{edition=window.familyLinkEdition?.();orderClick=window.familyOrderSource?.();measurement=window.familyFunnel?.client();}catch{}
          stage='checkout_network';
          const order=await request(base+'checkout',{...data,offerRub:200,basketCost,checkoutKey:key,
            ...(live?{checkoutMode:'live',orderClick,edition,measurement,priceReceipt,...(prices.mailFallback===true?{mailFallback:true}:{})}:{})});
          stage='checkout_invalid';
          if(!validOrder(order,order?.id)||order.priceRub!==200||(order.platform||'telegram')!==data.platform)throw Error('Неверный заказ');
          detail('created');
          stage='storage_error';
          sessionStorage.setItem(prefix+order.id,key);
          sessionStorage.setItem(prefix+'latest',order.id);
          setRecovery();
          stage='checkout_invalid';
          if((live||sandbox)&&order.status==='pending') {
            if(order.paymentUrl!==location.origin+'/payment/start/'+order.id)throw Error('Неверный адрес кассы');
            setTimeout(()=>cashbox({id:order.id,checkoutKey:key},order.priceRub),0);
            return;
          }
          if(!local&&order.status==='pending')throw Error('Нет кассы');
          history.replaceState(null,'','/family-menu/?return='+order.id);
          setTimeout(()=>resume(order.id,false,true),0);
        }catch(reason){
          detail(reason?.status===429?'checkout_limit':reason?.status>=500?'checkout_unavailable':
            reason?.status>=400?'checkout_rejected':reason?.name==='TimeoutError'?'checkout_timeout':stage);
          track('checkout_error');
          track('error');
          throw Error('Не удалось открыть оплату. Проверьте соединение и разрешите хранение данных в этой вкладке. Попробуйте ещё раз.');
        }
      }
    });
  }
  document.querySelectorAll('[data-start-quiz]').forEach(button=>button.addEventListener('click',async()=>{
    if(opening)return;
    stopWatching();
    window.stopFamilyLanding?.();
    if(window.familyAdvertising?.openForm?.())return;
    detail('reset');
    opening=true;
    button.setAttribute('aria-busy','true');
    let stage='prices_error';
    try{
      if(!(live||sandbox||local||offline))throw Error('Неверная версия страницы');
      const prices=offline?snapshot:await request(base+'catalog');
      if(!prices?.stores||prices.region!=='Москва')throw Error('Нет цен');
      stage='menu_error';
      begin(prices,button);
    }catch{
      track(stage);
      track('error');
      panel('Не удалось загрузить цены','Проверьте соединение и попробуйте ещё раз.',[['Повторить',()=>{pay.close();button.click();}],back]);
    }finally{opening=false;button.removeAttribute('aria-busy');}
  }));
  const recoveryLabel='Восстановить покупку';
  function recoveryForm(){
    const run=++generation;
    stopWatching();orderContext=null;
    const field=document.createElement('input');
    field.type='password';field.autocomplete='off';field.spellcheck=false;field.maxLength=32;
    field.setAttribute('aria-label','Одноразовый код восстановления');
    field.placeholder='Код от поддержки';
    field.className='ym-hide-content ym-disable-keys';
    field.style.cssText='width:100%;font:inherit;padding:12px;border:1px solid var(--line);border-radius:12px';
    const submit=async()=>{
      const code=field.value.trim();
      if(!/^[A-Za-z0-9_-]{24}$/.test(code)){field.focus();field.placeholder='Вставьте код целиком';return;}
      try{
        // A retry after a lost response must use the same local credential.
        const slot=prefix+'recovery-key';
        let checkoutKey=sessionStorage.getItem(slot);
        if(!checkoutKey){
          checkoutKey=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
          sessionStorage.setItem(slot,checkoutKey);
        }
        const order=await request(base+'recovery',{code,checkoutKey});
        if(generation!==run||!uuid.test(order?.id))return;
        sessionStorage.setItem(prefix+order.id,checkoutKey);
        sessionStorage.setItem(prefix+'latest',order.id);
        sessionStorage.removeItem(slot);
        sessionStorage.removeItem(prefix+'help:'+order.id);
        field.value='';
        setRecovery();
        return resume(order.id);
      }catch{
        if(generation===run)$('#pay-title').textContent='Код не принят. Проверьте код и соединение';
      }
    };
    panel(recoveryLabel,'Если при оплате была указана отправка на почту, проверьте входящие и папку «Спам». Если письма нет, напишите в поддержку с адреса, указанного при оплате. После проверки получите одноразовый код. Не сообщайте данные карты, пароли и банковские коды. Повторно платить не нужно.',
      [['Открыть заказ',submit],['Как связаться с поддержкой',()=>location.assign('/help')],back],true);
    $('#pay-actions').prepend(field);
  }
  const anchor=$('#resume-order');
  if(live&&anchor?.after){
    const restore=document.createElement('button');
    restore.type='button';restore.id='recover-purchase';restore.className='subtle';
    restore.textContent=recoveryLabel;restore.onclick=recoveryForm;anchor.after(restore);
  }
  function setRecovery(){
    const button=$('#resume-order');
    try {
      const id=sessionStorage.getItem(prefix+'latest');
      button.hidden=!uuid.test(id)||!sessionStorage.getItem(prefix+id);
      button.onclick=()=>{detail('resume');return resume(id);};
    }catch{button.hidden=true;}
  }
  function returned(){
    if(!(live||sandbox||local))return;
    setRecovery();
    const query=new URLSearchParams(location.search);
    if(query.has('return')){detail('returned');void resume(query.get('return'),query.get('failed')==='1');return;}
    if(watching){wake();return;}
    if(continued||pay.open||!(live||sandbox))return;
    try{
      const id=sessionStorage.getItem(prefix+'latest');
      const checkoutKey=uuid.test(id)&&sessionStorage.getItem(prefix+id);
      if(!/^[a-f0-9]{64}$/.test(checkoutKey))return;
      if(sessionStorage.getItem(prefix+'help:'+id)==='1'){void openHelp({id,checkoutKey});return;}
      watch({id,checkoutKey},null,true);
    }catch{}
  }
  window.addEventListener('pageshow',e=>{if(e.persisted)returned();});
  returned();
  if(continued)document.querySelector('[data-start-quiz]').click();
})();
