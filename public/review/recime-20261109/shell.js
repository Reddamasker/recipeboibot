/* Shared workspace. Recipe auth, access and existing recipe flows stay in core.js. */
(() => {
  'use strict';
  const base='/review/recime-20261109/';
  const menuHelp='<p style="overflow-wrap:anywhere">Если деньги списались, повторно платить не нужно. <a href="https://dishfinder.ru/help" target="_blank" rel="noopener noreferrer">Помощь с доступом</a> · <a href="mailto:support@dishfinder.ru">support@dishfinder.ru</a></p>';
  const oldRender=render, oldCollection=collection, oldHome=home;
  const ui={section:'collection',tab:'books',book:null,query:'',list:false,sort:false,week:0,catalog:null,catalogQuery:'',catalogFilter:null,catalogBusy:false,catalogError:'',catalogRevision:0,detailRevision:0};
  Object.assign(ui,{workspace:null,workspaceError:'',workspaceLoading:null,saving:false,uncertain:null,navigation:null,visibleOutcomes:[],toastObservation:null,dialog:null});
  ui.discoverySelected={};ui.discoveryGroups=[];ui.catalogPage=1;
  const hasDiscovery=()=>ui.catalogBrowse||Object.values(ui.discoverySelected).some(values=>values.length);
  const meals={breakfast:'Завтрак',lunch:'Обед',dinner:'Ужин',snack:'Перекус'};
  const featureFor=action=>action.startsWith('collections.')?'collections':action.startsWith('plan.')?'meal_plan':'groceries';
  const currentFeature=()=>({collection:'collections','meal-plan':'meal_plan',groceries:'groceries'})[ui.section];
  const analyticsStep=feature=>feature==='collections'?'collection':'other';
  const localDate=(date=new Date())=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  const dateKey=date=>date.toISOString().slice(0,10);
  const recipeById=id=>state.recipes.find(recipe=>recipe.id===id);
  const readyRecipes=()=>state.recipes.filter(recipe=>recipe.status==='ready'&&!recipe.previewOnly);
  const validServings=value=>Number.isFinite(Number(value))&&Number(value)>0?Number(value):null;
  function flowFor(action){return {id:crypto.randomUUID(),action,feature:featureFor(action),opened:performance.now(),started:null,startedWall:null,done:false,payload:null};}
  function stopWorkspaceConfirmation(observation=ui.toastObservation){
    if(!observation)return;
    cancelAnimationFrame(observation.frame);clearTimeout(observation.timer);
    if(ui.toastObservation===observation)ui.toastObservation=null;
  }
  function workspaceToastVisible(message){
    if(document.visibilityState!=='visible'||!toastEl?.isConnected||!toastEl.classList.contains('show')||toastEl.textContent!==message||document.querySelector('dialog[open], .overlay'))return false;
    const rect=toastEl.getBoundingClientRect(),style=getComputedStyle(toastEl);
    return style.display!=='none'&&style.visibility==='visible'&&Number(style.opacity)>=.95&&rect.width>0&&rect.height>0&&Math.min(innerWidth,rect.right)>Math.max(0,rect.left)&&Math.min(innerHeight,rect.bottom)>Math.max(0,rect.top);
  }
  function showWorkspaceConfirmation(flow){
    if(flow.successObserved||flow.inlineConfirmation)return;
    stopWorkspaceConfirmation();ui.visibleOutcomes=[];
    if(document.visibilityState!=='visible'){ui.visibleOutcomes=[flow];return;}
    const message=flow.action==='collections.archiveRecipe'?'Рецепт удалён из коллекции':'Изменения сохранены';toast(message);
    const observation={flow,shownAt:Date.now(),frame:null,timer:null};ui.toastObservation=observation;
    const check=()=>{
      if(ui.toastObservation!==observation)return;
      if(document.visibilityState!=='visible'){ui.visibleOutcomes=[flow];stopWorkspaceConfirmation(observation);return;}
      if(Date.now()-observation.shownAt>=3500||!toastEl.classList.contains('show')||toastEl.textContent!==message){stopWorkspaceConfirmation(observation);return;}
      if(workspaceToastVisible(message)){
        flow.successObserved=true;stopWorkspaceConfirmation(observation);
        window.RecipeAnalytics?.event('workspace_action',analyticsStep(flow.feature),{feature:flow.feature,action:flow.action,outcome:'success',flowId:flow.id,durationMs:Math.min(86400000,Math.max(0,Math.round(Date.now()-(flow.startedWall??observation.shownAt))))});return;
      }
      observation.timer=setTimeout(()=>{observation.frame=requestAnimationFrame(check);},50);
    };
    observation.frame=requestAnimationFrame(check);
  }
  function actionEvent(flow,outcome){
    const detail={feature:flow.feature,action:flow.action,outcome,flowId:flow.id,durationMs:Math.min(86400000,Math.max(0,Math.round(performance.now()-(flow.started??flow.opened))))};
    if(outcome==='started' && flow.chatRef)detail.chatRef=flow.chatRef;
    if(outcome==='started' && flow.menu)detail.menu=flow.menu;
    if(outcome==='success'){
      showWorkspaceConfirmation(flow);return;
    }
    window.RecipeAnalytics?.event('workspace_action',analyticsStep(flow.feature),detail);
  }
  function observeWorkspace(){
    const feature=currentFeature();
    if(!feature||!ui.workspace||!root.classList.contains('review-shell'))return;
    if(!ui.navigation||ui.navigation.feature!==feature)ui.navigation={feature,id:crypto.randomUUID(),seen:false};
    const visit=ui.navigation;
    requestAnimationFrame(()=>{
      if(visit!==ui.navigation||visit.seen||document.hidden||!root.classList.contains('review-shell')||currentFeature()!==feature)return;
      const main=root.querySelector('main');
      if(!main||!window.RecipeAnalytics?.visible(main)||document.querySelector('dialog[open]'))return;
      visit.seen=true;
      window.RecipeAnalytics?.event('workspace_view',analyticsStep(feature),{feature,flowId:visit.id});
    });
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState!=='visible'){
      if(ui.toastObservation){ui.visibleOutcomes=[ui.toastObservation.flow];stopWorkspaceConfirmation();}
      return;
    }
    observeWorkspace();const pending=ui.visibleOutcomes.pop();ui.visibleOutcomes=[];if(pending)actionEvent(pending,'success');
  });
  async function workspaceRequest(body){
    let response;
    try{response=await fetch('/api/workspace',{method:body?'POST':'GET',headers:{authorization:window.RecipePlatform?.authHeader()||`tma ${tg?.initData||''}`,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000),cache:'no-store'});}
    catch(error){throw Object.assign(new Error('Не удалось связаться с сервером. Проверь подключение и повтори.'),{uncertain:Boolean(body),cause:error});}
    const value=await response.json().catch(()=>null);
    if(!response.ok)throw Object.assign(new Error(value?.error||'Не удалось выполнить действие'),{status:response.status,code:value?.code,currentVersion:value?.currentVersion,uncertain:Boolean(body)&&response.status>=500});
    if(!value||!Number.isInteger(value.version)||!Array.isArray(value.collections)||!Array.isArray(value.plan)||!Array.isArray(value.groceries?.items))throw Object.assign(new Error('Сервер вернул неполный ответ. Повтори запрос.'),{uncertain:Boolean(body)});
    return value;
  }
  function applyWorkspace(value){if(!ui.workspace||value.version>=ui.workspace.version)ui.workspace=value;ui.workspaceError='';}
  function redrawWorkspace(){if(!root.classList.contains('review-shell')||ui.loadingMenu?.isConnected)return;({collection:recipesPage,'meal-plan':planner,groceries,discover})[ui.section]?.();}
  async function ensureWorkspace(force=false){
    if(ui.workspaceLoading){if(!force)return ui.workspaceLoading;await ui.workspaceLoading.catch(()=>{});return ensureWorkspace(true);}
    if(ui.workspace&&!force)return ui.workspace;
    ui.workspaceLoading=(async()=>{try{const value=await workspaceRequest();applyWorkspace(value);return value;}catch(error){ui.workspaceError=error.message;throw error;}finally{ui.workspaceLoading=null;redrawWorkspace();}})();
    return ui.workspaceLoading;
  }
  function workspaceNotice(){
    if(ui.uncertain)return `<div class="r-workspace-notice" role="status">Сохранение пока не подтверждено. Повтори запрос: действие не добавится дважды.<button type="button" data-review="retry-workspace-operation" ${ui.saving?'disabled':''}>Повторить сохранение</button></div>`;
    if(ui.workspaceError)return `<div class="r-workspace-notice" role="alert">${esc(ui.workspaceError)}${ui.workspace?' Показаны последние загруженные данные.':''}<button type="button" data-review="reload-workspace">Попробовать ещё раз</button></div>`;
    return '';
  }
  function workspaceStarted(){if(!ui.workspace&&!ui.workspaceLoading&&!ui.workspaceError)void ensureWorkspace().catch(()=>{});observeWorkspace();}
  function applyGroceryCheck(itemId){
    // Saving is asynchronous. Keep the current viewport, including any scrolling
    // or navigation that happened after the tap.
    if(ui.section!=='groceries'||!root.classList.contains('review-shell'))return true;
    const item=ui.workspace.groceries.items.find(row=>row.id===itemId);
    if(!item||!GroceriesReference.updateCheck(root,item))return false;
    // The embedded list can have its own quantities for mixed recipe sources.
    const extra=ui.menuExtras?.items.find(row=>row.id===itemId);
    if(extra)extra.checked=item.checked;
    return true;
  }
  async function mutate(flow,fields){
    if(ui.saving)throw new Error('Дождись завершения предыдущего действия.');
    if(ui.uncertain&&ui.uncertain.id!==flow.id)throw new Error('Сначала повтори неподтверждённое сохранение.');
    if(!ui.workspace)await ensureWorkspace();
    if(!flow.payload)flow.payload={operationId:flow.id,expectedVersion:ui.workspace.version,action:flow.action,...fields};
    if(flow.started===null){flow.started=performance.now();flow.startedWall=Date.now();actionEvent(flow,'started');}
    let redraw=true;
    ui.saving=true;root.setAttribute('aria-busy','true');
    try{
      let result;
      try{result=await workspaceRequest(flow.payload);}
      catch(error){
        if(error.status!==402||error.code!=='CATALOG_ACCESS')throw error;
        const offer=await api('/api/billing/offer');
        if(!offer.active&&!await catalogAccessDialog(offer,flow.id,flow.startedWall,true)){
          throw Object.assign(new Error('Рецепт не добавлен.'),{cancelled:true});
        }
        // Repeat the exact operation, including its idempotency key and workspace version.
        result=await workspaceRequest(flow.payload);
      }
      const singleCheck=flow.action==='groceries.setChecked'&&!ui.uncertain&&!ui.workspaceError&&!result.operation?.replayed;
      applyWorkspace(result);ui.uncertain=null;flow.done=true;
      if(singleCheck&&ui.workspace===result)redraw=!applyGroceryCheck(flow.payload.itemId);
      if(flow.action==='collections.archiveRecipe'){
        const id=flow.payload.recipeId;
        state.recipes=state.recipes.filter(recipe=>recipe.id!==id);
        if(new URLSearchParams(location.search).get('recipe')===id)closeDetailRoute();
      }
      requestAnimationFrame(()=>actionEvent(flow,'success'));return result;
    }catch(error){
      actionEvent(flow,error.cancelled?'cancelled':'error');
      if(error.uncertain){ui.uncertain=flow;error.message='Связь прервалась. Сохранение могло пройти. Нажми «Повторить сохранение», чтобы получить результат без дубля.';}
      else {flow.payload=null;flow.failed=true;if(error.status===409){flow.conflict=true;await ensureWorkspace(true).catch(()=>{});error.message=error.code==='PLAN_SLOT_OCCUPIED'?'В одном из выбранных дней уже появилось блюдо. Закрой форму и составь план заново по обновлённым данным.':'Данные изменились на другом устройстве. Мы загрузили свежую версию. Закрой форму и открой её заново, чтобы проверить изменения.';}}
      throw error;
    }finally{ui.saving=false;root.setAttribute('aria-busy','false');if(redraw)redrawWorkspace();}
  }
  async function canEdit(){
    if(ui.saving){toast('Сохраняем изменения…');return false;}
    if(ui.uncertain){toast('Сначала нажми «Повторить сохранение».');return false;}
    try{await ensureWorkspace();return true;}catch(error){toast(error.message);return false;}
  }
  function formDialog({title:heading,body,action,submit='Сохранить',read,after}){
    ui.dialog?.close();
    const dialog=document.createElement('dialog');dialog.className='r-review-dialog r-workspace-dialog';dialog.dataset.wsDialog=action;
    const id='ws-title-'+crypto.randomUUID();dialog.setAttribute('aria-labelledby',id);
    dialog.innerHTML=`<form data-ws-form><div class="r-dialog-head"><h2 id="${id}">${esc(heading)}</h2><button type="button" class="r-dialog-close" data-ws-close aria-label="Закрыть">${ico('plus')}</button></div><div class="r-dialog-body">${body}</div><p class="r-form-error" data-ws-error role="alert" tabindex="-1" hidden></p><div class="r-dialog-footer"><button type="button" class="r-secondary" data-ws-close>Отмена</button><button type="submit" data-ws-submit>${esc(submit)}</button></div></form>`;
    let flow=flowFor(action),busy=false;const opener=document.activeElement,cardReturn=ui.cardReturn;ui.dialog=dialog;document.body.append(dialog);
    const form=dialog.querySelector('form'),errorBox=dialog.querySelector('[data-ws-error]'),submitButton=dialog.querySelector('[data-ws-submit]');
    const lock=locked=>{for(const input of form.querySelectorAll('input,select,textarea'))input.disabled=locked||input.dataset.wsFixed==='true';};
    dialog.querySelectorAll('[data-ws-close]').forEach(button=>button.onclick=()=>{if(!busy)dialog.close();});
    dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
    dialog.addEventListener('close',()=>{if(!flow.done&&ui.uncertain?.id!==flow.id)actionEvent(flow,'cancelled');dialog.remove();if(ui.dialog===dialog)ui.dialog=null;if(opener?.isConnected)opener.focus({preventScroll:true});observeWorkspace();},{once:true});
    form.onsubmit=async event=>{
      event.preventDefault();if(busy||flow.conflict)return;
      if(flow.failed){flow=flowFor(action);flow.failed=false;}
      let fields;try{fields=flow.payload?null:read(form);}catch(error){errorBox.textContent=error.message;errorBox.hidden=false;errorBox.focus();return;}
      busy=true;form.setAttribute('aria-busy','true');submitButton.disabled=true;submitButton.textContent=flow.payload?'Повторяем…':'Сохраняем…';errorBox.hidden=true;lock(true);
      try{flow.inlineConfirmation=Boolean(cardReturn);await mutate(flow,fields);if(cardReturn)cardReturn.savedFlow=flow;dialog.close();after?.();}
      catch(error){errorBox.textContent=error.message;errorBox.hidden=false;errorBox.focus();}
      finally{busy=false;form.setAttribute('aria-busy','false');submitButton.disabled=Boolean(flow.conflict);submitButton.textContent=flow.conflict?'Открой форму заново':ui.uncertain?.id===flow.id?'Повторить сохранение':submit;lock(Boolean(flow.conflict)||ui.uncertain?.id===flow.id);}
    };
    dialog.showModal();dialog.querySelector(action==='collections.archiveRecipe'?'.r-dialog-footer [data-ws-close]':'input:not(:disabled),select:not(:disabled),[data-ws-submit]')?.focus();
    return dialog;
  }
  function choiceDialog(heading,items){
    ui.dialog?.close();const dialog=document.createElement('dialog');dialog.className='r-review-dialog r-workspace-dialog';dialog.dataset.wsDialog='choices';const titleId='ws-choice-'+crypto.randomUUID();dialog.setAttribute('aria-labelledby',titleId);
    dialog.innerHTML=`<div class="r-dialog-head"><h2 id="${titleId}">${esc(heading)}</h2><button type="button" class="r-dialog-close" data-ws-close aria-label="Закрыть">${ico('plus')}</button></div><div class="r-choice-list">${items.map((item,index)=>`<button type="button" data-ws-choice="${index}" ${item.disabled?'disabled':''}>${esc(item.label)}</button>`).join('')}</div>`;
    const opener=document.activeElement;ui.dialog=dialog;document.body.append(dialog);
    dialog.querySelector('[data-ws-close]').onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>{dialog.remove();if(ui.dialog===dialog)ui.dialog=null;if(opener?.isConnected)opener.focus({preventScroll:true});observeWorkspace();},{once:true});
    dialog.querySelectorAll('[data-ws-choice]').forEach(button=>button.onclick=()=>{const item=items[Number(button.dataset.wsChoice)];dialog.close();item.run();});
    dialog.showModal();return dialog;
  }
  function choosePlanRecipe(date=null){return planForm(null,null,{date});}
  function catalogPicker(destination='plan'){
    ui.dialog?.close();
    const multiple=destination==='auto',dialog=document.createElement('dialog');
    dialog.className='r-review-dialog r-workspace-dialog r-catalog-picker';dialog.dataset.wsDialog='catalog-picker';
    dialog.setAttribute('aria-label',multiple?'Выбрать рецепты для меню':'Выбрать рецепт');
    dialog.innerHTML=`<div class="r-dialog-head"><h2>${multiple?'Рецепты для меню':'Выбери рецепт'}</h2><button type="button" class="r-dialog-close" data-picker-close aria-label="Закрыть">${ico('plus')}</button></div><p class="r-field-hint">${multiple?'Выбери несколько блюд. Затем проверь дни и порции в меню.':'Сохрани блюдо из каталога, затем выбери дату или количество порций.'}</p><form data-picker-search><label class="r-field-label" for="ws-catalog-query">Поиск по каталогу</label><div class="r-picker-search"><input id="ws-catalog-query" type="search" maxlength="160" placeholder="Блюдо или продукт"><button type="submit">Найти</button></div></form><div data-picker-results aria-live="polite"></div><div class="r-picker-pages"><button type="button" data-picker-prev>Назад</button><span data-picker-page></span><button type="button" data-picker-next>Далее</button></div><div data-picker-saved aria-live="polite"></div><p class="r-form-error" data-picker-error role="alert" hidden></p><div class="r-dialog-footer"><button type="button" data-picker-save disabled>Сохранить рецепт</button></div>`;
    const selected=new Map(),flows=new Map(),initial=flowFor('collections.saveCatalog');initial.inlineConfirmation=true;
    let busy=false,page=1,pages=1,query='',revision=0,loaded=false,complete=false;
    const results=dialog.querySelector('[data-picker-results]'),errorBox=dialog.querySelector('[data-picker-error]'),save=dialog.querySelector('[data-picker-save]'),saved=dialog.querySelector('[data-picker-saved]');
    const continuation=destination==='auto'?'Составить меню':destination==='groceries'?'Добавить продукты':'Добавить в меню';
    const update=()=>{save.disabled=busy||!selected.size;save.textContent=complete?continuation:busy?'Сохраняем…':ui.uncertain&&[...flows.values()].some(flow=>flow.id===ui.uncertain.id)?'Повторить сохранение':multiple?`Сохранить выбранные (${selected.size})`:'Сохранить рецепт';dialog.querySelector('[data-picker-prev]').disabled=busy||page<=1;dialog.querySelector('[data-picker-next]').disabled=busy||page>=pages;};
    const search=async()=>{const rev=++revision;loaded=false;results.textContent='Загружаем рецепты…';errorBox.hidden=true;const flow=crypto.randomUUID();RecipeAnalytics?.event('step_submit','other',{flowId:flow});RecipeAnalytics?.requestStarted(flow,'other');try{const data=await api('/api/catalog?'+new URLSearchParams({q:query,page:String(page)}),{signal:AbortSignal.timeout(12000)});if(rev!==revision||!dialog.open)return;page=data.page;pages=data.pages;loaded=true;
      results.innerHTML=data.recipes.map(recipe=>`<label class="r-picker-recipe"><input type="${multiple?'checkbox':'radio'}" name="catalogRecipe" value="${esc(recipe.id)}" ${selected.has(recipe.id)?'checked':''}><img src="${safeImage(recipe.image)}" alt="" loading="lazy"><span><strong>${esc(recipe.title)}</strong><small>${recipe.minutes} мин · ${num(recipe.servings,['порция','порции','порций'])}</small></span></label>`).join('')||'<p class="r-field-hint">Ничего не найдено. Попробуй другое название или продукт.</p>';
      results.querySelectorAll('input').forEach(input=>input.onchange=()=>{if(busy||complete)return;if(!multiple)selected.clear();if(input.checked)selected.set(input.value,data.recipes.find(recipe=>recipe.id===input.value));else selected.delete(input.value);update();});dialog.querySelector('[data-picker-page]').textContent=`${page} из ${pages}`;update();RecipeAnalytics?.requestVisible(results,flow,false,'full');
    }catch(error){if(rev===revision&&dialog.open){results.textContent='';errorBox.textContent='Не удалось загрузить каталог. Нажми «Найти», чтобы повторить.';errorBox.hidden=false;update();}}};
    dialog.querySelector('[data-picker-search]').onsubmit=event=>{event.preventDefault();if(busy||complete)return;query=dialog.querySelector('#ws-catalog-query').value.trim();page=1;void search();};
    for(const [selector,delta] of [['[data-picker-prev]',-1],['[data-picker-next]',1]])dialog.querySelector(selector).onclick=()=>{if(!busy&&!complete){page+=delta;void search();}};
    const close=()=>{if(!busy)dialog.close();};dialog.querySelector('[data-picker-close]').onclick=close;dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
    dialog.addEventListener('close',()=>{revision++;if(!initial.done&&!initial.started)actionEvent(initial,'cancelled');for(const flow of flows.values())if(!flow.done&&ui.uncertain?.id!==flow.id)actionEvent(flow,'cancelled');dialog.remove();if(ui.dialog===dialog)ui.dialog=null;observeWorkspace();},{once:true});
    save.onclick=async()=>{
      if(busy||!selected.size)return;
      if(complete){const ids=[...flows.values()].map(flow=>flow.savedRecipeId);dialog.close();if(destination==='auto')autoPlan();else if(destination==='groceries')groceriesFromRecipe(ids[0]);else planForm(null,ids[0]);return;}
      busy=true;update();errorBox.hidden=true;dialog.querySelectorAll('input,form button,.r-picker-pages button').forEach(el=>el.disabled=true);
      try{for(const [catalogId,recipe] of selected){let flow=flows.get(catalogId);if(!flow){flow=flows.size?flowFor('collections.saveCatalog'):initial;flow.inlineConfirmation=true;flows.set(catalogId,flow);}if(flow.done)continue;if(flow.failed){flow=flowFor('collections.saveCatalog');flow.inlineConfirmation=true;flows.set(catalogId,flow);}const result=await mutate(flow,{catalogId});flow.savedRecipeId=result.operation.result.recipeId;const confirmation=document.createElement('p');confirmation.className='r-picker-confirmation';confirmation.textContent='Сохранено: '+recipe.title;saved.append(confirmation);RecipeAnalytics?.observe(confirmation,'workspace_action','collection',{feature:'collections',action:'collections.saveCatalog',outcome:'success',flowId:flow.id,_started:flow.startedWall});}
        await refresh();redrawWorkspace();complete=true;dialog.querySelector('[data-picker-search]').hidden=true;results.hidden=true;dialog.querySelector('.r-picker-pages').hidden=true;saved.scrollIntoView({block:'nearest'});
      }catch(error){errorBox.textContent=error.message;errorBox.hidden=false;errorBox.scrollIntoView({block:'nearest'});if([...flows.values()].some(flow=>flow.done))await refresh().then(redrawWorkspace).catch(()=>{});}finally{busy=false;update();if(!ui.uncertain&&!flows.size)dialog.querySelectorAll('input,form button').forEach(el=>el.disabled=false);}
    };
    ui.dialog=dialog;document.body.append(dialog);dialog.showModal();void search();return dialog;
  }
  async function saveCatalogHere(catalogId,trigger){
    if(!await canEdit())return;
    const flow=flowFor('collections.saveCatalog');flow.chatRef=ui.chatFlow;if(trigger)trigger.disabled=true;
    try{await mutate(flow,{catalogId});await refresh();closeOverlay();redrawWorkspace();actionEvent(flow,'success');}
    catch(error){toast(error.message);}finally{if(trigger?.isConnected)trigger.disabled=false;}
  }
  function servingInput(recipe,servings=null){const baseCount=validServings(recipe?.servings);return `<label class="r-field-label" for="ws-servings">Порции</label><input id="ws-servings" name="servings" type="number" min="1" max="100" step="1" value="${baseCount?(validServings(servings)||baseCount):''}" ${baseCount?'required':'disabled data-ws-fixed="true"'}><p class="r-field-hint" data-ws-servings-hint>${baseCount?'Количество ингредиентов будет пересчитано для списка покупок.':'Порции в рецепте не указаны. Используем исходные количества без пересчёта.'}</p>`;}
  function bindRecipeServings(dialog){const picker=dialog.querySelector('[name=recipeId]'),input=dialog.querySelector('[name=servings]'),hint=dialog.querySelector('[data-ws-servings-hint]');picker?.addEventListener('change',()=>{const amount=validServings(recipeById(picker.value)?.servings);input.value=amount||'';input.disabled=!amount;input.required=Boolean(amount);input.dataset.wsFixed=amount?'false':'true';hint.textContent=amount?'Количество ингредиентов будет пересчитано для списка покупок.':'Порции в рецепте не указаны. Используем исходные количества без пересчёта.';});}
  function readServings(form){const field=form.querySelector('[name=servings]');return field?.dataset.wsFixed==='true'?null:(field?.value?Number(field.value):null);}
  function recipeChecklist(selected=[]){const set=new Set(selected);return `<div class="r-recipe-checklist">${readyRecipes().map(recipe=>`<label class="r-check-row"><input type="checkbox" name="recipeIds" value="${esc(recipe.id)}" ${set.has(recipe.id)?'checked':''}><span>${esc(recipe.title)}</span></label>`).join('')||'<p class="r-field-hint">Пока нет готовых рецептов. Их можно добавить позже.</p>'}</div>`;}
  function collectionForm(book=null,selectedRecipeIds=[]){return formDialog({title:book?'Переименовать подборку':'Новая подборка',action:book?'collections.rename':'collections.create',body:`<label class="r-field-label" for="ws-collection-name">Название</label><input id="ws-collection-name" name="name" maxlength="80" required value="${esc(book?.name||'')}" placeholder="Например, быстрые ужины">${book?'':`<p class="r-field-label">Добавить рецепты</p>${recipeChecklist(selectedRecipeIds)}`}`,read:form=>({...(book?{collectionId:book.id}:{}),name:form.querySelector('[name=name]').value.trim(),...(!book?{recipeIds:[...form.querySelectorAll('[name=recipeIds]:checked')].map(input=>input.value)}:{})}),after:()=>recipesPage()});}
  function confirmCollectionDeletion(book){
    formDialog({title:'Удалить подборку?',action:'collections.delete',submit:'Удалить подборку',body:`<p>Подборка «${esc(book.name)}» будет удалена. Сами рецепты останутся в коллекции.</p>`,read:()=>({collectionId:book.id}),after:()=>{ui.book=null;recipesPage();}});
  }
  function manageCollection(book){choiceDialog(book.name,[{label:'Переименовать',run:()=>collectionForm(book)},{label:'Выбрать рецепты',run:()=>formDialog({title:'Рецепты в подборке',action:'collections.setRecipes',body:recipeChecklist(book.recipeIds),read:form=>({collectionId:book.id,recipeIds:[...form.querySelectorAll('[name=recipeIds]:checked')].map(input=>input.value)})})},{label:'Удалить подборку',run:()=>confirmCollectionDeletion(book)}]);}
  function recipeMemberships(recipe){
    if(!ui.workspace.collections.length){collectionForm(null,[recipe.id]);return;}
    choiceDialog('Добавить в подборку',ui.workspace.collections.map(book=>({label:`${book.name}${book.recipeIds.includes(recipe.id)?' — уже добавлен':''}`,run:()=>formDialog({title:book.name,action:'collections.setRecipes',submit:book.recipeIds.includes(recipe.id)?'Убрать из подборки':'Добавить в подборку',body:`<p>${esc(recipe.title)}</p><p class="r-field-hint">Рецепт может находиться в нескольких подборках.</p>`,read:()=>({collectionId:book.id,recipeIds:book.recipeIds.includes(recipe.id)?book.recipeIds.filter(id=>id!==recipe.id):[...book.recipeIds,recipe.id]})})})));
  }
  function planForm(entry=null,selected=null,options={}){
    ui.dialog?.close();const recipe=recipeById(selected||entry?.recipeId)||entry?.recipe||null;
    const selectedDate=options.date||entry?.date||(ui.week===0?localDate():dateKey(dayList()[0]));
    let flow=flowFor(entry?'plan.update':'plan.add'),catalogFlow=null,catalogVisit=null;
    const cardReturn=ui.cardReturn;
    const failure=error=>{error.locked=Boolean(flow.conflict||catalogFlow?.conflict);error.uncertain=Boolean(ui.uncertain&&(ui.uncertain.id===flow.id||ui.uncertain.id===catalogFlow?.id));return error;};
    const dialog=MealPlanEditor.open({entry,selectedRecipe:recipe,date:selectedDate,meal:entry?.meal??null,servings:options.servings??entry?.servings??recipe?.servings,mode:options.mode,
      recipes:readyRecipes,collections:()=>ui.workspace?.collections||[],imageUrl:r=>r.thumbnailUrl||r.image||'',
      onSave:async fields=>{try{if(flow.failed)flow=flowFor(entry?'plan.update':'plan.add');flow.inlineConfirmation=Boolean(cardReturn);await mutate(flow,{...(entry?{entryId:entry.id}:{}),...fields});if(cardReturn)cardReturn.savedFlow=flow;else if(ui.section==='meal-plan'){const monday=new Date(dayList()[0]);monday.setUTCDate(monday.getUTCDate()-ui.week*7);ui.week=Math.floor((new Date(fields.date+'T00:00:00Z')-monday)/(7*86400000));planner();}}catch(error){throw failure(error);}},
      loadCatalog:async(query,page)=>{catalogVisit=crypto.randomUUID();RecipeAnalytics?.event('step_submit','other',{flowId:catalogVisit});RecipeAnalytics?.requestStarted(catalogVisit,'other');return api('/api/catalog?'+new URLSearchParams({q:query,page:String(page)}),{signal:AbortSignal.timeout(12000)});},
      catalogVisible:element=>{if(element&&catalogVisit)RecipeAnalytics?.requestVisible(element,catalogVisit,false,'full');},
      onSaveCatalog:async catalogId=>{try{if(!catalogFlow||catalogFlow.failed||catalogFlow.catalogId!==catalogId){catalogFlow=flowFor('collections.saveCatalog');catalogFlow.catalogId=catalogId;}catalogFlow.inlineConfirmation=true;if(!catalogFlow.done){const result=await mutate(catalogFlow,{catalogId});catalogFlow.savedRecipeId=result.operation.result.recipeId;}await refresh();const saved=recipeById(catalogFlow.savedRecipeId);if(!saved)throw new Error('Рецепт сохранён, но список ещё не обновился. Повтори загрузку.');return saved;}catch(error){if(catalogFlow?.done)error.uncertain=true;else failure(error);throw error;}},
      catalogSavedVisible:element=>{if(element&&catalogFlow?.done)RecipeAnalytics?.observe(element,'workspace_action','collection',{feature:'collections',action:'collections.saveCatalog',outcome:'success',flowId:catalogFlow.id,_started:catalogFlow.startedWall});},
      onClose:()=>{for(const item of [flow,catalogFlow])if(item&&!item.done&&ui.uncertain?.id!==item.id)actionEvent(item,'cancelled');if(ui.dialog===dialog)ui.dialog=null;observeWorkspace();}
    });ui.dialog=dialog;return dialog;
  }
  function plannedEntries(){const dates=new Set(dayList().map(dateKey));return ui.workspace?.plan.filter(entry=>dates.has(entry.date))||[];}
  function autoPlan(visit = null) {
    ui.dialog?.close();
    const weekStart = dateKey(dayList()[0]);
    let flow = null;
    const dialog = SmartWeek.open({
      weekStart, today:localDate(), servingsLabel:n=>num(n,['порция','порции','порций']), countLabel:n=>num(n,['ужин','ужина','ужинов']),
      start:workspaceInteraction,
      finish:(flow,outcome,element)=>{
        workspaceInteractionEvent(flow,outcome,element);
        if(visit && flow.kind==='smart_plan_preview') {
          if(outcome==='visible') welcomeEvent(visit,'shown',element.closest('dialog').querySelector('h2'));
          if(outcome==='error' || outcome==='cancelled') welcomeEvent(visit,outcome);
        }
      },
      load:async signal=>{
        let response;
        try {
          response = await fetch('/api/workspace/smart-plan-preview', {
            method:'POST', headers:{authorization:window.RecipePlatform?.authHeader() || `tma ${tg?.initData || ''}`, 'content-type':'application/json'},
            body:JSON.stringify({weekStart}), signal, cache:'no-store'
          });
        } catch (error) {
          if (signal.aborted) throw new Error('Время ожидания истекло. Попробуй подобрать ещё раз.');
          throw new Error('Не удалось загрузить рецепты. Проверь подключение и повтори.');
        }
        const data = await response.json().catch(()=>null);
        if (!response.ok) throw new Error(data?.error || 'Не удалось подобрать блюда. Повтори попытку.');
        if(oneMenu() && calendar().ready && weekStart===dateKey(dayList()[0])){
          const dinners=calendar().dinners;
          for(const [i,day] of data.days.entries())if(dinners[i]&&!day.occupied){day.occupied=true;day.existingTitle=dinners[i];}
        }
        return data;
      },
      ready:()=>{ if (!flow || flow.failed) flow = flowFor('plan.apply'); },
      save:async (entries,version)=>{
        if (!flow || flow.failed) flow = flowFor('plan.apply');
        if (!flow.payload) flow.payload = {action:flow.action, operationId:flow.id, expectedVersion:version, smartWeek:weekStart, entries};
        flow.inlineConfirmation = true;
        await mutate(flow,null);
        welcomeEvent(visit,'result');
        if (entries.some(entry=>entry.catalogId)) void refresh().then(redrawWorkspace).catch(()=>{});
      },
      savedVisible:element=>window.RecipeAnalytics?.observe(element,'workspace_action','other',{
        feature:flow.feature,action:flow.action,outcome:'success',flowId:flow.id,_started:flow.startedWall
      }),
      shopping:()=>groceriesFromPlan(),
      closed:()=>{
        if (flow && !flow.done && !flow.failed && ui.uncertain?.id !== flow.id) actionEvent(flow,'cancelled');
        if (ui.uncertain?.id === flow?.id && flow) flow.inlineConfirmation = false;
        if (ui.dialog === dialog) ui.dialog = null;
        observeWorkspace();
      }
    });
    ui.dialog = dialog;
    return dialog;
  }
  function manualGrocery(item=null){
    const dialog=formDialog({title:item?'Изменить продукт':'Добавить продукт',action:item?'groceries.updateManual':'groceries.addManual',body:'<label class="r-field-label" for="ws-item-name">Продукт</label><input id="ws-item-name" name="name" required maxlength="120" value="'+esc(item?.name||'')+'" placeholder="Например, молоко"><div class="r-field-pair"><div><label class="r-field-label" for="ws-item-quantity">Количество</label><input id="ws-item-quantity" name="quantity" type="number" min="0.01" max="100000" step="any" value="'+(item?.quantity??'')+'" placeholder="Не обязательно"></div><div><label class="r-field-label" for="ws-item-unit">Единица</label><input id="ws-item-unit" name="unit" maxlength="30" value="'+esc(item?.unit||'')+'" placeholder="л, г, шт."></div></div><label class="r-field-label" for="ws-item-note">Количество словами, если нет числа</label><input id="ws-item-note" name="amountText" maxlength="100" value="'+esc(item?.amountText||'')+'" placeholder="Например, одна упаковка" '+(item?.quantity!=null?'disabled data-ws-fixed="true"':'')+'>',read:form=>{const numeric=form.querySelector('[name=quantity]').value;return {...(item?{itemId:item.id}:{}),name:form.querySelector('[name=name]').value.trim(),quantity:numeric?Number(numeric):null,unit:form.querySelector('[name=unit]').value.trim(),amountText:numeric?'':form.querySelector('[name=amountText]').value.trim()};}});
    dialog.querySelector('[name=quantity]').oninput=event=>{const text=dialog.querySelector('[name=amountText]');text.disabled=Boolean(event.target.value);text.dataset.wsFixed=text.disabled?'true':'false';};
  }
  function showGroceryResult(){ui.navigation=null;setRoute({view:'groceries'});groceries();resetPageScroll();}
  function workspaceInteraction(kind){const flow={kind,id:crypto.randomUUID(),started:Date.now(),pending:true};workspaceInteractionEvent(flow,'started');return flow;}
  function workspaceInteractionEvent(flow,outcome,element=null){
    if(!flow)return;const detail={kind:flow.kind,outcome,flowId:flow.id};
    if(outcome!=='started')flow.pending=false;
    if(element)RecipeAnalytics?.observe(element,'workspace_interaction','other',{...detail,_started:flow.started});
    else RecipeAnalytics?.event('workspace_interaction','other',{...detail,durationMs:Math.min(86400000,Math.max(0,Date.now()-flow.started))});
  }
  function groceryEditor({entries,recipeId=null,servings,skipChoose=false}){
    ui.dialog?.close();const action=recipeId?'groceries.fromRecipe':'groceries.fromPlan',cardReturn=ui.cardReturn;
    let flow=flowFor(action),previewVersion=null,previewVisit=null,controller=null,closed=false;
    const dialog=GroceriesEditor.open({entries,skipChoose,
      loadIngredients:async entryIds=>{
        if(previewVisit?.pending)workspaceInteractionEvent(previewVisit,'cancelled');
        controller?.abort();controller=new AbortController();const current=controller;
        const timer=setTimeout(()=>current.abort(),15000),visit=workspaceInteraction('groceries_preview');previewVisit=visit;
        try{
          const response=await fetch('/api/workspace/groceries-preview',{method:'POST',headers:{authorization:window.RecipePlatform?.authHeader()||`tma ${tg?.initData||''}`,'content-type':'application/json'},body:JSON.stringify(recipeId?{recipeId,...(servings!==undefined?{servings}:{})}:{entryIds}),signal:current.signal,cache:'no-store'});
          const value=await response.json().catch(()=>({}));
          if(!response.ok)throw Object.assign(new Error(value.error||'Не удалось загрузить ингредиенты.'),{status:response.status,code:value.code});
          if(!Number.isSafeInteger(value.version)||!Array.isArray(value.entries))throw new Error('Не удалось прочитать ингредиенты. Повтори загрузку.');
          if(current===controller&&!closed)previewVersion=value.version;
          return value;
        }catch(error){if(!closed&&current===controller){workspaceInteractionEvent(visit,'error');RecipeAnalytics?.event('client_error','other',{flowId:visit.id,code:error.status===401?'auth':error.status?'http':error.name==='AbortError'?'timeout':'network'});}throw error;}
        finally{clearTimeout(timer);}
      },
      onIngredientsVisible:element=>{if(element&&previewVisit?.pending&&!closed)workspaceInteractionEvent(previewVisit,'visible',element);},
      onSave:async selection=>{
        try{
          if(flow.failed)flow=flowFor(action);
          const chosen=selection.selections[0],fields=recipeId?{recipeId,servings:chosen.servings,ingredientKeys:chosen.ingredientKeys,recipeRevision:chosen.recipeRevision}:selection;
          if(!flow.payload)flow.payload={operationId:flow.id,expectedVersion:previewVersion,action,...fields};
          flow.inlineConfirmation=Boolean(cardReturn);flow.groceryCompletion=true;
          await mutate(flow,null);
          if(cardReturn)cardReturn.savedFlow=flow;else showGroceryResult();
        }catch(error){if(error.code==='WORKSPACE_LIMIT')error.message='Список слишком большой. Выбери меньше блюд или убери ненужные рецепты из покупок.';error.locked=Boolean(flow.conflict);error.uncertain=ui.uncertain?.id===flow.id;throw error;}
      },
      onClose:()=>{closed=true;controller?.abort();if(previewVisit?.pending)workspaceInteractionEvent(previewVisit,'cancelled');if(!flow.done&&ui.uncertain?.id!==flow.id)actionEvent(flow,'cancelled');if(ui.dialog===dialog)ui.dialog=null;observeWorkspace();}
    });ui.dialog=dialog;return dialog;
  }
  function groceriesFromRecipe(selected=null,options={}){
    const recipes=readyRecipes();if(!recipes.length)return catalogPicker('groceries');
    if(!selected)return choiceDialog('Выбери рецепт',recipes.map(recipe=>({label:recipe.title,run:()=>groceriesFromRecipe(recipe.id)})));
    const recipe=recipes.find(recipe=>recipe.id===selected);if(!recipe){toast('Рецепт недоступен. Обнови коллекцию.');return;}
    return groceryEditor({entries:[{id:null,recipeId:recipe.id,recipe,recipeAvailable:true}],recipeId:recipe.id,servings:options.servings,skipChoose:true});
  }
  function groceriesFromPlan(selectedIds=null){
    if(oneMenu()&&!selectedIds){
      ui.dialog?.close();setRoute({view:'groceries'});void render();resetPageScroll();return;
    }
    const entries=(selectedIds?ui.workspace.plan.filter(entry=>selectedIds.includes(entry.id)):plannedEntries()).filter(entry=>entry.kind!=='note');
    if(!entries.length){choiceDialog('Сначала выбери блюдо',[{label:'Добавить блюдо в меню',run:()=>{setRoute({view:'meal-plan'});planner();choosePlanRecipe();}},{label:'Добавить продукты из каталога',run:()=>catalogPicker('groceries')}]);return;}
    return groceryEditor({entries,skipChoose:Boolean(selectedIds)});
  }
  function shoppingChoices(){choiceDialog('Добавить продукты',[{label:'Ввести вручную',run:()=>manualGrocery()},{label:'Из сохранённого рецепта',run:()=>groceriesFromRecipe()},{label:'Из каталога',run:()=>catalogPicker('groceries')},...(oneMenu()?[{label:'Найти продукт в магазинах',run:()=>lookupProduct()}]:[{label:'Из меню на эту неделю',run:()=>groceriesFromPlan()}])]);}
  function archiveRecipeDialog(recipe){
    return formDialog({title:'Удалить рецепт?',action:'collections.archiveRecipe',submit:'Удалить рецепт',
      body:`<p>«${esc(recipe.title)}» исчезнет из твоей коллекции и всех подборок.</p>`,read:()=>({recipeId:recipe.id})});
  }
  function recipeChoices(recipe){choiceDialog(recipe.title,[
    {label:'Открыть рецепт',run:()=>openRecipe(recipe.id,true)},
    {label:'Подборки рецепта',disabled:recipe.status!=='ready'||recipe.previewOnly===true,run:()=>recipeMemberships(recipe)},
    {label:'Добавить в меню',disabled:recipe.status!=='ready'||recipe.previewOnly===true,run:()=>planForm(null,recipe.id)},
    {label:'Добавить продукты в покупки',disabled:recipe.status!=='ready'||recipe.previewOnly===true,run:()=>groceriesFromRecipe(recipe.id)},
    {label:'Удалить рецепт',run:()=>archiveRecipeDialog(recipe)}
  ]);}
  function removeGrocerySource(source){return formDialog({title:'Убрать продукты блюда?',action:'groceries.removeSource',submit:'Убрать продукты',body:`<p>${esc(source.title)}</p><p class="r-field-hint">Продукты других блюд и ручные записи сохранятся.</p>`,read:()=>({sourceId:source.id})});}
  function sourceChoices(sourceId=null){
    const sources=ui.workspace?.groceries.sources||[];
    if(!sources.length){note('Источники продуктов','Сейчас в списке только продукты, добавленные вручную.');return;}
    if(!sourceId)return choiceDialog('Рецепты в покупках',sources.map(source=>({label:source.title+(source.stale?' — рецепт изменён':'')+(source.excludedCount?' · есть исключённые продукты':''),run:()=>sourceChoices(source.id)})));
    const source=sources.find(item=>item.id===sourceId);if(!source)return;
    return choiceDialog(source.title,[
      {label:source.stale?'Проверить обновлённые ингредиенты':'Изменить ингредиенты и порции',disabled:!source.recipeAvailable,run:()=>source.kind==='plan'?groceriesFromPlan([source.planEntryId]):groceriesFromRecipe(source.recipeId,{servings:source.servings})},
      {label:'Открыть рецепт',disabled:!source.recipeAvailable,run:()=>openRecipe(source.recipeId,true)},
      {label:'Убрать продукты этого блюда',run:()=>removeGrocerySource(source)}
    ]);
  }
  function clearBought(){return formDialog({title:'Убрать купленное?',action:'groceries.clearChecked',submit:'Убрать купленное',body:'<p>Отмеченные продукты исчезнут из списка покупок. Остальные позиции сохранятся.</p>',read:()=>({})});}
  function shoppingMore(){choiceDialog('Список покупок',[
    {label:'Добавить продукты',run:shoppingChoices},
    {label:'Рецепты в покупках',disabled:!ui.workspace?.groceries.sources.length,run:()=>sourceChoices()},
    {label:'Убрать купленное',disabled:!ui.workspace?.groceries.items.some(item=>item.checked),run:clearBought}
  ]);}
  function shoppingSort(){choiceDialog('Порядок продуктов',[['aisle','По категориям'],['name','По названию'],['recipe','По рецептам']].map(([mode,label])=>({label,run:()=>{ui.grocerySort=mode;groceries();}})));}
  function groceryShareText() {
    const {items, sources} = oneMenu()&&ui.menuExtras?ui.menuExtras:ui.workspace.groceries;
    const groups = GroceriesReference.groupItems(items, sources, ui.grocerySort || 'aisle');
    const sections = groups.map(group => {
      const lines = group.items.map(item => {
        const comment = item.comment ? ` (${item.comment})` : '';
        const status = item.checked ? ' (куплено)' : '';
        return `${item.name}${comment} — ${GroceriesReference.formatAmount(item)}${status}`;
      });
      if (group.title) lines.unshift(group.title);
      return lines.join('\n');
    });
    return ['Список покупок', ...(oneMenu()&&ui.familyShare?[ui.familyShare]:[]), ...sections].join('\n\n');
  }
  async function shareGroceries(){
    if(!ui.workspace?.groceries.items.length&&!(oneMenu()&&ui.familyShare))return;
    const text=groceryShareText(),flow=workspaceInteraction('groceries_share');
    if(navigator.share){try{await navigator.share({title:'Список покупок',text});workspaceInteractionEvent(flow,'handed_off');return;}catch(error){if(error.name==='AbortError'){workspaceInteractionEvent(flow,'cancelled');return;}}}
    try{await navigator.clipboard.writeText(text);const message='Список скопирован';toast(message);const until=Date.now()+3500;const observe=()=>{if(workspaceToastVisible(message))workspaceInteractionEvent(flow,'copied');else if(Date.now()<until&&toastEl.textContent===message)setTimeout(()=>requestAnimationFrame(observe),50);};requestAnimationFrame(observe);}
    catch{try{const dialog=choiceDialog('Поделиться списком',[]),area=document.createElement('textarea');area.className='field';area.readOnly=true;area.rows=12;area.value=text;area.setAttribute('aria-label','Список для копирования');dialog.querySelector('.r-choice-list').append(area);const hint=document.createElement('p');hint.className='r-field-hint';hint.textContent='Выдели и скопируй список, затем отправь его в нужный чат.';area.after(hint);area.focus();area.select();workspaceInteractionEvent(flow,'manual_copy_shown',area);}catch(error){workspaceInteractionEvent(flow,'error');throw error;}}
  }
  function itemChoices(item){choiceDialog(item.name,[...(item.manual?[{label:'Изменить продукт',run:()=>manualGrocery(item)}]:[]),{label:'Убрать из списка',run:()=>formDialog({title:'Убрать продукт?',action:'groceries.removeItem',submit:'Убрать',body:`<p>${esc(item.name)}</p>${item.manual?'':'<p class="r-field-hint">Продукт будет исключён из текущих источников списка.</p>'}`,read:()=>({itemId:item.id})})}]);}
  const paths={
    bookmark:'<path d="M6 3h12v18l-6-4-6 4z"/>',
    calendar:'<rect x="3" y="5" width="18" height="17" rx="2"/><path d="M7 2v6m10-6v6M3 11h18"/>',
    basket:'<path d="m7 8 3-5m7 5-3-5M2 9h20M4 10l2 10h12l2-10M9 12v5m6-5v5"/>',
    compass:'<circle cx="12" cy="12" r="9"/><path class="r-needle" d="m16 8-2.5 5.5L8 16l2.5-5.5Z"/>',
    user:'<circle cx="12" cy="7" r="4"/><path d="M4 22v-2c0-4 3.5-6 8-6s8 2 8 6v2Z"/>',
    chevron:'<path d="m9 5 7 7-7 7"/>',left:'<path d="m15 5-7 7 7 7"/>',up:'<path d="m7 14 5-5 5 5"/>',down:'<path d="m7 10 5 5 5-5"/>',
    check:'<path d="m5 12 4 4L19 6"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 3"/>',
    book:'<rect x="6" y="3" width="13" height="17" rx="1"/><path d="M9 3v13h7M3 6v17h13"/>',
    search:'<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
    sort:'<path d="M7 3v18m-4-14 4-4 4 4M17 21V3m-4 14 4 4 4-4"/>',
    list:'<path d="M3 4h4v4H3Zm0 8h4v4H3Zm0 8h4v2H3ZM11 5h10M11 13h10M11 21h10"/>',
    grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    plus:'<path d="M12 4v16M4 12h16"/>',
    more:'<circle cx="4" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="20" cy="12" r="1"/>',
    settings:'<path d="M3 5h5m4 0h9M3 12h10m4 0h4M3 19h3m4 0h11"/><rect x="8" y="3" width="4" height="4" rx="1"/><rect x="13" y="10" width="4" height="4" rx="1"/><rect x="6" y="17" width="4" height="4" rx="1"/>',
    magic:'<path d="M7 2v5m10-5v5M3 10h18M12 21H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6m-2 2 1.4 3.6L24 19l-3.6 1.4L19 24l-1.4-3.6L14 19l3.6-1.4Z"/>',
    camera:'<path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="4"/>',
    link:'<path d="m10 14 4-4m-6 2-2 2a3.5 3.5 0 0 0 5 5l3-3m-4-8 3-3a3.5 3.5 0 1 1 5 5l-2 2"/>',
    share:'<path d="M8 8H5v13h14V8h-3M12 15V2m-4 4 4-4 4 4"/>'
  };
  const ico=(n)=>`<svg class="r-icon r-i-${n}" viewBox="0 0 24 24" aria-hidden="true">${paths[n]||paths.plus}</svg>`;
  const num=(n,forms)=>`${n} ${forms[n%100>=11&&n%100<=14?2:n%10===1?0:n%10>=2&&n%10<=4?1:2]}`;
  const button=(action,label,name,cls='r-action',extra='')=>`<button type="button" class="${cls}" data-review="${action}" ${extra}>${name?ico(name):''}<span>${esc(label)}</span>${cls.includes('r-action')?ico('chevron'):''}</button>`;
  function dayList(){const now=new Date(),date=new Date(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()));const weekday=(date.getUTCDay()+6)%7;date.setUTCDate(date.getUTCDate()-weekday+ui.week*7);return Array.from({length:7},(_,i)=>new Date(date.getTime()+i*86400000));}
  const oneMenu=()=>['telegram','max'].includes(state.me?.platform);
  function calendar(){
    return ui.calendar??=window.UnifiedMenu.create({api});
  }
  function showMenuProfile(){
    const account=calendar(), access=account.access, flow=window.FamilyMenuAnalytics?.start('profile');
    const info=access?'Доступ до '+new Date(access.expiresAt).toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'}):account.canPlan?'Тестовый доступ':'Семейный доступ не подключён';
    ui.section='profile';ui.navigation=null;
    setMarkup(title('Профиль')+`<main class="um-profile">
      <div class="um-person">${ico('user')}<div><h2>${esc(state.me.displayName||'Мой профиль')}</h2><p>${state.me.platform==='max'?'MAX':'Telegram'}</p></div></div>
      <h2>Меню на неделю</h2>
      <div class="um-group">
        ${button('menu-edit','Семья и предпочтения','settings')}
        ${account.testQuote?button('menu-test-quote','Проверить расчёт на 4 недели','calendar'):''}
        <p>Магазины, порции, бюджет, техника, исключения и запасы</p>
        <div class="um-access">${ico('calendar')}<span>${info}</span></div>
      </div>
      <h2>Аккаунт</h2><div class="um-group">
        ${state.payment?.available||state.payment?.trial?button('menu-billing',state.payment?.accessSource==='family'?'Семейный доступ и оплата':'Личная подписка и оплата','book'):''}
        ${button('profile','Настройки аккаунта','user')}
        ${button('menu-feedback','Обратная связь','share')}
      </div><div data-menu-sync role="status" hidden></div></main>`);
    account.shown(root.querySelector('.um-person'));
    window.FamilyMenuAnalytics?.visible(flow,root.querySelector('.um-person'));
  }
  function mountWeek(page,requireOrder=false){
    const c=calendar();
    if(!c.ready||!ui.workspace){
      const section=page==='profile'?'profile':page==='groceries'?'groceries':'meal-plan';
      ui.section=section;
      setMarkup('<main class="um-loading" role="status">Загружаем меню…</main>');
      const target=root.querySelector('.um-loading');
      ui.loadingMenu=target;
      return Promise.all([c.ready?null:c.load(),ensureWorkspace()]).then(()=>{
        if(target.isConnected){ui.loadingMenu=null;mountWeek(page,requireOrder);}
      }).catch(()=>{
        if(target.isConnected){
          ui.loadingMenu=null;
          target.innerHTML='Не удалось загрузить меню. <button data-review="retry-menu">Повторить</button>'+menuHelp;
        }
      });
    }
    if(requireOrder&&!c.access){
      ui.section='meal-plan';
      return setMarkup('<main class="um-loading">Не удалось открыть оплаченное меню. Проверь аккаунт и срок доступа.<button data-review="retry-menu">Повторить</button>'+menuHelp+'</main>');
    }
    if(ui.weekChosen)c.offset=ui.week;
    else {ui.week=c.offset;ui.weekChosen=true;}
    if(page==='profile')return showMenuProfile();
    ui.section=page==='groceries'?'groceries':'meal-plan';
    const inOrder=c.access && c.slot>=0 && c.slot<(c.access.payload.bundle?4:1);
    const entries=plannedEntries();
    const plannedIds=new Set(entries.filter(row=>row.kind==='recipe'&&row.recipeAvailable).map(row=>row.id));
    const extraSources=ui.workspace.groceries.sources.filter(s=>!plannedIds.has(s.planEntryId));
    const extras={sources:extraSources,items:ui.workspace.groceries.items.flatMap(item=>{
      if(!item.provenance?.length)return [item];
      const other=item.provenance.filter(p=>!plannedIds.has(p.planEntryId));
      if(!other.length)return [];
      if(other.length===item.provenance.length)return [item];
      return [{...item,provenance:other,quantity:item.quantity===null?null:other.reduce((sum,p)=>sum+(p.quantity||0),0)}];
    })};
    ui.menuExtras=extras;
    const apiOptions={
      library:{recipes:state.recipes,catalog:c.catalog,metadata:ui.workspace.recipeCards||{},entries,dates:dayList().map(dateKey)},
      image:safeImage,lookup:lookupProduct,canPlan:c.canPlan,priceRub:c.priceRub,
      estimate:c.estimate,checkout:c.checkout,pay:c.pay,testQuote:c.testQuote,
      activate:()=>{setRoute({view:'meal-plan'},{replace:true});location.reload();},
      refresh:async()=>{
        const draft=c.estimate;
        await c.refreshPrices().then(sameScope=>{
          if(!main.isConnected)return;
          if(!sameScope)return apiOptions.activate();
          delete draft.report;
          mountWeek(c.testQuote?'estimate':'setup');
        }).catch(()=>toast('Не удалось обновить цены. Попробуй ещё раз.'));
      },
      context:value=>{ui.weekContext=value;},
      openCard:(detail,week)=>showReferenceCard({...detail.recipe},{catalogId:detail.catalogId,week:{...week,servings:detail.n,i:detail.i,j:detail.j}}),
      opening:!root.querySelector('.um[data-page="'+page+'"]'),page,week:c.week,slot:c.slot,trip:ui.trip,settings:c.settings,value:c.value,save:c.save,
      choose:i=>{ui.week+=i-c.slot;ui.trip=0;mountWeek(ui.menuPage);resetPageScroll();},
      count:extras.items.length,additional:extras.items.length>0,cameFromProfile:(page==='setup'||page==='estimate')&&ui.fromProfile,
      share:text=>{ui.familyShare=text;},
      day:date=>MealPlanReference.entriesForDay(entries.filter(row=>row.date===dateKey(date))),
      extra:()=>GroceriesReference.render({...extras,embedded:true,recipesCollapsed:Boolean(ui.groceryCollapsed),sortMode:ui.grocerySort||'aisle'}),
      drawn:(name,trip)=>{
        ui.disposePlanner?.();ui.disposePlanner=null;
        ui.trip=trip;ui.menuPage=name;
        ui.section=name==='groceries'?'groceries':name==='week'?'meal-plan':'menu-detail';
        if(name==='week'){ui.disposePlanner=MealPlanReference.mount(root);ui.fromProfile=false;}
        const here=new URLSearchParams(location.search);
        if(['week','groceries'].includes(name)&&here.get('view')!==ui.section)setRoute({view:ui.section},{replace:true});
        if(name==='week' && !ui.goalWeekVisible && here.get('entry')==='week'){
          ui.goalWeekVisible=true;window.RecipeAnalytics?.observe(root.querySelector('.mp-header h1'),'screen_view','goal_week');
        }
        if(name==='week'||name==='groceries'){
          c.shown(root.querySelector('.fm-header'));
          observeWorkspace();
        }
        try{const native=window.RecipePlatform?.sdk?.BackButton;if(name==='week')native?.hide?.();else native?.show?.();}catch{}
      }
    };
    ui.familyShare='';
    setMarkup(`<main class="fm um" aria-label="Меню и покупки"></main>${workspaceNotice()}<div data-menu-sync role="status" hidden></div>`);
    const main=root.querySelector('.um');
    ui.disposeFamily=window.FamilyMenu.mount(main,{me:state.me,esc,ico,num,prices:c.prices,access:inOrder?c.access:null,unified:apiOptions,
      leave:()=>{setRoute({view:ui.fromProfile?'profile':'meal-plan'},{replace:true});ui.fromProfile=false;void render();}});
  }
  function navigation(){
    const tabs=oneMenu()?[['meal-plan','Меню','calendar'],['collection','Рецепты','bookmark'],['discover','Подобрать','compass'],['profile','Профиль','user']]:[['collection','Рецепты','bookmark'],['meal-plan','Меню','calendar'],['groceries','Покупки','basket'],['discover','Подобрать','compass']];
    const active=oneMenu()&&['groceries','menu-detail'].includes(ui.section)?'meal-plan':ui.section;
    return `<nav class="r-nav" aria-label="Разделы приложения">${tabs.map(([v,t,i])=>`<button type="button" data-review-view="${v}" aria-current="${active===v?'page':'false'}">${ico(i)}<span>${t}</span></button>`).join('')}</nav>`;
  }
  function setMarkup(content,step='other'){ui.disposeFamily?.();ui.disposeFamily=null;ui.disposePlanner?.();ui.disposePlanner=null;root.classList.add('review-shell');root.dataset.analyticsStep=step;root.innerHTML=content+navigation();window.__miniRendered=true;
    const query=new URLSearchParams(location.search);
    if(ui.welcome && ui.welcome.view===ui.section && query.get('entry')===ui.welcome.entry){
      root.querySelector('main')?.insertAdjacentHTML('beforebegin','<button type="button" class="r-plain r-welcome-change" data-review="welcome-change">Выбрать другую задачу</button>');
    }
    if(query.get('entry')==='welcome' && query.get('view')===ui.section && ['collection','discover'].includes(ui.section)){
      try{window.RecipeAnalytics?.observe(root.querySelector('header')||root.querySelector('main'),'screen_view','welcome_'+ui.section);}catch{}
    }
    if(!oneMenu() && ui.section==='meal-plan' && query.get('view')==='meal-plan' && query.get('entry')==='week' && !query.has('recipe')){
      window.RecipeAnalytics?.observe(root.querySelector('.mp-header h1'),'screen_view','goal_week');
    }
  }
  function title(text,action=null,cls=''){return `<header class="r-header ${cls}"><h1>${text}</h1>${action?button(action,'Настройки','settings','r-round','aria-label="Настройки"'):''}</header>`;}
  function searchField(id,value,placeholder){return `<label class="r-search">${ico('search')}<input id="${id}" type="search" value="${esc(value)}" placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off"></label>`;}
  function books(){
    if(!ui.workspace)return [];
    const assigned=new Set(ui.workspace.collections.flatMap(book=>book.recipeIds));
    return [{name:'Без подборки',key:'__none',recipes:state.recipes.filter(recipe=>!assigned.has(recipe.id))},...ui.workspace.collections.map(book=>({...book,key:book.id,recipes:state.recipes.filter(recipe=>book.recipeIds.includes(recipe.id))}))];
  }
  function mosaic(recipes){return `<div class="r-mosaic">${Array.from({length:3},(_,i)=>{const image=safeImage(recipes[i]?.thumbnailUrl);return image?`<img src="${image}" alt="" loading="eager" referrerpolicy="no-referrer">`:'<span></span>'}).join('')}</div>`;}
  function libraryItems(){
    let all=state.recipes;const query=ui.query.toLocaleLowerCase('ru');
    if(ui.tab==='books'&&!ui.book&&!query){
      if(!ui.workspace)return '<p class="r-empty-library">'+(ui.workspaceError?'Подборки пока недоступны. Все рецепты можно открыть в соседней вкладке.':'Загружаем подборки…')+'</p>';
      let list=books().filter(book=>book.name.toLocaleLowerCase('ru').includes(query));
      if(ui.sort)list.sort((a,b)=>a.name.localeCompare(b.name,'ru'));
      return list.map(book=>{
        const card='<button class="r-book" data-review="book" data-book="'+esc(book.key)+'">'+mosaic(book.recipes)+'<span><strong>'+esc(book.name)+'</strong><small>'+num(book.recipes.length,['рецепт','рецепта','рецептов'])+'</small></span></button>';
        if(!book.id)return card;
        return '<div class="r-collection-tile">'+card+'<button class="r-delete-book" data-review="delete-book" data-book="'+esc(book.id)+'" aria-label="Удалить подборку «'+esc(book.name)+'»">Удалить подборку</button></div>';
      }).join('')+(!query?'<button class="r-book" data-review="new-book">'+mosaic([])+'<span><strong>Новая подборка</strong><small>Создать подборку</small></span></button>':'');
    }
    if(ui.book)all=books().find(book=>book.key===ui.book)?.recipes||[];
    all=all.filter(recipe=>(recipe.title+' '+(recipe.tags||[]).join(' ')+' '+(recipe.ingredients||[]).map(item=>item.name||item.raw||'').join(' ')).toLocaleLowerCase('ru').includes(query));
    if(ui.sort)all=all.slice().sort((a,b)=>a.title.localeCompare(b.title,'ru'));
    all=all.slice().sort((a,b)=>Number(Boolean(ui.workspace?.recipeCards?.[b.id]?.pinned))-Number(Boolean(ui.workspace?.recipeCards?.[a.id]?.pinned)));
    return all.map(recipe=>'<article class="r-recipe-tile"><button class="r-book" data-review="recipe" data-recipe-id="'+esc(recipe.id)+'">'+(safeImage(recipe.thumbnailUrl)?'<img class="r-recipe-cover" src="'+safeImage(recipe.thumbnailUrl)+'" alt="" loading="lazy" referrerpolicy="no-referrer">':'<span class="r-recipe-cover"></span>')+'<span><strong>'+esc(recipe.title)+'</strong><small>'+esc(recipe.status==='draft'?'Черновик':cookingTimeLabel(recipe))+'</small></span></button><button type="button" class="r-card-more" data-review="recipe-actions" data-recipe-id="'+esc(recipe.id)+'" aria-label="Действия с рецептом '+esc(recipe.title)+'">'+ico('more')+'</button></article>').join('')||'<p class="r-empty-library">'+(query?'Ничего не найдено. <button type="button" class="d-edit" data-review="library-search-catalog">Найти в каталоге</button>':'В этой подборке пока нет рецептов')+'</p>';
  }
  const importSources = [
    ['social','share','Соцсети','Ссылка на публикацию или видео'],
    ['image','camera','Фото','Страницы книги, записи и скриншоты'],
    ['text','list','Текст','Из заметок, сообщений или документа'],
    ['url','link','Ссылка на сайт','Рецепт из блога или с сайта']
  ];
  function chooseImportSource(onSelect,back){
    const rows=importSources.map(([key,icon,label,hint])=>
      '<button type="button" class="r-source" data-source="'+key+'"><span class="r-source-icon">'+ico(icon)+'</span><span><strong>'+label+'</strong><small>'+hint+'</small></span><span aria-hidden="true">›</span></button>').join('');
    const panel=overlay('<div class="sheet-head"><h2>Добавить рецепт</h2><button class="icon-btn" data-close aria-label="Закрыть">×</button></div>'+rows,'r-source-picker');
    panel.querySelector('[data-close]').onclick=back||closeOverlay;
    try{window.RecipeAnalytics?.observe(panel.querySelector('h2'),'screen_view','import_sources');}catch{}
    for(const button of panel.querySelectorAll('[data-source]'))button.onclick=()=>{
      try{window.RecipeAnalytics?.event('step_submit','import_sources');}catch{}
      if(onSelect)onSelect(button.dataset.source);else {closeOverlay();importSheet(button.dataset.source);}
    };
  }
  function collectionOnboarding(){
    if(state.recipes.length||state.jobs.length||ui.query||ui.book)return '';
    return '<section class="r-collection-onboarding" aria-labelledby="collection-onboarding-title"><h1 id="collection-onboarding-title">Здесь будут твои рецепты</h1><p>Добавь рецепт по ссылке, с фотографии или из текста.</p><button type="button" class="r-onboarding-button" data-review="import">Добавить рецепт</button><button type="button" class="forward-guide-link" data-review="forward-guide">Как переслать рецепт боту</button></section>';
  }
  function refreshImportRows(arrived) {
    if(arrived?.length) {
      ui.completedImports=[...new Set([...(ui.completedImports || []),...arrived.map(r=>r.id)])];
      void ensureWorkspace(true).catch(()=>{});
    }
    recipesPage();
  }
  function recentlyImported(){
    if(ui.tab!=='books' || ui.book || ui.query)return '';
    return (ui.completedImports || []).map(recipeById).filter(Boolean).map(recipe=>
      '<article class="r-job"><small>Готово</small><br><button class="r-plain" data-review="recipe" data-recipe-id="'+esc(recipe.id)+'">'+esc(recipe.title)+'</button></article>'
    ).join('');
  }
  function recipesPage(){
    ui.section='collection';if(typeof watchLibraryJobs==='function')watchLibraryJobs(refreshImportRows);const book=books().find(item=>item.key===ui.book);
    setMarkup('<header class="r-header"><button class="r-logo" data-review-view="collection" aria-label="Твои рецепты">Рецепты</button>'+(oneMenu()?'':button('profile','Профиль','user','r-round r-profile','aria-label="Профиль"'))+'</header><div class="r-librarytabs" role="tablist" aria-label="Личная коллекция"><button role="tab" aria-selected="'+(ui.tab==='books')+'" data-review="tab" data-tab="books">Подборки</button><button role="tab" aria-selected="'+(ui.tab==='all')+'" data-review="tab" data-tab="all">Все рецепты</button></div><main class="r-library">'+workspaceNotice()+(ui.book?'<div class="r-breadcrumb"><button class="r-plain" data-review="all-books" aria-label="Все подборки">'+ico('left')+'</button><span>'+esc(book?.name||'Подборка недоступна')+'</span>'+(book?.id?'<button class="r-plain" data-review="manage-book" aria-label="Изменить подборку">Изменить</button>':'')+'</div>':'')+'<div class="r-searchbar">'+searchField('r-library-search',ui.query,'Найти рецепт')+'<div class="r-search-tools"><button class="r-plain" data-review="sort" aria-label="Сортировать по названию" aria-pressed="'+ui.sort+'">'+ico('sort')+'</button><button class="r-plain" data-review="layout" aria-label="'+(ui.list?'Показать плиткой':'Показать списком')+'">'+ico(ui.list?'grid':'list')+'</button></div></div>'+('<div data-import-jobs>'+state.jobs.map(job=>jobCard(job)).join('')+recentlyImported()+'</div>')+collectionOnboarding()+'<div id="r-library-items" class="'+(ui.list?'r-list':'r-grid')+'">'+libraryItems()+'</div></main><button class="r-fab" data-review="import" aria-label="Добавить рецепт">'+ico('plus')+'</button>','collection');
    workspaceStarted();
  }
  function planner(){
    if(oneMenu())return mountWeek('week');
    ui.section='meal-plan';const dates=dayList(),entries=plannedEntries(),fmt=date=>date.toLocaleDateString('ru-RU',{day:'numeric',month:'short',timeZone:'UTC'});
    if(ui.planTipDismissed===undefined){try{ui.planTipDismissed=localStorage.getItem('recipe-menu-swipe-tip:'+state.me.id)==='hidden';}catch{ui.planTipDismissed=false;}}
    const days=dates.map(day=>({key:dateKey(day),weekday:day.toLocaleDateString('ru-RU',{weekday:'long',timeZone:'UTC'}),dateLabel:day.toLocaleDateString('ru-RU',{day:'numeric',month:'long',timeZone:'UTC'}),isToday:dateKey(day)===localDate()}));
    const content=MealPlanReference.render({days,entries,weekLabel:(ui.week===0?'Эта неделя ':'')+fmt(dates[0])+' – '+fmt(dates[6])+' '+dates[6].getUTCFullYear(),loading:!ui.workspace,tipDismissed:ui.planTipDismissed,
      showFamily:state.me?.familyAccess===true || !!state.me?.testContour});
    setMarkup(content.replace('<p class="mp-sr-only"',workspaceNotice()+'<p class="mp-sr-only"'));ui.disposePlanner=MealPlanReference.mount(root);workspaceStarted();
  }
  function groceries(){
    if(oneMenu())return mountWeek('groceries');
    ui.section='groceries';
    setMarkup(GroceriesReference.render({items:ui.workspace?.groceries.items||[],sources:ui.workspace?.groceries.sources||[],loading:!ui.workspace,noticeHtml:workspaceNotice(),recipesCollapsed:Boolean(ui.groceryCollapsed),sortMode:ui.grocerySort||'aisle'}));
    workspaceStarted();
  }
  const chips=[['Быстрый ужин','time','30'],['Овощи','include','овощи'],['Салаты','category','salad'],['Итальянское','cuisine','italian'],['С рисом','category','rice'],['Японское','cuisine','japanese'],['Курица','category','chicken'],['Завтрак','meal','breakfast']];
  function scheduleDailyCatalog(){
    clearTimeout(ui.catalogTimer);
    if(ui.section!=='discover'||ui.catalogQuery||ui.catalogFilter||hasDiscovery()||document.hidden)return;
    // Recheck on a bounded timer as well as resume; the server defines Moscow
    // midnight, so a viewer's timezone or incorrectly set clock cannot pick a dish.
    ui.catalogTimer=setTimeout(refreshDailyCatalog,Math.max(50,Math.min(1800000,(ui.catalogExpiresAt||Date.now())-Date.now()+50)));
  }
  function refreshDailyCatalog(){
    if(ui.section!=='discover'||ui.catalogQuery||ui.catalogFilter||hasDiscovery()||document.hidden||!document.querySelector('#r-catalog-content'))return;
    if(!ui.catalogBusy&&Date.now()>=(ui.catalogExpiresAt||0))void loadCatalog(false);
    else if(!ui.catalogBusy)scheduleDailyCatalog();
  }
  document.addEventListener('visibilitychange',refreshDailyCatalog);
  window.addEventListener('focus',refreshDailyCatalog);
  window.addEventListener('pageshow',refreshDailyCatalog);
  async function chatDiscovery(ref,dish,openGenerated=false){
    // Consume this launch once. Never route a public ID through the personal recipe API.
    setRoute({view:'discover'},{replace:true});
    ui.searchFlow=null;ui.chatFlow=ref;ui.chatRetry=null;ui.catalogQuery='';ui.catalogFilter=null;ui.discoverySelected={};
    ui.catalogPage=1;ui.catalogError='';ui.catalog=null;ui.pendingCatalog=null;
    const rev=++ui.catalogRevision;
    ui.catalogBusy=!dish;ui.catalogBrowse=!dish;
    discover();
    if(dish){await showCatalog(dish,true);return;}
    ui.chatPending=rev;
    const current=()=>ui.section==='discover'&&ui.chatFlow===ref&&ui.catalogRevision===rev;
    try{
      const data=await api('/api/chat-catalog?ref='+encodeURIComponent(ref),{recipeFlow:ref,signal:AbortSignal.timeout(12000)});
      if(!current())return;
      const field=root.querySelector('#r-catalog-search');
      const editing=field&&(field.value||document.activeElement===field);
      ui.catalog=data.result;ui.catalogQuery=data.query;ui.discoveryGroups=data.result.discoveryGroups;
      ui.catalogBusy=false;
      if(editing){
        if(!field.value)field.value=data.query;
        if(!root.querySelector('.d-discovery'))root.querySelector('#r-catalog-form').insertAdjacentHTML('afterend',RecipeDiscovery.render(ui.discoveryGroups,{}));
        root.querySelector('#r-catalog-content').innerHTML=catalogContent();
      }else discover();
      const empty=root.querySelector('.d-empty');
      if(empty){
        const form=root.querySelector('#r-catalog-form');
        const content=root.querySelector('#r-catalog-content');
        form.after(content);
        if (!data.result.generation && !data.result.alternative) empty.innerHTML='<p class="r-empty-library" role="status">Такого блюда пока нет в каталоге.</p><p>Попробуй другое название или выбери продукты ниже.</p>';
        RecipeAnalytics?.observe(empty,'screen_view','other',{flowId:ref,results:0});
        if(data.result.generation)RecipeAnalytics?.observe(empty.querySelector('[data-ai-offer]')||empty,'screen_view','request',{flowId:data.result.generation.ref,results:0});
      }else if(!editing)revealResults(rev);
      if (openGenerated && !editing && data.result.generation?.state==='ready') showGenerated(data.result.generation);
    }catch(error){
      if(!current())return;
      ui.catalogBusy=false;
      if(error.status===404){
        ui.catalogBrowse=false;ui.chatFlow=null;discover();toast(error.message);
      }else{
        ui.chatRetry=ref;ui.catalogError='Не получилось загрузить поиск.';discover();revealResults(rev);
      }
    }finally{if(ui.chatPending===rev)ui.chatPending=null;}
  }
  function discoveryParams(selected,query,chip){
    const params=new URLSearchParams();
    if(query)params.set('q',query);
    for(const [key,values] of Object.entries(selected))if(values.length)params.set(key,values.join(','));
    const popular=chips.find(c=>c[0]===chip);
    if(popular){
      const [,group,value]=popular;
      params.set(group,[...new Set([value,...(selected[group]||[])])].join(','));
    }
    return params;
  }
  function applyDiscovery(selected,query,suggestion,fromSheet){
    if(suggestion){
      const {group,id}=suggestion;
      if(['diet','exclude'].includes(group))return;
      const chip=chips.find(c=>c[0]===ui.catalogFilter);
      if(chip&&chip[1]===group&&chip[2]===id)ui.catalogFilter=null;
      else if(!selected[group]?.includes(id))return;
      if(selected[group])selected={...selected,[group]:selected[group].filter(value=>value!==id)};
    }
    ui.discoverySelected=selected;ui.catalogQuery=query;ui.catalogBrowse=true;
    ui.catalog=null;ui.catalogBusy=true;ui.catalogError='';discover();
    void loadCatalog(true,false,suggestion?'accept':fromSheet?'apply':null);
  }
  function openDiscovery(group,visit=null){
    const query=root.querySelector('#r-catalog-search').value.trim();
    const draft=values=>({...ui.discoverySelected,[group.id]:values});
    const dialog=RecipeDiscovery.open(group,ui.discoverySelected[group.id],
      (values,suggestion)=>applyDiscovery(draft(values),query,suggestion,true),
      async(values,signal)=>{
        const params=discoveryParams(draft(values),query,ui.catalogFilter);
        const response=await fetch('/api/catalog/preview?'+params,{signal});
        if(!response.ok)throw Error('preview');
        return response.json();
      });
    if(visit) welcomeEvent(visit,'shown',dialog.querySelector('.d-filter-search'));
  }
  function revealResults(rev){
    const content=document.querySelector('#r-catalog-content');
    if(!content?.scrollIntoView || rev!==ui.catalogRevision || document.hidden || ui.section!=='discover')return;
    if(document.querySelector('dialog[open]')||document.activeElement?.id==='r-catalog-search')return;
    content.scrollIntoView({block:'start',behavior:'instant'});
  }
  function watchCover(el,controller,ref,recipe,offer) {
    let timer,stopped=false,attempt=0;
    const active=()=>!stopped && el.isConnected;
    const schedule=()=>{timer=setTimeout(poll,attempt<4?2500:5000);};
    const poll=async()=>{
      if(!active())return;
      if(document.hidden){schedule();return;}
      let result;
      try{
        result=await api('/api/catalog-generation/'+ref+'/cover',{recipeFlow:ref,signal:AbortSignal.timeout(10000)});
      }catch(error){
        if([401,402,403,404].includes(error.status))result={imagePending:false};
      }
      if(!active())return;
      if(++attempt<42 && (!result || result.imagePending)){schedule();return;}
      const url=result?.thumbnailUrl;
      if(offer && result)offer.imagePending=false;
      if(safeImage(url)){
        recipe.thumbnailUrl=url;
        const saved=recipeById(offer?.recipeId||recipe.id);
        if(saved)saved.thumbnailUrl=url;
      }
      controller.cover(safeImage(url)?url:'');
    };
    schedule();
    return ()=>{stopped=true;clearTimeout(timer);};
  }
  function showGenerated(g) {
    const recipe=g.recipe;
    const preview={imagePending:g.imagePending,saved:g.saved,time:cookingTimeLabel(recipe),
      count:num(recipe.ingredients?.length||0,['ингредиент','ингредиента','ингредиентов'])};
    const el=overlay(RecipeReferenceCard.render(recipe,{imageUrl:safeImage(recipe.thumbnailUrl),preview}),'recipe-detail recipe-detail-sheet rr-card-sheet');
    const controller=RecipeReferenceCard.mount(el,recipe,{toast,cook:()=>RecipeCooking.open(recipe,{mount:mountModal,unmount:unmountModal})});
    const stop=g.imagePending?watchCover(el,controller,g.ref,recipe,g):null;
    el.onDispose=()=>{stop?.();controller.dispose();};
    el.querySelector('[data-close]').onclick=()=>{closeOverlay();RecipeAnalytics?.step('other');};
    RecipeAnalytics?.step('recipe');
    RecipeAnalytics?.observe(el.querySelector('.rc-heading'),'screen_view','recipe',{flowId:ui.chatFlow||g.ref});
    RecipeAnalytics?.observe(el.querySelector('h1'),'request_visible','request',{flowId:g.ref,presentation:'full',_started:g.clickedAt||Date.now()});
    if(ui.welcome?.entry==='find') welcomeEvent(ui.welcome,'result',el.querySelector('.rc-summary'));
    el.querySelector('[data-save-generated]').onclick=async event=>{
      const button=event.currentTarget, status=el.querySelector('.rc-save-bar [role=status]');
      if(g.saved && g.recipeId){void openRecipe(g.recipeId,true);return;}
      if(button.disabled)return;
      button.disabled=true;button.textContent='Сохраняем…';status.textContent='';
      try{
        const saved=await api('/api/catalog-generation/'+g.ref+'/save',{method:'POST',body:'{}',recipeFlow:g.ref,signal:AbortSignal.timeout(30000)});
        g.saved=true;g.recipeId=saved.recipeId;
        button.textContent='Открыть в коллекции';status.textContent='Рецепт сохранён';void refresh().catch(()=>{});
      }catch(error){
        status.textContent=error.status?error.message:'Не удалось подтвердить сохранение. Попробуй ещё раз.';
        button.textContent='Сохранить';
      }finally{button.disabled=false;}
    };
  }
  async function generationAction(el) {
    const g=ui.catalog?.generation;
    if (!g || el.disabled) return;
    if (g.state==='ready') {showGenerated(g);return;}
    if (g.state==='locked' || g.denied) {openOffer();return;}
    const field=root.querySelector('#r-catalog-search');
    if(field?.value.trim()!==ui.catalogQuery){field?.form?.requestSubmit();return;}
    const rev=ui.catalogRevision;
    const current=()=>ui.section==='discover' && ui.catalogRevision===rev && ui.catalog?.generation===g && field?.value.trim()===ui.catalogQuery;
    g.clickedAt=Date.now();el.disabled=true;el.textContent='Составляю рецепт…';
    try {
      const result=await api('/api/catalog-generation/'+g.ref+'/create',{method:'POST',body:JSON.stringify({attempt:g.attempt||0}),recipeFlow:g.ref,signal:AbortSignal.timeout(240000)});
      if (!current())return;
      Object.assign(g,result);
      if(g.state==='ready') showGenerated(g);
    } catch(error) {
      if(!current())return;
      if(error.status===402)g.denied=true;
      g.message=error.status===404?'Предложение устарело. Повтори поиск.':error.status?error.message:'Связь прервалась. Нажми ещё раз, чтобы проверить результат.';
    } finally {
      if(current())root.querySelector('#r-catalog-content').innerHTML=catalogContent();
      else if(el.isConnected){el.disabled=false;el.textContent='Создать рецепт с ИИ';}
    }
  }
  function noResults(){
    const alt=ui.catalog?.alternative;
    const other=alt?'<button type="button" class="d-relax" data-review="discovery-alternative">Показать другие '+esc(alt.label)+' ('+alt.total+')</button>':'';
    const g=ui.catalog?.generation;
    if(g){
      const label=g.denied || g.state==='locked'?'Посмотреть условия доступа':g.state==='ready'?'Открыть рецепт':g.state==='running'?'Проверить готовность':g.state==='failed'?'Повторить создание':'Создать рецепт с ИИ';
      const action=['refused','interrupted','stale'].includes(g.state)?'':'<button type="button" data-ai-offer class="d-relax" data-review="generate-dish">'+label+'</button>';
      return '<div class="d-empty"><p role="status">Точного совпадения нет.</p>'+other+'<p>'+esc(g.message||g.access||'Рецепт создан с ИИ.')+'</p>'+action+'<button type="button" class="d-edit" data-review="discovery-edit">Уточнить поиск</button></div>';
    }
    const hint=ui.catalog?.suggestion;
    return '<div class="d-empty"><p class="r-empty-library" role="status">По этим условиям рецептов пока нет.</p>'+other+
      (hint?'<button type="button" class="d-relax" data-review="discovery-relax">'+esc(RecipeDiscovery.suggestionLabel(hint))+'</button>':
        '<p>Попробуй изменить запрос или условия подбора.</p>')+
      '<button type="button" class="d-edit" data-review="discovery-edit">Изменить условия</button></div>';
  }
  function pickEvent(phase,entry=ui.pickFlow,element=null){
    if(!entry)return;
    const data={phase,flowId:entry.id};
    if(element)RecipeAnalytics?.observe(element,'pick_action','other',{...data,...(phase==='visible'?{_started:entry.started}:{})});
    else RecipeAnalytics?.event('pick_action','other',data);
  }
  function pickPosition(id){
    if(!ui.catalog?.picks||!ui.pickFlow||ui.section!=='discover')return null;
    const index=ui.catalog.picks.items.findIndex(r=>r.id===id);
    return index>=0?String(index+1):ui.catalog.recipes.some(r=>r.id===id)?'Other':null;
  }
  const pickNumber=n=>n.toLocaleString('ru-RU',{maximumFractionDigits:2});
  const pickCount=(n,forms)=>num(n,forms).replace(String(n),pickNumber(n));
  function pickList(picks){
    const cards=picks.items.map((r,i)=>{
      const stats=r.votes
        ?pickNumber(r.rating)+' из 5 · '+pickCount(r.votes,['оценка','оценки','оценок'])
        :pickCount(r.views,['просмотр','просмотра','просмотров'])+(r.likes==null?'':' · '+pickCount(r.likes,['лайк','лайка','лайков']));
      return '<button type="button" class="rp-card" data-review="catalog-recipe" data-recipe-id="'+esc(r.id)+'">'+
        '<span class="rp-rank">'+(i===0?'Наш выбор':(i+1)+' место')+'</span><span class="rp-score">'+pickNumber(r.score)+' <small>из 100</small></span>'+
        '<span class="rp-info"><img loading="lazy" referrerpolicy="no-referrer" alt="" src="'+safeImage(r.photo)+'"><span><strong>'+esc(r.title)+'</strong><span class="rp-by">'+esc(r.author)+' · '+esc(r.platform)+'</span><span class="rp-stats">'+esc(stats)+'</span></span></span>'+
        (i===0?'<span class="rp-why"><b>Почему этот рецепт</b>'+esc(picks.reason)+'</span>':'')+
        '<span class="rp-bottom"><span>'+r.minutes+' мин</span><span>Открыть рецепт</span></span></button>';
    }).join('');
    const dates=picks.items.map(r=>r.date).sort();
    const date=d=>d.split('-').reverse().join('.');
    const period=dates[0]===dates[2]?date(dates[0]):date(dates[0])+' – '+date(dates[2]);
    return '<section class="rp-list" aria-label="Сравнение рецептов"><h2>Три рецепта на выбор</h2>'+
      '<p role="status">Сравнили '+num(picks.compared,['рецепт','рецепта','рецептов'])+' · '+num(picks.sources,['источник','источника','источников'])+'</p>'+
      cards+'<details><summary>Как посчитан рейтинг</summary><p>При полных данных отклик аудитории даёт 50% оценки, просмотры — 30%, подробность инструкции — 20%. Сравниваем с другими публикациями той же площадки. Если части данных нет, перераспределяем баллы между остальными показателями.</p><p>Данные за '+esc(period)+'. При близких оценках на третьем месте может быть рецепт с другой площадки.</p></details>'+
      (ui.catalog.total?'<button type="button" data-review="pick-more" aria-controls="rp-extra" aria-expanded="'+Boolean(ui.pickExpanded)+'">'+(ui.pickExpanded?'Скрыть остальные рецепты':'Показать ещё '+num(ui.catalog.total,['рецепт','рецепта','рецептов']))+'</button><div id="rp-extra" '+(ui.pickExpanded?'':'hidden')+'>'+catalogContent(true)+'</div>':'')+'</section>';
  }
  function catalogContent(extras=false){if(ui.catalogError)return `<div class="r-error"><p>${esc(ui.catalogError)}</p>${button('retry-catalog','Попробовать ещё раз','plus')}</div>`;if(ui.catalogBusy)return '<p class="r-empty-library" role="status">Загружаем рецепты…</p>';if(!extras&&ui.catalog?.picks)return pickList(ui.catalog.picks);const list=ui.catalog?.recipes||[];if(!list.length)return noResults();if(ui.catalogQuery||ui.catalogFilter||hasDiscovery())return `<p class="d-result-count" role="status">${ui.catalog.interpretation?.length?esc(ui.catalog.interpretation.join(' · '))+'<br>':''}Найдено: ${ui.catalog.total}. Страница ${ui.catalog.page} из ${ui.catalog.pages}</p><div class="r-grid">${list.map(r=>`<button class="r-book" data-review="catalog-recipe" data-recipe-id="${esc(r.id)}"><img class="r-recipe-cover" src="${safeImage(r.image)}" alt="" loading="lazy"><span><strong>${esc(r.title)}</strong><small>${r.minutes} мин · ${num(r.servings,['порция','порции','порций'])}</small></span></button>`).join('')}</div>${ui.catalog.pages>1?`<div class="d-pagination"><button type="button" data-review="catalog-prev" ${ui.catalog.page<=1?'disabled':''}>Назад</button><button type="button" data-review="catalog-next" ${ui.catalog.page>=ui.catalog.pages?'disabled':''}>Дальше</button></div>`:''}`;const r=ui.catalog.daily?.recipe;if(!r)return '<p class="r-empty-library">Рецепт дня пока недоступен</p>';return `<article class="r-feature"><p class="r-script">Рецепт дня</p><h2>${esc(r.title)}</h2><p class="r-feature-meta"><span>Твои рецепты</span><span>·</span><span>${r.minutes} мин</span><span>·</span><span>${num(r.servings||2,['порция','порции','порций'])}</span></p><p class="r-feature-description">${esc(r.description||'Простой рецепт из нашей коллекции. Сохрани и приготовь, когда захочется.')}</p><div class="r-feature-photo"><button data-review="catalog-recipe" data-recipe-id="${esc(r.id)}" aria-label="Открыть ${esc(r.title)}"><img src="${safeImage(r.image)}" alt="${esc(r.title)}"></button><div class="r-feature-actions">${button('catalog-share','Поделиться','share','r-round',`data-recipe-id="${esc(r.id)}" aria-label="Поделиться рецептом"`)}${button('catalog-save','Сохранить','bookmark','r-round',`data-recipe-id="${esc(r.id)}" aria-label="Сохранить рецепт"`)}</div></div></article>`;}
  function discover(){ui.section='discover';setMarkup(`${title('Подобрать',null,'r-discover-header')}<main class="r-panel r-discover">${workspaceNotice()}<form id="r-catalog-form">${searchField('r-catalog-search',ui.catalogQuery,'Что хочешь приготовить?')}</form>${RecipeDiscovery.render(ui.discoveryGroups,ui.discoverySelected)}<section class="r-popular"><p>Популярные запросы</p><div class="r-chip-scroller">${[chips.slice(0,4),chips.slice(4)].map(row=>`<div class="r-chip-row">${row.map(([name],i)=>`<button class="r-chip" data-review="chip" data-chip="${esc(name)}" aria-pressed="${ui.catalogFilter===name}">${name}</button>`).join('')}</div>`).join('')}</div></section><div id="r-catalog-content">${catalogContent()}</div></main>`);if(!ui.catalog&&!ui.catalogBusy&&!ui.catalogError)void loadCatalog(false);else if(!ui.catalogQuery&&!ui.catalogFilter&&!hasDiscovery())refreshDailyCatalog();}
  async function loadCatalog(observed,keepPage=false,filterPhase=null){
    if(!keepPage)ui.catalogPage=1;
    const daily=!ui.catalogQuery&&!ui.catalogFilter&&!hasDiscovery(),started=Date.now();
    const params=discoveryParams(ui.discoverySelected,ui.catalogQuery,ui.catalogFilter);
    params.set('page',String(ui.catalogPage));
    const nameSearch=ui.catalogQuery && !ui.catalogFilter && !Object.values(ui.discoverySelected).some(v=>v.length);
    const url=daily?'/api/catalog/daily':(nameSearch?'/api/catalog-name-search?':'/api/catalog?')+params;
    if(ui.pendingCatalog===url)return;
    const landingCatalog=ui.catalogEntry==='pending' && !daily && !ui.catalogQuery && !ui.catalogFilter &&
      !Object.values(ui.discoverySelected).some(values=>values.length) && ui.catalogPage===1;
    if(ui.catalogEntry==='pending'&&!landingCatalog)ui.catalogEntry='done';
    if(observed){
      ui.chatRetry=null;ui.detailRevision++;
      const content=document.querySelector('#r-catalog-content');
      if(content?.nextElementSibling?.id==='r-catalog-form' || content?.previousElementSibling?.id==='r-catalog-form')content.parentElement.append(content);
    }
    const rev=++ui.catalogRevision;
    ui.pendingCatalog=url;
    clearTimeout(ui.catalogTimer);ui.catalogBusy=true;ui.catalogError='';
    // Automatic spotlight refresh is not a user request for a full recipe.
    const flow=observed&&!daily?crypto.randomUUID():null;
    ui.searchFlow=flow&&ui.catalogQuery?flow:null;
    const search=ui.searchFlow?(ui.alternativeNext?'alternative':'query'):null;
    ui.alternativeNext=false;
    if(observed)RecipeAnalytics?.event('step_submit','other',flow?{flowId:flow,...(search?{search}:{})}:{});
    if(flow)RecipeAnalytics?.requestStarted(flow,'other');
    if(!keepPage){
      ui.pickExpanded=false;
      ui.pickFlow=flow&&nameSearch&&state.me?.testContour&&state.me.platform!=='max'?{id:flow,started}:null;
      pickEvent('start');
    }
    const pickFlow=ui.pickFlow;
    if(flow&&filterPhase)RecipeDiscovery.track(filterPhase,flow);
    const loading=document.querySelector('#r-catalog-content');if(loading)loading.innerHTML=catalogContent();
    if(flow)revealResults(rev);
    let received=false;
    try{
      const response=await api(url,{signal:AbortSignal.timeout(12000),recipeFlow:flow,...(pickFlow&&!keepPage?{headers:{'x-recipe-flow':pickFlow.id}}:{})});
      received=true;
      if(rev!==ui.catalogRevision)return;
      ui.catalog=daily?{recipes:response.recipe?[response.recipe]:[],daily:response}:response;ui.catalogBusy=false;ui.discoveryGroups=response.discoveryGroups||ui.discoveryGroups;
      if(daily)ui.catalogExpiresAt=started+Math.max(0,Date.parse(response.nextChangeAt)-Date.parse(response.serverTime));
      if(ui.section==='discover'){
        // Populate initial facets without replacing a search field being edited.
        if(!document.querySelector('.d-discovery'))document.querySelector('#r-catalog-form')?.insertAdjacentHTML('afterend',RecipeDiscovery.render(ui.discoveryGroups,ui.discoverySelected));
        const el=document.querySelector('#r-catalog-content');
        if(el){
          el.innerHTML=catalogContent();
          if(daily && el.nextElementSibling?.id==='r-catalog-form'){
            window.RecipeAnalytics?.observe(el.querySelector('.r-feature h2'),'screen_view','goal_today');
          }
          if(flow){
            revealResults(rev);
            const visible=el.querySelector?.('[data-review="catalog-recipe"]')||el.firstElementChild||el;
            if(landingCatalog && ui.catalog.recipes.length){
              ui.catalogEntry='done';
              // requestVisible below owns the card. The observer keeps one event per element.
              window.RecipeAnalytics?.observe(visible.querySelector('.r-recipe-cover'),'screen_view','goal_catalog');
            }
            if(ui.catalog.picks)pickEvent('visible',pickFlow,el.querySelector('.rp-card .rp-info strong'));
            if(ui.catalog.recipes.length||ui.catalog.picks)RecipeAnalytics?.requestVisible(visible,flow,false,'selection');
            else{
              RecipeAnalytics?.observe(visible,'screen_view','other',{flowId:flow,results:0,_started:started,...(ui.catalog.alternative?{search:'offered'}:{})});
              if(ui.catalog.generation)RecipeAnalytics?.observe(el.querySelector('[data-ai-offer]')||visible,'screen_view','request',{flowId:ui.catalog.generation.ref,results:0});
              const hint=el.querySelector?.('[data-review="discovery-relax"]');
              if(hint)RecipeDiscovery.track('hint',flow,hint);
            }
          }
        }
      }
      openWelcomeProducts();
      if(daily)scheduleDailyCatalog();
    }catch(error){
      if(rev!==ui.catalogRevision)return;
      if(!keepPage)pickEvent('error',pickFlow);
      ui.catalogError=error.message;ui.catalogBusy=false;
      if(ui.welcome?.pendingProducts) welcomeEvent(ui.welcome,'error');
      // api() already reports a transport, HTTP or decoding failure once.
      if(observed&&received)RecipeAnalytics?.event('client_error','other',{code:'script',flowId:flow});
      if(daily){ui.catalogExpiresAt=Date.now()+60000;scheduleDailyCatalog();}
      if(ui.section==='discover'){
        const el=document.querySelector('#r-catalog-content');
        if(el)el.innerHTML=catalogContent();
        if(observed)revealResults(rev);
      }
    }finally{if(rev===ui.catalogRevision)ui.pendingCatalog=null;}
  }
  function note(titleText,text,action=null){const dialog=document.createElement('dialog');dialog.className='r-review-dialog';dialog.innerHTML=`<h2>${esc(titleText)}</h2><p>${esc(text)}</p>${action?`<a href="${esc(action.href)}">${esc(action.label)}</a>`:''}<button type="button">Понятно</button>`;document.body.append(dialog);dialog.querySelector('button').onclick=()=>dialog.close();dialog.addEventListener('close',()=>{dialog.remove();RecipeAnalytics?.step(root.dataset.analyticsStep||'other')},{once:true});dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close()}});dialog.showModal();RecipeAnalytics?.observe(dialog,'screen_view','other');}
  // A modal leaves the search, filters, pagination and scroll position intact.
  // Only an explicit press can start a trial. Never save a dish just for viewing it.
  function catalogAccessDialog(offer, flowId, started, adding=false) {
    if(ui.accessDialog)return Promise.resolve(false);
    const eligible=offer.trial?.eligible===true;
    const dialog=document.createElement('dialog');
    ui.accessDialog=dialog;
    dialog.className='r-access';
    dialog.setAttribute('aria-labelledby','r-access-title');
    dialog.setAttribute('aria-describedby','r-access-copy');
    const picture=offer.image&&safeImage(offer.image);
    const heading=offer.title||(adding?'Добавить рецепт из каталога':'Открыть рецепт');
    const description=adding?'Чтобы добавить блюдо из каталога, нужен полный доступ.':'Смотри ингредиенты и пошаговые инструкции для всех блюд каталога.';
    dialog.innerHTML=(picture?'<img class="r-access-photo" src="'+esc(picture)+'" alt="">':'')+
      '<div class="r-access-body"><p class="r-access-label">'+(eligible?'7 дней бесплатно':'Полный доступ')+'</p>'+
      '<h2 id="r-access-title">'+esc(heading)+'</h2><p id="r-access-copy">'+description+'</p>'+
      '<p class="r-access-note">'+(eligible?'Без карты и автоматических списаний.':'Пробный период закончился. Чтобы продолжить, выбери подписку.')+'</p>'+
      '<p class="r-access-error" role="alert" hidden></p>'+
      '<button type="button" class="r-access-start">'+(eligible?'Попробовать 7 дней бесплатно':'Посмотреть подписку')+'</button>'+
      '<button type="button" class="r-access-close">'+(adding?'Отмена':'Вернуться к каталогу')+'</button></div>';
    const start=dialog.querySelector('.r-access-start'),back=dialog.querySelector('.r-access-close');
    const errorBox=dialog.querySelector('.r-access-error');
    let busy=false,finished=false;
    const step=eligible?'benefits':'offer';
    return new Promise(resolve=>{
      const finish=(success,declined=false)=>{
        if(finished)return;
        finished=true;
        if(declined&&document.visibilityState==='visible'){
          window.RecipeAnalytics?.event('step_submit',step,{flowId,durationMs:Math.min(86400000,Date.now()-started)});
        }
        window.removeEventListener('popstate',leave);
        if(dialog.open)dialog.close();
        dialog.remove();
        if(ui.accessDialog===dialog)ui.accessDialog=null;
        if(!success&&!adding&&ui.section==='discover')window.RecipeAnalytics?.step('catalog');
        resolve(success);
      };
      const leave=()=>finish(false,!busy);
      window.addEventListener('popstate',leave);
      dialog.addEventListener('close',leave,{once:true});
      dialog.addEventListener('cancel',event=>{event.preventDefault();if(!busy)leave();});
      dialog.onclick=event=>{if(event.target===dialog&&!busy)leave();};
      back.onclick=()=>{if(!busy)leave();};
      start.onclick=async()=>{
        if(finished||busy||document.visibilityState!=='visible')return;
        if(!eligible){finish(false);state.payment=offer;openOffer();return;}
        if(state.trialStarting)return;
        busy=state.trialStarting=true;
        start.disabled=back.disabled=true;
        errorBox.hidden=true;start.textContent='Открываем…';
        try{
          flushVisibleEngagement();
          const payment=await api('/api/billing/trial',{method:'POST',recipeFlow:flowId,
            signal:AbortSignal.timeout(20000),body:JSON.stringify({...(start.engagementEntry?{offerView:start.engagementEntry}:{}),timezone:Intl.DateTimeFormat().resolvedOptions().timeZone})});
          state.payment=payment;
          if(finished)return;
          if(!payment.active){finish(false);openOffer();return;}
          finish(true);
        }catch(error){
          if(finished)return;
          errorBox.textContent='Не удалось подтвердить доступ. Проверь соединение и попробуй ещё раз.';
          errorBox.hidden=false;start.textContent='Повторить';start.disabled=back.disabled=false;
        }finally{busy=state.trialStarting=false;}
      };
      document.body.append(dialog);dialog.showModal();
      window.RecipeAnalytics?.step(step);
      window.RecipeAnalytics?.observe(start,'screen_view',step,{flowId,_started:started});
      if(eligible)observeEngagement(start,offer.trialViewToken);
    });
  }
  async function showCatalog(id,fromChat=false){
    if(ui.accessDialog)return;
    const rev=++ui.detailRevision,flowId=crypto.randomUUID(),started=Date.now();
    window.RecipeAnalytics?.event('step_submit','catalog',{flowId});
    try{
      const position=fromChat?null:pickPosition(id);
      const pick=position&&position!=='Other';
      const getCard=()=>api((pick?'/api/recipe-pick/':'/api/catalog/')+encodeURIComponent(id),{signal:AbortSignal.timeout(12000),recipeFlow:ui.chatFlow||flowId});
      const current=()=>rev===ui.detailRevision&&ui.section==='discover';
      let raw=await getCard();
      if(!current())return;
      if(raw.locked){
        const offer=raw.trial?.eligible?raw:await api('/api/billing/offer');
        if(!current())return;
        if(!offer.active&&!await catalogAccessDialog({...offer,title:raw.title,image:raw.image},flowId,started))return;
        if(!current())return;
        raw=await getCard();
        if(!current())return;
        if(raw.locked){toast('Не удалось подтвердить доступ. Открой рецепт ещё раз.');return;}
      }
      const recipe={...raw,thumbnailUrl:raw.image,totalMinutes:raw.minutes,warnings:raw.warnings||[],tags:raw.tags||[]};
      closeOverlay();const card=showReferenceCard(recipe,{catalogId:id});
      if(position)pickEvent('open'+position,ui.pickFlow,card.querySelector('.rc-heading h1'));
      if((ui.welcome?.entry==='find' && ui.catalogQuery) || (ui.welcome?.entry==='products' && ui.discoverySelected.include?.length)) {
        welcomeEvent(ui.welcome,'result',card.querySelector('.rc-heading'));
      }
    }catch(error){
      if(rev!==ui.detailRevision||ui.section!=='discover')return;
      if(!fromChat||error.status===404){toast(error.message);return;}
      const dialog=document.createElement('dialog');
      dialog.className='r-review-dialog';
      dialog.innerHTML='<h2>Не удалось открыть рецепт</h2><button type="button" data-retry>Повторить</button><button type="button" data-close>Закрыть</button>';
      dialog.querySelector('[data-close]').onclick=()=>dialog.close();
      dialog.querySelector('[data-retry]').onclick=()=>{dialog.close();void showCatalog(id,true);};
      dialog.addEventListener('close',()=>dialog.remove(),{once:true});
      document.body.append(dialog);dialog.showModal();
    }
  }
  function openCatalogSite(id){const url=new URL('/dinner/'+encodeURIComponent(id),location.origin).href;if(tg?.openLink)tg.openLink(url);else location.assign(url);}
  collection=function(recipes,titleText,suggestion){if(suggestion||new URLSearchParams(location.search).get('view')==='results'){root.classList.remove('review-shell');return oldCollection(recipes,titleText,suggestion)}recipesPage();};
  home=function(){recipesPage()};
  function cardSavedNotice(flow,target,message='Изменения сохранены'){
    if(!target?.isConnected)return;
    const confirmation=document.createElement('div');confirmation.className='rc-save-feedback';confirmation.setAttribute('role','status');confirmation.textContent=message;target.append(confirmation);
    RecipeAnalytics?.observe(confirmation,'workspace_action',analyticsStep(flow.feature),{feature:flow.feature,action:flow.action,outcome:'success',flowId:flow.id,_started:flow.startedWall});setTimeout(()=>confirmation.remove(),3500);
  }
  function cardSheet(heading,body){
    const confirmations=[...document.querySelectorAll('.rc-save-feedback')];
    const element=overlay(`<div class="sheet-head"><h2>${esc(heading)}</h2><button type="button" class="icon-btn" data-close aria-label="Закрыть">${ico('plus')}</button></div>${body}`,'rc-card-dialog');
    element.querySelector('.sheet').append(...confirmations);
    element.querySelector('[data-close]').onclick=()=>unmountModal(element);return element;
  }
  function cardWorkspaceForm(recipe,open,week=null){
    const routeRecipe=new URLSearchParams(location.search).get('recipe'),confirmations=[...document.querySelectorAll('.rc-save-feedback')],context={};ui.cardReturn=context;closeOverlay();open();
    document.querySelector('dialog[open]')?.append(...confirmations);
    const watch=new MutationObserver(()=>{
      if(document.querySelector('dialog[open]'))return;watch.disconnect();if(ui.cardReturn===context)ui.cardReturn=null;
      if(document.querySelector('.overlay')||new URLSearchParams(location.search).get('recipe')!==routeRecipe)return;
      const back=week&&!week.entry&&ui.section==='meal-plan'?Promise.resolve(showReferenceCard(recipe,{week})):openRecipe(recipe.id,false);
      void back.then(()=>{if(context.savedFlow)cardSavedNotice(context.savedFlow,document.querySelector('.rr-card-sheet'));});
    });
    if(document.querySelector('dialog[open]'))watch.observe(document.body,{childList:true});
  }
  async function prepareCardPhoto(file){
    if(!/^image\/(jpeg|png|webp)$/.test(file.type)||file.size>6*1024*1024)throw new Error('Выбери JPEG, PNG или WEBP размером до 6 МБ.');
    const image=await createImageBitmap(file);try{
      if(image.width*image.height>40000000)throw new Error('Выбери фото меньшего разрешения.');
      const scale=Math.min(1,1600/Math.max(image.width,image.height)),canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
      for(const quality of [.86,.7,.5]){const data=canvas.toDataURL('image/webp',quality),value=data.split(',')[1];if(value.length<=Math.floor(1024*1024*4/3))return {mime:'image/webp',value};}
      throw new Error('Фото слишком большое. Выбери изображение меньшего размера.');
    }finally{image.close();}
  }
  function lookupProduct(name='',shops=ui.weekContext?.shops||[]){
    const c=calendar();
    const show=()=>MenuLookup.open({name,prices:c.prices,shops,sheet:cardSheet,esc});
    if(c.ready)return show();
    return c.load().then(show).catch(()=>toast('Не удалось загрузить цены. Попробуй ещё раз.'));
  }
  function showReferenceCard(recipe,{catalogId=null,engagement=null,week=null}={}){
    const image=safeImage(recipe.thumbnailUrl),source=/^https?:\/\//i.test(recipe.sourceUrl||'')?esc(recipe.sourceUrl):'';
    const initial=ui.workspace?.recipeCards?.[recipe.id]||{};
    const element=overlay(RecipeReferenceCard.render(recipe,{metadata:initial,imageUrl:image,sourceUrl:source,catalog:Boolean(catalogId)}),'recipe-detail recipe-detail-sheet rr-card-sheet');
    const sheet=element.querySelector('.rr-card-sheet');
    if(oneMenu()){
      const heading=sheet.querySelector('.rc-heading h1');
      if(week){
        const facts=[week.day,week.meal,(recipe.totalMinutes||recipe.cookMinutes)?(recipe.totalMinutes||recipe.cookMinutes)+' мин':''].filter(Boolean);
        heading.insertAdjacentHTML('beforebegin',`<p class="um-card-day">${facts.map(esc).join(' · ')}</p>`);
        heading.insertAdjacentHTML('afterend',`<div class="um-card-context"><span>${week.servings?num(week.servings,['порция','порции','порций'])+' · ':''}${Number.isSafeInteger(week.price)?'Доля корзины '+MenuLookup.money(week.price):'Цена уточняется'}</span>
          ${week.swap?'<button type="button" data-rc="replaceMeal">Заменить блюдо</button>':''}</div>`);
      }
      if(catalogId)heading.parentNode.querySelector('[data-rc="collection"]').insertAdjacentHTML('beforebegin','<button type="button" class="um-save-card" data-rc="saveRecipe">Сохранить в рецепты</button>');
    }
    const chatRef=catalogId && ui.section==='discover'?ui.chatFlow:null;
    const searchRef=catalogId && ui.section==='discover'?ui.searchFlow:null;
    const pickIndex=catalogId&&pickPosition(catalogId),pickFlow=ui.pickFlow;
    const active=()=>{if(!element.isConnected)throw new DOMException('Карточка закрыта','AbortError');};
    const confirmCard=(flow,message='Изменения сохранены')=>cardSavedNotice(flow,sheet,message);
    element.querySelector('[data-close]').onclick=()=>{if(week&&!week.entry||catalogId){closeOverlay();RecipeAnalytics?.step('other');}else closeDetailRoute();};
    element.querySelector('[data-source-link]')?.addEventListener('click',event=>{if(tg?.openLink){event.preventDefault();tg.openLink(recipe.sourceUrl);}});
    const own=async()=>{
      active();if(!catalogId)return recipe;
      const flow=flowFor('collections.saveCatalog');flow.chatRef=chatRef;flow.menu=week?.menu;flow.inlineConfirmation=true;const result=await mutate(flow,{catalogId});
      if(pickIndex)pickEvent('save'+pickIndex,pickFlow);
      active();confirmCard(flow,'Рецепт сохранён');const saved=await api('/api/recipes/'+encodeURIComponent(result.operation.result.recipeId));active();Object.assign(recipe,saved);catalogId=null;
      element.querySelector('[data-rc="saveRecipe"]')?.remove();
      await refresh();active();await loadCard();
      if(week){redrawWorkspace();return recipe;}
      const params=Object.fromEntries(new URLSearchParams(location.search));params.recipe=recipe.id;setRoute(params,{historyState:{recipeOverlay:true,scrollY:state.scrollY}});
      element.querySelector('[data-close]').onclick=closeDetailRoute;
      return recipe;
    };
    let cardLoadRevision=0,cardDetails={...initial};
    const loadCard=async()=>{const revision=++cardLoadRevision,value=await api('/api/recipes/'+encodeURIComponent(recipe.id)+'/card');if(element.isConnected&&revision===cardLoadRevision&&value.workspaceVersion>=(ui.workspace?.version||0)){cardDetails={...value,hasPhoto:Boolean(value.photo)};controller.sync(value);}return value;};
    const change=async(fields,action='collections.updateCard')=>{
      await own();if(!await canEdit())throw new Error('Сначала заверши текущее сохранение.');active();
      const flow=flowFor(action);flow.inlineConfirmation=true;await mutate(flow,{recipeId:recipe.id,...fields});
      const details={...(ui.workspace?.recipeCards?.[recipe.id]||{}),notes:fields.notes??recipe.notes,tags:fields.tags??recipe.tags,...(action==='collections.setPhoto'?{photo:{dataUrl:`data:${fields.mime};base64,${fields.value}`}}:action==='collections.removePhoto'?{photo:null}:{})};
      cardDetails={...cardDetails,...details};
      if(Object.hasOwn(fields,'notes'))recipe.notes=fields.notes;if(Object.hasOwn(fields,'tags'))recipe.tags=fields.tags;
      if(element.isConnected){
        controller.sync(details);confirmCard(flow);
        void loadCard().catch(()=>{});
      }
      return details;
    };
    const fieldsForm=(heading,field,value)=>{
      const modal=cardSheet(heading,`<form class="form-stack" data-card-field><label><span class="label">${field==='tags'?'Теги через запятую':'Моя заметка'}</span><textarea class="field" maxlength="${field==='tags'?1000:3000}" name="value">${esc(value)}</textarea></label><p data-card-error role="alert" hidden></p><button type="submit" class="primary accent">Сохранить</button></form>`);
      modal.querySelector('form').onsubmit=async event=>{event.preventDefault();const button=modal.querySelector('[type=submit]'),error=modal.querySelector('[data-card-error]');button.disabled=true;error.hidden=true;try{const text=modal.querySelector('textarea').value;await change({[field]:field==='tags'?text.split(',').map(s=>s.trim()).filter(Boolean):text});unmountModal(modal);if(field==='tags')element.querySelector('.rc-tag-list').innerHTML=recipe.tags.map(tag=>`<span>${esc(tag)}</span>`).join('');}catch(e){error.textContent=e.message;error.hidden=false;}finally{button.disabled=false;}};
    };
    const controller=RecipeReferenceCard.mount(element,recipe,{
      ...(oneMenu()?{saveRecipe:own,portionCount:week?.servings,
        lookup:state.me?.platform==='telegram' && state.me?.testContour===true
          ? query=>lookupProduct(query,week?.shops) : undefined,
        replaceMeal:()=>{
          const {i,j}=week;closeOverlay();
          const control=root.querySelector(`[data-fm="swap"][data-day="${i}"][data-i="${j}"]`);
          if(control)control.click();else toast('Вернись в меню, чтобы выбрать другое блюдо.');
        }}:{}),
      pollNutrition:retry=>api('/api/recipes/'+encodeURIComponent(recipe.id)+'/nutrition',{signal:AbortSignal.timeout(12000),...(retry?{method:'POST',body:'{}'}:{})}),
      toast,saveMetadata:fields=>change(fields),saveNotes:notes=>change({notes}),
      collection:async()=>{await own();if(await canEdit()){active();cardWorkspaceForm(recipe,()=>recipeMemberships(recipe),week);}},
      plan:async({servings})=>{await own();if(await canEdit()){active();cardWorkspaceForm(recipe,()=>planForm(null,recipe.id,{servings}),week);}},
      groceries:async({servings})=>{
        if(week){
          closeOverlay();setRoute({view:'groceries'},{replace:true});await render();resetPageScroll();
          toast('Ингредиенты уже учтены в покупках на неделю');return;
        }
        await own();if(await canEdit()){active();cardWorkspaceForm(recipe,()=>groceriesFromRecipe(recipe.id,{servings}));}},
      edit:async()=>{await own();closeOverlay();editRecipe(recipe);},
      tags:async()=>{await own();fieldsForm('Теги рецепта','tags',(recipe.tags||[]).join(', '));},
      more:async()=>{const personal=!catalogId;const modal=cardSheet('Действия с рецептом',`<div class="form-stack"><button class="secondary" data-more="edit">Изменить рецепт</button><button class="secondary" data-more="tags">Изменить теги</button><button class="secondary" data-more="photo" ${cardDetails.hasPhoto?'':'disabled'}>Вернуть исходное фото</button>${personal?'<button class="secondary" data-more="archive">Удалить рецепт</button>':''}<p data-card-error role="alert" hidden></p></div>`);
        modal.querySelector('[data-more=edit]').onclick=async()=>{try{await own();if(modal.isConnected){closeOverlay();editRecipe(recipe);}}catch(error){toast(error.message);}};
        modal.querySelector('[data-more=tags]').onclick=()=>{unmountModal(modal);fieldsForm('Теги рецепта','tags',(recipe.tags||[]).join(', '));};
        if(personal&&recipe.status==='ready')void loadCard().then(()=>{if(modal.isConnected)modal.querySelector('[data-more=photo]').disabled=!cardDetails.hasPhoto;}).catch(()=>{});
        const archive=modal.querySelector('[data-more=archive]');
        if(archive)archive.onclick=async()=>{
          if(!await canEdit()||!modal.isConnected)return;
          closeOverlay();
          const dialog=archiveRecipeDialog(recipe);
          dialog.addEventListener('close',()=>{
            if(new URLSearchParams(location.search).get('recipe')!==recipe.id)return;
            if(ui.uncertain?.action==='collections.archiveRecipe'){closeDetailRoute();return;}
            if(recipeById(recipe.id))void openRecipe(recipe.id,false);
          },{once:true});
        };
        modal.querySelector('[data-more=photo]').onclick=async event=>{const button=event.currentTarget;button.disabled=true;try{await change({},'collections.removePhoto');if(modal.isConnected)unmountModal(modal);}catch(error){const notice=modal.querySelector('[data-card-error]');notice.textContent=error.message;notice.hidden=false;}finally{if(button.isConnected)button.disabled=false;}};
      },
      share:async({button})=>{await own();active();const markup=button.innerHTML;try{await shareRecipe(recipe,button);}finally{if(button.isConnected)button.innerHTML=markup;}},
      cook:()=>{
        const tracker=window.FamilyMenuAnalytics;
        const flow=week?.menu&&tracker?.start('instructions',week.menu);
        if(catalogId){closeOverlay();RecipeCooking.open(recipe);}else void cookFromDinnerDetail(recipe);
        if(flow){
          const step=document.querySelector('.cook-step');
          if(step)tracker.visible(flow,step);else tracker.end(flow,'cancelled');
        }
      },
      photo:async file=>{const photo=await prepareCardPhoto(file),details=await change(photo,'collections.setPhoto');return details.photo?.dataUrl;},
      nutrition:async()=>{await own();const updated=await api('/api/recipes/'+encodeURIComponent(recipe.id));if(!updated.nutrition)throw new Error('Пока не удалось рассчитать КБЖУ. Повтори попытку позже.');controller.setNutrition(updated.nutrition);},
      ask:async()=>{await own();showRecipeQuestion(recipe);}
    },initial);
    const stopCover=recipe.pendingCoverRef?watchCover(element,controller,recipe.pendingCoverRef,recipe):null;
    element.onDispose=()=>{stopCover?.();controller.dispose();};
    if(recipe.recipeViewToken)observeEngagement(sheet,recipe.recipeViewToken,engagement,true);
    RecipeAnalytics?.step('recipe');RecipeAnalytics?.observe(sheet,'screen_view','recipe',{...(chatRef?{flowId:chatRef}:{}),...(searchRef?{searchRef}:{})});
    if(!catalogId)void loadCard().catch(error=>{if(element.isConnected)toast(error.message);});
    return element;
  }
  function showRecipeQuestion(recipe){
    ui.recipeQuestions??=new Map();let current=ui.recipeQuestions.get(recipe.id);
    const element=cardSheet('Спросить о рецепте',`<p class="help">${esc(recipe.title)}</p><form class="form-stack"><label><span class="label">Твой вопрос</span><textarea class="field" maxlength="1500" required placeholder="Например, можно ли приготовить в духовке?">${esc(current?.question||'')}</textarea></label><div class="rc-chat-answer" aria-live="polite" ${current?.answer?'':'hidden'}>${esc(current?.answer||'')}</div><p data-card-error role="alert" hidden></p><button class="primary accent" type="submit">${current?.pending?'Повторить запрос':'Спросить'}</button></form>`);
    const form=element.querySelector('form'),input=form.querySelector('textarea'),button=form.querySelector('button'),answer=form.querySelector('.rc-chat-answer'),errorBox=form.querySelector('[data-card-error]');
    if(current?.pending)input.disabled=true;
    if(current?.answer&&current.flow?.done)RecipeAnalytics?.observe(answer,'workspace_action','collection',{feature:'collections',action:'collections.askRecipe',outcome:'success',flowId:current.flow.id,_started:current.flow.startedWall});
    form.onsubmit=async event=>{
      event.preventDefault();if(button.disabled)return;const question=input.value.trim();if(!question)return;
      if(!current?.pending){const flow=flowFor('collections.askRecipe');flow.inlineConfirmation=true;flow.started=performance.now();flow.startedWall=Date.now();current={question,flow,pending:true,answer:null};ui.recipeQuestions.set(recipe.id,current);actionEvent(flow,'started');}
      button.disabled=true;input.disabled=true;errorBox.hidden=true;answer.hidden=false;answer.textContent='Готовлю ответ…';
      try{
        let response;
        for(let attempt=0;attempt<20;attempt++){
          const request=await fetch('/api/recipes/'+encodeURIComponent(recipe.id)+'/card/ask',{method:'POST',headers:{authorization:window.RecipePlatform?.authHeader()||`tma ${tg?.initData||''}`,'content-type':'application/json'},body:JSON.stringify({operationId:current.flow.id,question:current.question}),signal:AbortSignal.timeout(30000)});
          response=await request.json().catch(()=>null);
          if(!request.ok)throw Object.assign(new Error(response?.error||'Связь прервалась. Повтори запрос.'),{confirmed:response?.operationId===current.flow.id&&(typeof response?.replayed==='boolean'||response?.started===false),status:request.status});
          if(!response||response.operationId!==current.flow.id)throw new Error('Ответ не подтверждён. Повтори запрос.');
          if(response.status==='completed')break;
          if(response.status!=='pending')throw new Error('Сервер не подтвердил результат. Повтори запрос.');
          if(!element.isConnected)return;await new Promise(resolve=>setTimeout(resolve,Math.max(1000,Math.min(2500,response.retryAfterMs||1500))));
        }
        if(response?.status!=='completed')throw new Error('Ответ ещё готовится. Повтори запрос.');
        current.pending=false;current.answer=response.answer;current.flow.done=true;
        if(element.isConnected){answer.textContent=response.answer;RecipeAnalytics?.observe(answer,'workspace_action','collection',{feature:'collections',action:'collections.askRecipe',outcome:'success',flowId:current.flow.id,_started:current.flow.startedWall});}
      }catch(error){actionEvent(current.flow,'error');if(error.confirmed)current.pending=false;if(element.isConnected){answer.hidden=true;errorBox.textContent=error.message;errorBox.hidden=false;}}
      finally{if(element.isConnected){button.disabled=false;input.disabled=current.pending;button.textContent=current.pending?'Повторить запрос':'Спросить';}}
    };
  }
  function beginWelcome(params,origin='chat'){
    const goal=window.__recipePlatform?.welcomeGoals?.find(g=>g.view===params.get('view') && g.entry===params.get('entry'));
    if(!goal || params.has('recipe') || params.has('chatRef')){ui.welcome=null;return null;}
    if(ui.welcome?.entry!==goal.entry){
      if(goal.view==='discover'){
        ui.catalogRevision++;
        ui.pendingCatalog=null;ui.catalogBusy=false;ui.catalog=null;ui.catalogError='';
        ui.chatFlow=null;ui.chatRetry=null;ui.catalogFilter=null;ui.catalogBrowse=false;
        ui.catalogQuery='';ui.discoverySelected={};ui.catalogPage=1;
      }
      ui.welcome={...goal,id:crypto.randomUUID(),started:Date.now(),pendingProducts:goal.entry==='products'};
      welcomeEvent(ui.welcome,origin);
    }
    return ui.welcome;
  }
  function welcomeEvent(visit,phase,element){
    if(!visit || visit!==ui.welcome)return;
    const data={flowId:visit.id,goal:visit.entry,phase};
    if(element)window.RecipeAnalytics?.observe(element,'welcome_path','other',{...data,_started:visit.started});
    else window.RecipeAnalytics?.event('welcome_path','other',data);
  }
  function openWelcomeProducts(){
    if(!ui.welcome?.pendingProducts || ui.section!=='discover')return;
    const group=ui.discoveryGroups.find(g=>g.id==='include');
    if(!group)return;
    ui.welcome.pendingProducts=false;
    openDiscovery(group,ui.welcome);
  }
  function socialWelcome(){
    const route={view:'collection',entry:'social'};
    const back=()=>history.back();
    const push=panel=>setRoute(route,{historyState:{socialPanel:panel}});
    const show=panel=>{closeOverlay();push(panel);socialWelcome();};
    if(!history.state?.socialPanel){
      setRoute(route,{replace:true,historyState:{socialPanel:'collection'}});
      for(const panel of ['sources','form','guide'])push(panel);
    }
    if(document.querySelector('.overlay'))return;
    switch(history.state.socialPanel){
      case 'sources':chooseImportSource(source=>{
        if(source==='social')show('form');
        else {closeOverlay();importSheet(source);}
      },back);break;
      case 'form':{
        const visit=ui.welcome;
        importSheet('social',{back,draftUrl:visit.socialInput,forward:value=>{visit.socialInput=value;show('guide');}});
        delete visit.socialInput;
        break;
      }
      case 'guide':showForwardGuide(back);break;
    }
  }
  const previousRecipeDetail=recipeDetail;
  recipeDetail=function(recipe,options={}){
    const view=new URLSearchParams(location.search).get('view');
    if(options.shared||options.suggestion||view==='request'||recipe.previewOnly||state.payment?.firstRecipe?.awaitingTrial&&!state.payment.active&&!(recipe.publicCatalogSaved&&publicCatalogRecipeReadable(recipe.id)))return previousRecipeDetail(recipe,options);
    if(/^(seed|dinner):/.test(recipe.id))return previousRecipeDetail(recipe,options);
    const entry=oneMenu()&&view==='meal-plan'?plannedEntries().find(row=>row.id===ui.openEntry&&row.recipeId===recipe.id):null;
    ui.openEntry=null;
    if(entry){
      const ctx=ui.weekContext||{};
      return showReferenceCard(recipe,{...options,week:{entry:true,day:new Date(entry.date+'T00:00:00Z').toLocaleDateString('ru-RU',{weekday:'long',timeZone:'UTC'}),
        meal:({breakfast:'Завтрак',lunch:'Обед',dinner:'Ужин',snack:'Перекус'})[entry.meal],servings:entry.servings||recipe.servings,
        price:ctx.byEntry?.[entry.id],shops:ctx.shops}});
    }
    return showReferenceCard(recipe,options);
  };
  render=async function(){ui.disposePlanner?.();ui.disposePlanner=null;const params=new URLSearchParams(location.search);let view=params.get('view');
    ui.disposeFamily?.();ui.disposeFamily=null;
    if(view!=='discover'){
      if(ui.chatPending && ui.catalogRevision===ui.chatPending){ui.catalogRevision++;ui.catalogBusy=false;ui.catalogBrowse=false;}
      ui.chatFlow=null;ui.chatRetry=null;
    }
    const visit=beginWelcome(params);
    if(oneMenu() && ['profile','family-menu','menu-setup'].includes(view)){
      if(view==='family-menu')ui.weekChosen=false;
      return mountWeek(view==='profile'?'profile':view==='menu-setup'?'setup':'week',view==='family-menu'&&params.get('entry')==='family');
    }
    if(view==='family-menu'){
      const maxFamily=state.me?.platform==='max';
      if (!state.me?.testContour && !state.me?.familyAccess && params.get('entry')!=='family') {
        setRoute({view:'meal-plan'},{replace:true});return render();
      }
      window.ImportFailuresView?.clear();root.classList.remove('import-failures');
      ui.section='family-menu';ui.detailRevision++;ui.navigation=null;
      setMarkup('<main class="fm" aria-label="Семейное меню"></main>');
      const leave=()=>{setRoute({view:'meal-plan'},{replace:true});void render();resetPageScroll();};
      if(!window.FamilyMenu){toast('Не удалось загрузить семейное меню. Попробуй ещё раз.');leave();return;}
      const main=root.querySelector('.fm'), tracking=window.FamilyMenuAnalytics;
      const priceFlow=tracking?.start('prices');
      main.textContent='Загружаем цены в Москве…';
      const needsAccess=maxFamily || state.me?.platform==='telegram';
      const [priceResult,accessResult]=await Promise.allSettled([
        maxFamily?null:api('/api/family-menu/prices',{signal:AbortSignal.timeout(8000)}),
        needsAccess?api('/api/family-menu/access',{signal:AbortSignal.timeout(8000)}):null
      ]);
      const result=maxFamily?accessResult.value?.prices:priceResult.value,prices=result?.region==='Москва'&&Array.isArray(result.stores)?result:null;
      const access=accessResult.value?.access;
      if(!main.isConnected||main!==root.querySelector('.fm')){tracking?.end(priceFlow,'cancelled');return;}
      if(needsAccess&&(!state.me?.testContour||params.get('entry')==='family')&&!access){
        tracking?.end(priceFlow,'error');
        main.innerHTML='<p>Не удалось открыть оплаченное меню. Проверьте подключение и срок доступа.</p><button class="fm-primary" type="button">Попробовать ещё раз</button>'+menuHelp;
        main.querySelector('button').onclick=()=>void render();
        return;
      }
      ui.disposeFamily=window.FamilyMenu.mount(main,{me:state.me,ico,esc,num,leave,prices,access});
      if(prices)tracking?.visible(priceFlow,main);else tracking?.end(priceFlow,'error');
      return;
    }
    if(view==='discover'&&!params.has('recipe')&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(params.get('chatRef')||'')){
      return chatDiscovery(params.get('chatRef'),/^[a-z0-9_-]{1,100}$/i.test(params.get('dish')||'')?params.get('dish'):null,params.get('generated')==='1');
    }
    if(visit){
      if(visit.entry==='social'){
        recipesPage();
        return socialWelcome();
      }
      if(visit.entry==='draft'){
        await planner();
        if(!visit.opened){visit.opened=true;autoPlan(visit);}
      }else{
        discover();
        if(visit.entry==='products') openWelcomeProducts();
        else if(!visit.opened){
          visit.opened=true;
          const input=root.querySelector('#r-catalog-search');
          input.focus();
          welcomeEvent(visit,'shown',input);
        }
      }
      return;
    }
    const entry=params.get('entry');
    if(view==='discover' && entry==='catalog' && !params.has('recipe') && !ui.catalogEntry){
      ui.catalogEntry='pending';
      ui.chatFlow=null;ui.catalogFilter=null;
      applyDiscovery({},'',null,false);
      const dish=params.get('dish');
      if(/^[a-z0-9][a-z0-9-]{0,99}$/.test(dish||'')){
        setRoute({view:'discover',entry:'catalog'},{replace:true});
        await showCatalog(dish,true);
      }
      return;
    }
    if(view==='discover' && !params.has('recipe') && ['today','dish'].includes(entry)){
      discover();
      const form=root.querySelector('#r-catalog-form');
      if(entry==='today'){
        const content=root.querySelector('#r-catalog-content');
        form.before(content);
        window.RecipeAnalytics?.observe(content.querySelector('.r-feature h2'),'screen_view','goal_today');
      }else{
        const input=form.querySelector('input');
        input.focus();
        window.RecipeAnalytics?.observe(input,'screen_view','goal_dish');
      }
      return;
    }
    if(view==='import-errors'){return window.ImportFailuresView.render(root,api,()=>{setRoute({view:'collection'});void render();});}window.ImportFailuresView?.clear();root.classList.remove('import-failures');if(view==='menu'){params.set('view','collection');setRoute(Object.fromEntries(params),{replace:true});view='collection';}ui.detailRevision++;if(['meal-plan','groceries','discover'].includes(view)){await ({ 'meal-plan':planner,groceries,discover })[view]();const recipeId=new URLSearchParams(location.search).get('recipe');if(recipeId)await openRecipe(recipeId,false);return;}if(['collection',null,''].includes(view)){await oldRender();return;}root.classList.remove('review-shell');await oldRender();};
  root.addEventListener('click',async event=>{const el=event.target.closest('button,a[data-review]');if(!el||!root.contains(el)||!root.classList.contains('review-shell'))return;if(el.dataset.reviewView){ui.book=null;ui.query='';ui.detailRevision++;ui.navigation=null;setRoute({view:el.dataset.reviewView});await render();resetPageScroll();if(el.dataset.reviewView!=='discover'&&el.dataset.reviewView!=='profile'&&!ui.saving&&!ui.uncertain)void ensureWorkspace(true).catch(()=>{});return}const a=el.dataset.review;if(!a)return;try{switch(a){
    case 'welcome-change':
      choiceDialog('С чем тебе помочь?',window.__recipePlatform.welcomeGoals.map(({text,view,entry})=>({label:text,run:()=>{
        ui.welcome=null;
        setRoute({view,entry});
        beginWelcome(new URLSearchParams(location.search),'switch');
        void render();
        resetPageScroll();
      }})));
      break;
    case 'tab':ui.tab=el.dataset.tab;ui.book=null;ui.query='';recipesPage();break;
    case 'sort':ui.sort=!ui.sort;recipesPage();break;case 'layout':ui.list=!ui.list;recipesPage();break;
    case 'book':ui.book=el.dataset.book;ui.query='';recipesPage();resetPageScroll();break;
    case 'all-books':ui.book=null;ui.query='';recipesPage();break;
    case 'recipe':await openRecipe(el.dataset.recipeId,true);break;
    case 'forward-guide':showForwardGuide();break;
    case 'import':chooseImportSource();break;
    case 'retry-menu':ui.calendar=null;await render();break;
    case 'menu-test-quote':if(calendar().testQuote){ui.fromProfile=ui.section==='profile';mountWeek('estimate');resetPageScroll();}break;
    case 'menu-edit':ui.fromProfile=ui.section==='profile';setRoute({view:'menu-setup'});await render();resetPageScroll();break;
    case 'menu-billing':openOffer();break;
    case 'menu-feedback':setRoute({view:'feedback'});await render();break;
    case 'profile':settingsSheet();break;
    case 'quick':importSheet();break;
    case 'new-book':if(await canEdit())collectionForm();break;
    case 'delete-book':{
      const id=el.dataset.book;
      if(await canEdit()){
        const book=ui.workspace.collections.find(item=>item.id===id);
        if(book)confirmCollectionDeletion(book);
        else toast('Подборка уже удалена.');
      }
      break;
    }
    case 'manage-book':if(await canEdit()){const book=ui.workspace.collections.find(item=>item.id===ui.book);if(book)manageCollection(book);else toast('Подборка уже удалена.');}break;
    case 'recipe-actions':if(await canEdit()){const recipe=recipeById(el.dataset.recipeId);if(recipe)recipeChoices(recipe);}break;
    case 'previous-week':ui.week--;ui.trip=0;planner();break;case 'next-week':ui.week++;ui.trip=0;planner();break;
    case 'plan-settings':if(await canEdit())choiceDialog('Моё меню',[...(oneMenu()?[{label:'Семья и предпочтения',run:()=>{ui.fromProfile=false;setRoute({view:'menu-setup'});void render();}},{label:'Добавить блюдо или заметку',run:()=>choosePlanRecipe()}]:[]),{label:'Перейти к этой неделе',run:()=>{ui.week=0;planner();}},{label:oneMenu()?'Подобрать ужины на свободные дни':'Умный план на неделю',run:autoPlan},{label:'Продукты из выбранной недели',run:groceriesFromPlan}]);break;
    case 'plan-add':if(await canEdit())choosePlanRecipe(el.dataset.date||null);break;
    case 'plan-magic':if(await canEdit())autoPlan();break;
    case 'family-menu':setRoute({view:'family-menu'});await render();resetPageScroll();break;
    case 'plan-shopping':case 'plan-groceries':if(await canEdit())groceriesFromPlan();break;
    case 'plan-tip-dismiss':ui.planTipDismissed=true;try{localStorage.setItem('recipe-menu-swipe-tip:'+state.me.id,'hidden');}catch{}planner();break;
    case 'plan-type':if(await canEdit()){const entry=ui.workspace.plan.find(item=>item.id===el.dataset.entryId);if(entry)planForm(entry,null,{mode:entry.kind==='note'||!entry.recipeAvailable?'type':undefined});}break;
    case 'plan-cooked':if(await canEdit()){const entry=ui.workspace.plan.find(item=>item.id===el.dataset.entryId);if(entry&&entry.kind!=='note')await mutate(flowFor('plan.update'),{entryId:entry.id,cooked:!entry.cooked});}break;
    case 'plan-grocery':if(oneMenu()){groceriesFromPlan();break;}if(await canEdit()){const entry=ui.workspace.plan.find(item=>item.id===el.dataset.entryId);if(entry?.recipeAvailable&&entry.kind!=='note')groceriesFromPlan([entry.id]);}break;
    case 'plan-open':{const entry=ui.workspace?.plan.find(item=>item.id===el.dataset.entryId);if(entry?.recipeAvailable){ui.openEntry=entry.id;await openRecipe(entry.recipeId,true);}break;}
    case 'edit-plan':if(await canEdit()){const entry=ui.workspace.plan.find(item=>item.id===el.dataset.entryId);if(entry)planForm(entry);}break;
    case 'remove-plan':if(await canEdit()){const entry=ui.workspace.plan.find(item=>item.id===el.dataset.entryId);if(entry)formDialog({title:'Убрать запись из меню?',action:'plan.delete',submit:'Убрать запись',body:`<p>${esc(entry.kind==='note'?entry.note:entry.recipe?.title||'Недоступный рецепт')}</p><p class="r-field-hint">${esc(entry.date)} · ${esc(meals[entry.meal]||'Без типа')}. Связанные продукты в покупках будут обновлены.</p>`,read:()=>({entryId:entry.id})});}break;
    case 'shopping-add':if(await canEdit())shoppingChoices();break;
    case 'shopping-sources':if(await canEdit())sourceChoices();break;
    case 'shopping-source':if(await canEdit())sourceChoices(el.dataset.sourceId);break;
    case 'shopping-remove-source':if(await canEdit()){const source=ui.workspace.groceries.sources.find(item=>item.id===el.dataset.sourceId);if(source)removeGrocerySource(source);}break;
    case 'shopping-collapse':ui.groceryCollapsed=!ui.groceryCollapsed;groceries();break;
    case 'shopping-sort':shoppingSort();break;
    case 'shopping-share':await shareGroceries();break;
    case 'shopping-more':if(await canEdit())shoppingMore();break;
    case 'item-actions':if(await canEdit()){const item=ui.workspace.groceries.items.find(row=>row.id===el.dataset.itemId);if(item)itemChoices(item);}break;
    case 'check-item':if(await canEdit()){const item=ui.workspace.groceries.items.find(row=>row.id===el.dataset.itemId);if(item)await mutate(flowFor('groceries.setChecked'),{itemId:item.id,checked:!item.checked});}break;
    case 'clear-checked':if(await canEdit())clearBought();break;
    case 'reload-workspace':await ensureWorkspace(true);break;
    case 'retry-workspace-operation':if(ui.uncertain&&!ui.saving){const flow=ui.uncertain;await mutate(flow,null);if(flow.payload?.smartWeek){void refresh().then(redrawWorkspace).catch(()=>{});}else if(flow.action==='collections.saveCatalog'){await refresh();flow.inlineConfirmation=false;redrawWorkspace();actionEvent(flow,'success');}else if(flow.groceryCompletion){closeOverlay();ui.cardReturn=null;flow.inlineConfirmation=false;showGroceryResult();actionEvent(flow,'success');}}break;
    case 'catalog-prev':case 'catalog-next':ui.catalogPage=Math.max(1,Math.min(ui.catalog.pages,ui.catalogPage+(a==='catalog-next'?1:-1)));void loadCatalog(true,true);break;
    case 'discovery-filter':{const group=ui.discoveryGroups.find(g=>g.id===el.dataset.group);if(group)openDiscovery(group);break;}
    case 'discovery-alternative':{
      const alt=ui.catalog?.alternative;
      if(!alt)break;
      ui.alternativeNext=true;
      applyDiscovery(ui.discoverySelected,alt.query,null,false);
      break;
    }
    case 'discovery-relax':if(ui.catalog?.suggestion)applyDiscovery(ui.discoverySelected,ui.catalogQuery,ui.catalog.suggestion,false);break;
    case 'generate-dish':await generationAction(el);break;
    case 'discovery-edit':{const field=root.querySelector('#r-catalog-search');field?.focus();field?.select();break;}
    case 'library-search-catalog':{const q=ui.query.trim();ui.chatFlow=null;ui.catalogFilter=null;ui.discoverySelected={};setRoute({view:'discover'});applyDiscovery({},q,null,false);break;}
    case 'discovery-clear':ui.discoverySelected={};ui.catalogFilter=null;ui.catalogBrowse=false;ui.catalogQuery=root.querySelector('#r-catalog-search').value.trim();ui.catalog=null;ui.catalogBusy=true;discover();void loadCatalog(true);break;
    case 'chip':ui.catalogFilter=ui.catalogFilter===el.dataset.chip?null:el.dataset.chip;ui.catalogBrowse=false;ui.catalogQuery=root.querySelector('#r-catalog-search').value.trim();ui.catalog=null;ui.catalogBusy=true;discover();void loadCatalog(true);break;
    case 'retry-catalog':if(ui.chatRetry){void chatDiscovery(ui.chatRetry);break;}ui.catalogError='';ui.catalog=null;void loadCatalog(true);break;
    case 'pick-more':{
      const extra=root.querySelector('#rp-extra');
      if(!extra||!ui.catalog?.picks)break;
      ui.pickExpanded=!ui.pickExpanded;extra.hidden=!ui.pickExpanded;
      el.setAttribute('aria-expanded',String(ui.pickExpanded));
      el.textContent=ui.pickExpanded?'Скрыть остальные рецепты':'Показать ещё '+num(ui.catalog.total,['рецепт','рецепта','рецептов']);
      if(ui.pickExpanded)pickEvent('more');
      break;
    }
    case 'catalog-recipe':await showCatalog(el.dataset.recipeId);break;
    case 'catalog-save':await saveCatalogHere(el.dataset.recipeId,el);break;
    case 'catalog-share':{const url=new URL('/dinner/'+encodeURIComponent(el.dataset.recipeId),location.origin).href;try{if(navigator.share)await navigator.share({url});else{await navigator.clipboard.writeText(url);toast('Ссылка скопирована')}}catch(error){if(error.name!=='AbortError')toast('Открой рецепт и скопируй ссылку на него')}break;}
  }}catch(error){toast(error.message||'Не удалось выполнить действие.');}});
  root.addEventListener('input',event=>{if(event.target.id==='r-library-search'){ui.query=event.target.value;const list=root.querySelector('#r-library-items');if(list){list.innerHTML=libraryItems();root.querySelector('.r-collection-onboarding')?.remove();list.insertAdjacentHTML('beforebegin',collectionOnboarding());}}});
  root.addEventListener('submit',event=>{if(event.target.id==='r-catalog-form'){event.preventDefault();const field=root.querySelector('#r-catalog-search');field.blur();ui.catalogQuery=field.value.trim();ui.catalogBrowse=false;ui.catalog=null;void loadCatalog(true);}});
  window.RecipeReview={beginWelcome,welcomeError:()=>welcomeEvent(ui.welcome,'error'),forwardGuide:(phase,el)=>{
    if(ui.welcome?.entry==='social') welcomeEvent(ui.welcome,phase,el);
  },version:'workspace-4',resetView:()=>{ui.tab='books';ui.book=null;ui.query='';setRoute({view:'collection'});return render();}};
  // Only authenticate after the complete workspace and MAX SDK are both available.
  if (window.maxEntry) {
    window.maxEntry(sdk => { tg = sdk; void boot(); });
    return;
  }
  // A direct browser opening provides the same honest entry error as the regular Mini App.
  if(!tg?.initData){const landing=document.querySelector('#landing');if(landing)landing.hidden=true;root.hidden=false;root.innerHTML=`<main class="outside"><div class="brand-mark">Р</div><h1>Открой приложение в боте</h1><p>Нажми кнопку «Меню» в ${esc(window.RecipePlatform?.label||'Telegram')}.</p><a class="primary accent" href="${esc(window.RecipePlatform.botUrl())}">Открыть бота</a></main>`;window.__miniRendered=true;}
})();
