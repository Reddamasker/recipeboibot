// The menu and the shopping list use the same selected Monday and order.
// Personal entries still use the existing workspace edit and conflict checks.
(() => {
  const weekMs=604800000;
  function monday(date=new Date()){
    return Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()-(date.getDay()+6)%7);
  }
  function pay(fields,{opened,close}){
    if(!fields?.SignatureValue||!fields.InvId||fields.Recurring)throw Error('Некорректный счёт');
    const panel=document.createElement('div');
    panel.className='um-payment';
    panel.setAttribute('role','dialog');
    panel.setAttribute('aria-modal','true');
    panel.setAttribute('aria-label','Оплата семейного меню');
    const cancel=document.createElement('button');
    cancel.type='button';cancel.textContent='Закрыть кассу и проверить оплату';
    const frame=document.createElement('iframe');
    frame.title='Оплата в Робокассе';frame.referrerPolicy='no-referrer';
    frame.src='/payment/family-frame';
    panel.append(cancel,frame);
    let timer,finished=false,sent=false;
    function dispose(){
      finished=true;clearTimeout(timer);
      window.removeEventListener('message',message);panel.remove();
    }
    function finish(outcome){
      if(finished)return;
      dispose();close(outcome);
    }
    function message(event){
      if(event.origin!==location.origin||event.source!==frame.contentWindow)return;
      const state=event.data?.familyPayment;
      if(state==='ready'&&!sent){
        sent=true;frame.contentWindow.postMessage({familyFields:fields},location.origin);
      }else if(sent&&state==='opened'){
        clearTimeout(timer);opened(frame);
      }else if(['close','success','fail','error'].includes(state))finish(state);
    }
    cancel.onclick=()=>finish('close');
    window.addEventListener('message',message);
    timer=setTimeout(()=>finish('error'),14000);
    document.body.append(panel);cancel.focus();
    return ()=>finish('close');
  }
  function create({api}) {
    const path='/api/workspace/menu-weeks';
    const A=window.FamilyMenuAnalytics;
    let pending, loaded, selected, prices, first, expires, profile, lastError;
    const edits=new Map(), dirty=new Map();
    let writing=false, inFlight;
    const originalDate=access=>{
      const paid=new Date(access.paidAt||Date.parse(access.expiresAt)-30*86400000);
      return monday(paid)+(paid.getDay()===1?0:weekMs);
    };
    function status(){
      const node=document.querySelector('[data-menu-sync]');
      if(!node)return;
      node.replaceChildren();
      node.hidden=!lastError && !writing;
      if(lastError){
        node.textContent=lastError.conflict?'На другом устройстве меню изменилось. ':'Изменения пока не сохранены. ';
        const action=document.createElement('button');
        action.type='button';
        action.textContent=lastError.conflict?'Загрузить с сервера':'Повторить';
        action.onclick=()=>{if(lastError?.conflict)location.reload();else{lastError=null;void flush();}};
        node.append(action);
      }else if(writing)node.textContent='Сохраняем изменения…';
    }
    async function flush(){
      if(writing || lastError)return;
      writing=true;status();
      while(dirty.size){
        const [date,update]=dirty.entries().next().value;
        inFlight=update;
        update.flow??=A?.start('save');
        const row=edits.get(date);
        try{
          const answer=await fetch(path,{method:'POST',headers:{authorization:window.RecipePlatform.authHeader(),'content-type':'application/json'},
            body:JSON.stringify({scope:loaded.scope,version:row.version,value:update.value}),
            cache:'no-store',signal:AbortSignal.timeout(12000),keepalive:true});
          if(!answer.ok)throw Object.assign(Error(),{conflict:answer.status===409});
          const {version}=await answer.json();
          if(!Number.isSafeInteger(version))throw Error();
          row.version=version;
          if(dirty.get(date)===update)dirty.delete(date);
          const target=document.querySelector('[data-menu-sync]');
          if(target && window.RecipeAnalytics?.visible(target))A?.end(update.flow,'visible');
          else A?.end(update.flow,'cancelled');
        }catch(e){
          A?.end(update.flow,'error');
          lastError=e;
          update.flow=null;
          break;
        }
      }
      inFlight=null;writing=false;status();
    }
    function save(value){
      if(!loaded||Date.now()>=expires){lastError={conflict:true};status();return;}
      const date=value.week, row=edits.get(date) || {version:0};
      row.value=structuredClone(value);edits.set(date,row);
      // A replacement may arrive during the previous write. Keep its snapshot
      // separate so a late reply cannot erase the most recent checkmark.
      const prior=dirty.get(date);
      if(prior && prior!==inFlight)A?.end(prior.flow,'cancelled');
      dirty.set(date,{value:row.value,flow:A?.start('save')});
      void flush();
    }
    async function read(){
      const flow=A?.start('prices');
      try{
        const data=await api(path,{signal:AbortSignal.timeout(12000)});
        const feed=data.prices;
        if(!Array.isArray(data.weeks)||(data.access?data.scope!==data.access.id:!['demo','personal'].includes(data.scope)))throw Error();
        if(data.access&&data.deliveryMarker)data.access.deliveryMarker=data.deliveryMarker;
        loaded=data;prices=feed?.region==='Москва'&&Array.isArray(feed.stores)?feed:null;
        expires=Date.parse(data.access?.expiresAt)||Infinity;
        first=data.access?originalDate(data.access):null;
        edits.clear();
        for(const row of data.weeks)edits.set(row.value.week,row);
        const now=monday(), latest=data.weeks[0]?.value.week;
        selected=first===null?(latest??now):first+Math.min(data.access.payload.bundle?3:0,Math.max(0,Math.floor((now-first)/weekMs)))*weekMs;
        if(!prices)A?.end(flow,'error');
        else profile=flow;
      }catch(error){A?.end(flow,'error');throw error;}
      finally{pending=null;}
    }
    return {
      get ready(){return !!loaded && Date.now()<expires;},
      load(){return pending||=read();},
      get access(){return loaded?.access;},
      get canPlan(){return loaded?.scope==='demo'||!!loaded?.access;},
      get priceRub(){return loaded?.priceRub;},
      get testQuote(){return !!loaded?.testQuote;},
      estimate:{},pay,
      async refreshPrices(){
        // A retry must not reset unsaved calendar edits or their versions.
        const data=await api(path,{signal:AbortSignal.timeout(12000),cache:'no-store'});
        if(data.scope!==loaded.scope)return false;
        if(data.prices?.region!=='Москва'||!Array.isArray(data.prices.stores))throw Error();
        prices=data.prices;
        return true;
      },
      checkout(order){
        const init={signal:AbortSignal.timeout(12000),cache:'no-store'};
        if(order)Object.assign(init,{method:'POST',body:JSON.stringify(order)});
        return api('/api/workspace/family-checkout',init);
      },
      get catalog(){return loaded?.catalog||[];},
      get prices(){return prices;},
      get first(){return first;},
      get week(){return selected;},
      get offset(){return (selected-monday())/weekMs;},
      set offset(n){selected=monday()+n*weekMs;},
      get slot(){return first===null?-1:(selected-first)/weekMs;},
      get value(){return edits.get(selected)?.value;},
      get dinners(){
        const slot=this.slot, data=loaded?.access?.payload;
        const state=this.value?.state || (slot>=0&&slot<(data?.bundle?4:1)&&data
          ? {...data.state,plan:data.bundle?.weeks[slot]?.plan||data.state.plan}:null);
        if(state?.manualOnly)return [];
        return state?.plan.map((day,i)=>{
          const pick=state.picks?.[i+'-2'];
          if(!state.counts[i][2]||pick==='')return null;
          return pick?'Мой рецепт':FamilyMenuData.dishes[day[2]][0];
        })||[];
      },
      get settings(){return [...edits.values()].sort((a,b)=>Math.abs(a.value.week-selected)-Math.abs(b.value.week-selected))[0]?.value||loaded?.access?.payload;},
      save,
      status,
      shown(el){if(profile){A?.visible(profile,el);profile=null;}status();}
    };
  }
  window.UnifiedMenu=Object.freeze({create});
})();
