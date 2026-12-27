// Compare dated packs locally. Only an explicit submission sends the visible
// search term to the retailer. Search suggestions never override a basket.
(() => {
  const P=globalThis.MenuProducts,D=globalThis.FamilyMenuData;
  const money=n=>new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB'}).format(n/100);
  function open({name,prices,shops=[],sheet,esc}){
    const analytics=window.FamilyMenuAnalytics;
    const flow=analytics?.start('lookup');
    const element=sheet('Найти в магазинах',`<div class="um-market">
      <label>Продукт<input type="search" class="field" placeholder="Например, сливки 20%" maxlength="64" value="${esc(name.slice(0,64))}"></label>
      <div class="um-online"><button type="button" class="primary accent">Найти во ВкусВилле</button>
      <small>При нажатии передадим магазину только текст поиска. Наличие по адресу нужно уточнить.</small></div>
      <div role="status" data-results></div><div data-local></div></div>`);
    const input=element.querySelector('input'),local=element.querySelector('[data-local]'),out=element.querySelector('[data-results]'),submit=element.querySelector('.um-online button');
    const engine=FamilyMenuEngine.withPrices(prices||null,Date.now(),0,P.catalog);
    let revision=0,controller,request;
    function product(url,label,cost,description){
      const link=/^https:\/\/(?:www\.)?(?:vkusvill\.ru|lavka\.yandex\.ru|5ka\.ru|perekrestok\.ru|magnit\.ru|lenta\.com|auchan\.ru|online\.metro-cc\.ru|samokat\.ru)\//i.test(url);
      return `<article><div>${link?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`:esc(label)}<small>${esc(description)}</small></div><b>${money(cost)}</b></article>`;
    }
    function cancel(){
      revision++;controller?.abort();controller=null;
      if(request)analytics?.end(request,'cancelled');
      request=null;submit.disabled=false;
    }
    function refresh(){
      cancel();out.replaceChildren();
      const query=P.normalize(input.value),key=P.convert({name:input.value}).key;
      submit.disabled=query.length<2;
      if(query.length<2){local.textContent='Введи название ингредиента.';return;}
      const keys=key?[key]:Object.keys(P.catalog).filter(k=>P.normalize(P.catalog[k].name).includes(query)).slice(0,6);
      const stores=[...new Set([...shops,...D.stores.map((_,i)=>i)])];
      const hits=[],gaps=[];
      for(const shop of stores){
        const found=[];
        for(const k of keys){
          const item=engine.offer(shop,k);
          if(!item||item.issue)continue;
          const pack=item.pack,measure=pack.size?pack.size+' '+P.catalog[k].unit:'кг';
          found.push(product(pack.u,pack.label,pack.cost,D.stores[shop]+' · '+measure+' · '+(pack.stale?'Цена устарела · ':'')+pack.age+(shop===9?' · общая цена':'')));
        }
        if(found.length)hits.push(...found);
        else if(shops.includes(shop))gaps.push(D.stores[shop]);
      }
      local.innerHTML=`<h3>Цены из каталогов</h3><p>${hits.length?'Сначала выбранные магазины. Цена за упаковку или килограмм.':prices?'В наших данных нет точной цены. Это не означает, что товара нет в продаже.':'Не удалось загрузить цены.'}</p>
        ${gaps.length&&hits.length?`<p>Нет цены · ${esc(gaps.join(', '))}</p>`:''}${hits.join('')}`;
    }
    input.oninput=refresh;
    submit.onclick=async()=>{
      const q=input.value.trim();
      if(!/^[а-яёa-z][а-яёa-z 0-9.,%\-]{1,63}$/iu.test(q)||/\d{5}/.test(q)){out.textContent='Оставь только название продукта.';return;}
      cancel();const rev=revision;controller=new AbortController();
      const current=controller;const timeout=setTimeout(()=>current.abort(),18000);request=analytics?.start('market');
      submit.disabled=true;out.textContent='Ищем в каталоге…';
      try{
        const res=await fetch('/api/workspace/menu-product-search',{method:'POST',signal:controller.signal,cache:'no-store',
          headers:{authorization:RecipePlatform.authHeader(),'content-type':'application/json'},body:JSON.stringify({q})});
        const data=await res.json();
        if(rev!==revision||!element.isConnected)return;
        if(!res.ok||!Array.isArray(data.items))throw Error();
        out.innerHTML=`<h3>ВкусВилл</h3>${data.items.length?'<p>Похожие товары. Проверь состав и фасовку. Расчёт меню не меняется.</p>':'<p>По этому запросу ничего не нашлось. Попробуй другое название.</p>'}`+
          data.items.map(item=>product(item.url,item.name,item.cost,(item.unit==='кг'?'За кг':'За упаковку')+' · '+data.date)).join('');
        analytics?.visible(request,out);request=null;
        if(!data.items.length)analytics?.visible(analytics.start('market_empty'),out);
      }catch{
        if(rev===revision){out.textContent='Не удалось проверить каталог. Повтори попытку позже.';analytics?.end(request,'error');request=null;}
      }finally{clearTimeout(timeout);if(rev===revision)submit.disabled=false;}
    };
    element.onDispose=()=>{cancel();analytics?.end(flow,'cancelled');};
    refresh();analytics?.visible(flow,input);
  }
  globalThis.MenuLookup=Object.freeze({open,money});
})();
