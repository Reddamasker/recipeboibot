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
  let generation=0, opening=false;
  async function request(path,data) {
    const response=await fetch(path,{cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000),
      ...(data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})});
    if(!response.ok)throw Object.assign(Error('Сервис временно недоступен. Попробуйте ещё раз.'),{status:response.status});
    return response.json();
  }
  function panel(title,message,buttons) {
    detail('reset');
    $('#pay-title').textContent=title;
    $('#pay-message').textContent=message;
    $('#pay-actions').replaceChildren();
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
  }
  function close() {
    generation++;
    detail('reset');
    history.replaceState(null,'','/family-menu/');
    pay.close();
  }
  pay.addEventListener('cancel',e=>{e.preventDefault();close();});
  const back=['Вернуться на сайт',close];
  const cashbox=(params,priceRub)=>startFamilyCashbox(params,{priceRub,live,request,panel,pay,back,resume,track,validOrder});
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
    const go=()=>{track('redirect');location.assign(href);};
    panel('Ваше меню готово',local?'Открываем меню в локальной копии тестового бота. Списаний нет.':
      'Открываем '+messenger+'. Запустите бота и нажмите «Открыть моё меню». Не пересылайте эту ссылку другим людям.',
      [[local?'Открыть моё меню':'Перейти в '+messenger,go],['Обновить ссылку',()=>resume(id)]]);
    if(result.status==='paid')setTimeout(()=>{if(generation===run&&pay.open)go();},950);
  }
  async function resume(id,failed=false,simulate=false) {
    const run=++generation;
    try{
      const checkoutKey=uuid.test(id)&&sessionStorage.getItem(prefix+id);
      if(!/^[a-f0-9]{64}$/.test(checkoutKey)) {
        detail('no_key');
        panel('Откройте вкладку с заказом','Проверить оплату можно в той же вкладке, где вы начали заказ.'+(live?' Если она закрыта, напишите на damasker83@gmail.com. Повторно платить не нужно.':''),[back]);
        return;
      }
      const params={id,checkoutKey};
      const status=async()=>{
        const order=await request(base+'status',params);
        if(!validOrder(order,id))throw Error('Неверный заказ');
        return order;
      };
      let result=await status();
      if(run!==generation)return;
      if(result.status==='pending' && failed) {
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
      if(['paid','claimed'].includes(result.status)){detail('paid_screen');return await continuePaid(result,id,run);}
      if(result.status==='expired'){detail('expired');return panel('Срок заказа истёк','Чтобы обновить цены, составьте меню ещё раз.',[back]);}
      detail('timeout');
      panel('Пока нет подтверждения','Если платёж прошёл, повторная оплата не нужна. Вернитесь к проверке чуть позже.',[['Проверить статус',()=>resume(id)],back]);
    }catch{if(generation===run)fail(id);}
  }
  let continued=window.familyResumeQuiz;
  function begin(prices,source) {
    let key=null,previous='';
    const initial=continued?{initialShop:continued.initialShop,nearby:continued.nearby}:window.FamilyComparison?.selection();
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
            ...(live?{checkoutMode:'live',orderClick,edition,measurement,priceReceipt}:{})});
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
    if(query.has('return')){detail('returned');void resume(query.get('return'),query.get('failed')==='1');}
  }
  window.addEventListener('pageshow',e=>{if(e.persisted)returned();});
  returned();
  if(continued)document.querySelector('[data-start-quiz]').click();
})();
