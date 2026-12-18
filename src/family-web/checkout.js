// Public site. Never put preferences, the browser key or a Telegram claim in site URLs.
(() => {
  const $=s=>document.querySelector(s), pay=$('#payment');
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const local=location.hostname==='127.0.0.1' && location.protocol==='http:';
  const base='/api/family-menu/', prefix='fw-checkout:';
  const track=name=>window.familyTrack?.(name);
  let generation=0, opening=false;
  async function request(path,data) {
    const response=await fetch(path,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(12000),
      ...(data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})});
    if(!response.ok)throw Error('Сервис временно недоступен. Попробуйте ещё раз.');
    return response.json();
  }
  function panel(title,message,buttons) {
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
    history.replaceState(null,'','/family-menu/');
    pay.close();
  }
  pay.addEventListener('cancel',e=>{e.preventDefault();close();});
  const back=['Вернуться на сайт',close];
  function fail(id) {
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
      const expected=max?'https://max.ru/id500912857935_bot':'https://t.me/recipeboi_test_bot';
      const prefix=expected+'?start=fm_';
      const valid=result.status==='paid'
        ? typeof href==='string' && href.startsWith(prefix) && /^[A-Za-z0-9_-]{43}$/.test(href.slice(prefix.length))
        : href===expected+(max?'?start=family_menu':'');
      if(result.mode!=='test'||!valid)throw Error('Неверный переход');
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
      if(!checkoutKey) {
        panel('Откройте вкладку с заказом','Для защиты вашего меню проверить оплату можно только в браузере, где вы начали заказ.',[back]);
        return;
      }
      const params={id,checkoutKey};
      const status=()=>request(base+'status',params);
      let result=await status();
      if(run!==generation)return;
      if(result.status==='pending' && failed) {
        track('cancel');
        panel('Оплата не завершена','Меню пока не передано в бот. Вы можете вернуться к оплате того же заказа.',
          [['Вернуться к оплате',()=>local?resume(id,false,true):location.assign('/payment/start/'+id)],['Проверить статус',()=>resume(id)],back]);
        return;
      }
      if(result.status==='pending'&&simulate&&local&&result.mode==='preview'){
        panel('Тестовая оплата','Семейное меню на 30 дней — 349 ₽. Это локальная имитация платежа. Данные карты не нужны, деньги не спишутся.',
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
      if(['paid','claimed'].includes(result.status))return await continuePaid(result,id,run);
      if(result.status==='expired')return panel('Срок заказа истёк','Чтобы обновить цены, составьте меню ещё раз.',[back]);
      panel('Пока нет подтверждения','Если платёж прошёл, повторная оплата не нужна. Вернитесь к проверке чуть позже.',[['Проверить статус',()=>resume(id)],back]);
    }catch{if(generation===run)fail(id);}
  }
  function begin(prices,source) {
    let key=null,previous='';
    window.startFamilyQuiz({prices,
      ...(source.hasAttribute('data-use-example')?{initialCount:Number($('#people').value),initialShop:Number($('#shop').value)}:{}),
      onPay:async data=>{
        if(location.protocol==='file:')throw Error('Для тестовой оплаты откройте сайт в браузере по ссылке на тестовый сервер.');
        const value=JSON.stringify(data);
        if(!key||previous!==value) {
          key=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
          previous=value;
        }
        try {
          sessionStorage.setItem(prefix+'probe','ok');
          sessionStorage.removeItem(prefix+'probe');
          track('checkout');
          const basketCost=FamilyMenuEngine.withPrices(prices,Date.parse(prices.asOf)).basket(data.state).cost;
          const order=await request(base+'checkout',{...data,basketCost,checkoutKey:key});
          if(!uuid.test(order.id)||order.priceRub!==349)throw Error('Неверная сумма заказа');
          sessionStorage.setItem(prefix+order.id,key);
          if(order.mode==='test'&&order.status==='pending') {
            if(order.paymentUrl!==location.origin+'/payment/start/'+order.id)throw Error('Неверный адрес кассы');
            location.assign(order.paymentUrl);
            return;
          }
          if(!local&&order.status==='pending')throw Error('Нет кассы');
          history.replaceState(null,'','/family-menu/?return='+order.id);
          setTimeout(()=>resume(order.id,false,true),0);
        }catch{
          track('error');
          throw Error('Не удалось открыть оплату. Проверьте соединение и разрешите хранение данных в этой вкладке. Попробуйте ещё раз.');
        }
      }
    });
  }
  document.querySelectorAll('[data-start-quiz]').forEach(button=>button.addEventListener('click',async()=>{
    if(opening)return;
    opening=true;
    button.setAttribute('aria-busy','true');
    try{
      const prices=location.protocol==='file:'?snapshot:await request(base+'catalog');
      if(!prices?.stores||prices.region!=='Москва')throw Error('Нет цен');
      begin(prices,button);
    }catch{
      track('error');
      panel('Не удалось загрузить цены','Проверьте соединение и попробуйте ещё раз.',[['Повторить',()=>{pay.close();button.click();}],back]);
    }finally{opening=false;button.removeAttribute('aria-busy');}
  }));
  function returned(){
    const query=new URLSearchParams(location.search);
    if(query.has('return'))void resume(query.get('return'),query.get('failed')==='1');
  }
  window.addEventListener('pageshow',e=>{if(e.persisted)returned();});
  returned();
})();
