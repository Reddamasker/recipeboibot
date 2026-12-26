import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID,randomBytes} from 'node:crypto';
import {runInNewContext} from 'node:vm';
const source=name=>readFileSync(new URL('../src/family-web/'+name,import.meta.url),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));

async function openOrder({missing=false,blocked=false}={}){
  const id=randomUUID(),checkoutKey=randomBytes(32).toString('hex');
  const storage=new Map([['fw-checkout:latest',id],['fw-checkout:'+id,checkoutKey]]);
  const api=[],redirects=[],timers=[],nodes=new Map(), listeners={};
  let saved=null, fail=false;
  function element(tag){
    return {tag,style:{},children:[],classList:{add(...keys){this.keys=keys;}},
      replaceChildren(){this.children=[];},append(el){this.children.push(el);},prepend(el){this.children.unshift(el);},
      addEventListener(name,fn){this[name]=fn;},showModal(){this.open=true;},close(){this.open=false;},
      setAttribute(k,v){this[k]=v;},focus(){this.focused=true;}};
  }
  const get=selector=>{
    if(!nodes.has(selector))nodes.set(selector,element(selector));
    return nodes.get(selector);
  };
  const ctx={
    familyPageMode:'live',window:{addEventListener(name,fn){listeners[name]=fn;}},crypto:{randomUUID},
    document:{querySelector:get,querySelectorAll:()=>[],createElement:element},
    location:{origin:'https://dishfinder.ru',search:'?return='+id,assign(url){if(blocked)throw Error('blocked');redirects.push(url);}},
    sessionStorage:{getItem:k=>missing?null:storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    URLSearchParams,AbortSignal,setTimeout:fn=>timers.push(fn),history:{replaceState(){}},
    fetch:async(path,config)=>{
      assert.equal(config.credentials,'omit');
      assert.equal(config.referrerPolicy,'no-referrer');
      assert.equal(config.redirect,'error');
      assert.equal(config.method,'POST');
      const body=JSON.parse(config.body);
      assert.equal(body.id,id);
      assert.equal(body.checkoutKey,checkoutKey);
      api.push({path,body});
      if(path==='/api/family-menu/status')return Response.json({status:'paid',id,priceRub:200,mode:'live',platform:'max',
        botUrl:'https://max.ru/id500912857935_bot?start=fl_'+'z'.repeat(43)});
      assert.equal(path,'/api/family-menu/support');
      if(fail)return Response.json({}, {status:503});
      if(body.action==='submit')saved={number:'AC0132E4AB',status:'open'};
      if(saved&&body.action==='status')saved={...saved,status:'answered',reply:'Попробуйте ещё раз <b>здесь</b>'};
      return Response.json({support:saved});
    }
  };
  runInNewContext(source('checkout.js'),ctx);
  await settle();
  const click=async text=>{
    const button=get('#pay-actions').children.find(el=>el.textContent===text);
    assert.ok(button,'missing button '+text);
    await button.click();
    await settle();
  };
  return {api,redirects,click,runTimers:()=>timers.splice(0).forEach(fn=>fn()),get,listeners,
    fail:value=>{fail=value;},title:()=>get('#pay-title').textContent,description:()=>get('#pay-message').textContent};
}

test('help stops a pending launch, protects the order on return and preserves the same answer and request key',async()=>{
  const page=await openOrder();
  assert.match(page.description(),/support@dishfinder\.ru/);
  const fallback=page.get('#pay-message').children.at(-1);
  assert.equal(fallback.href,'https://dishfinder.ru/help');
  assert.equal(fallback.rel,'noopener noreferrer');
  await page.click('Нужна помощь');
  page.runTimers();
  assert.deepEqual(page.redirects,[]);
  assert.equal(page.api.at(-1).body.action,'open');
  await page.click('Не открывается меню');
  assert.match(page.title(),/Обращение №AC0132E4AB/);
  assert.match(page.description(),/Повторно платить не нужно/);
  await page.click('Добавить подробности');
  const field=page.get('#pay-actions').children[0];
  assert.equal(field.tag,'textarea');
  assert.match(field.className,/ym-disable-keys/);
  field.value='Экран остался белым';
  page.fail(true);
  await page.click('Отправить');
  assert.match(page.title(),/Не удалось/);
  assert.match(page.description(),/support@dishfinder\.ru/);
  const retry=page.api.at(-1);
  assert.equal(retry.body.message,field.value);
  page.fail(false);
  await page.click('Повторить');
  assert.deepEqual(page.api.at(-1),retry);
  await page.click('Обновить статус');
  assert.match(page.description(),/Получен ответ/);
  assert.match(page.description(),/<b>здесь<\/b>/);
  assert.equal(page.get('#pay-message').innerHTML,undefined);
  page.listeners.pageshow({persisted:true});
  await settle();
  page.runTimers();
  assert.deepEqual(page.redirects,[]);
  assert.equal(page.api.filter(row=>row.path.endsWith('status')).length,1);
  await page.click('Проверить заказ');
  page.runTimers();
  assert.equal(page.redirects.length,1);
});

test('blocked MAX transition still offers help, missing browser key only offers offline contact',async()=>{
  const page=await openOrder({blocked:true});
  page.runTimers();
  assert.match(page.title(),/Не удалось открыть MAX/);
  await page.click('Нужна помощь');
  await page.click('Оплатил, доступа нет');
  assert.equal(page.api.at(-1).body.category,'paid_no_access');
  const noKey=await openOrder({missing:true});
  assert.equal(noKey.api.length,0);
  assert.match(noKey.description(),/support@dishfinder\.ru/);
  assert.ok(!noKey.get('#pay-actions').children.some(b=>b.textContent==='Нужна помощь'));
});

test('returning from a failed external app launch does not start a redirect loop',async()=>{
  const page=await openOrder();
  page.runTimers();
  assert.equal(page.redirects.length,1);
  page.listeners.pageshow({persisted:true});
  await settle();
  page.runTimers();
  assert.equal(page.redirects.length,1);
  assert.match(page.description(),/Если MAX не открылся/);
  await page.click('Нужна помощь');
  assert.equal(page.title(),'Что случилось?');
});

test('asking for help while the payment iframe loads cancels it, with no second payment',async()=>{
  let load, starts=0,active=true;
  const state={familyPageMode:'live',location:{origin:'https://dishfinder.ru'},window:{
    addEventListener(){},removeEventListener(){},Robokassa:{StartPayment(){starts++;}}},
    document:{visibilityState:'visible',head:{append(s){load=s.onload;}},createElement:()=>({}),removeEventListener(){}},
    setTimeout,clearTimeout,performance};
  runInNewContext(source('cashbox.js'),state);
  const opening=state.startFamilyCashbox({id:randomUUID(),checkoutKey:'a'.repeat(64)},{
    priceRub:200,live:true,active:()=>active,request:async()=>({Shp_contour:'production',InvId:'800000000001',OutSum:'200.00'}),
    pay:{open:true,close(){}},panel(){},resume(){},track(){},back:[],validOrder:()=>true,onHelp(){}});
  active=false;
  load();
  await opening;
  assert.equal(starts,0);
});

test('opening backup help cancels only automatic navigation. Manual return to MAX still works',async()=>{
  const page=await openOrder();
  page.get('#pay-message').children.at(-1).click();
  page.runTimers();
  assert.deepEqual(page.redirects,[]);
  await page.click('Перейти в MAX');
  assert.equal(page.redirects.length,1);
});

test('existing family payment markup supports the contact before checkout and help without a template update',()=>{
  const html=source('savings.html');
  for(const id of ['payment','pay-message','pay-title','pay-actions'])assert.ok(html.includes('id="'+id+'"'));
  assert.ok(source('quiz.js').includes('mailto:support@dishfinder.ru'));
  assert.ok(source('cashbox.js').includes("contact.append('Нужна помощь',address)"));
  assert.ok(!source('checkout.js').includes('innerHTML'));
});

test('reload and network return recheck a single existing order, hidden tabs and help are respected',async()=>{
  const id=randomUUID(),key='b'.repeat(64),listeners={},nodes={},timers=new Map();
  const storage=new Map([['fw-checkout:latest',id],['fw-checkout:'+id,key]]);
  const get=k=>nodes[k]??={style:{},addEventListener(){},showModal(){this.open=true;},replaceChildren(){},append(){}};
  let requests=0,issued=false,n=0;
  const ctx={familyPageMode:'live',window:{addEventListener:(k,fn)=>listeners[k]=fn},
    document:{visibilityState:'hidden',addEventListener:(k,fn)=>listeners[k]=fn,querySelector:get,querySelectorAll:()=>[],createElement:()=>get('button')},
    location:{origin:'https://dishfinder.ru',search:''},URLSearchParams,AbortSignal,
    sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    setTimeout:fn=>{timers.set(++n,fn);return n;},clearTimeout:k=>timers.delete(k),
    fetch:async(path,config)=>{
      assert.equal(path,'/api/family-menu/status');assert.equal(JSON.parse(config.body).checkoutKey,key);requests++;
      return Response.json({status:issued?'paid':'pending',id,priceRub:200,mode:'live',botUrl:'https://t.me/Recipeboibot?start=fl_'+'z'.repeat(43)});
    }};
  const run=async()=>{const jobs=[...timers.values()];timers.clear();for(const f of jobs)f();await settle();};
  runInNewContext(source('checkout.js'),ctx);
  await run();assert.equal(requests,0);
  ctx.document.visibilityState='visible';listeners.visibilitychange();listeners.online();listeners.focus();
  await run();assert.equal(requests,1);
  issued=true;listeners.pageshow({persisted:true});listeners.online();await run();
  assert.equal(requests,2);assert.equal(get('#pay-title').textContent,'Ваше меню готово');
});

test('standalone help displays the same support address as its email link even when the app is down',()=>{
  const html=readFileSync(new URL('../deploy/support-page/index.html',import.meta.url),'utf8');
  const address='support@dishfinder.ru';
  assert.ok(html.includes('<p class="address">'+address+'</p>'));
  const links=[...html.matchAll(/href="mailto:([^"?]+)(?:\?[^"]*)?"/g)];
  assert.deepEqual(links.map(match=>match[1]),[address]);
  assert.doesNotMatch(html,/<(?:script|iframe|form|img)\b/i);
  assert.ok(source('cashbox.js').includes(address));
});
