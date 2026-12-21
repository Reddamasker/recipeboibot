import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';

const script=readFileSync(new URL('../src/family-web/cashbox.js',import.meta.url),'utf8');

async function attempt({broken=false,hidden=false,internal=false,priceRub=200,live=false,changes={},paid=false}={}){
  const events=[],listeners={},frame={isConnected:true,remove(){this.isConnected=false;},getBoundingClientRect:()=>({height:600})};
  const page={clock:0,events,panels:[],listeners,resumed:0};
  const pay={open:true,close(){this.open=false;},querySelectorAll:()=>Array.from({length:10},()=>({isConnected:true}))};
  const document={visibilityState:hidden?'hidden':'visible',head:{append(s){if(broken)s.onerror();else s.onload();}},
    body:{append(){}},getElementById:()=>frame,createElement:()=>({append(){},remove(){}}),
    addEventListener:(name,fn)=>listeners[name]=fn,removeEventListener:name=>delete listeners[name]};
  page.visible=(visible,at)=>{page.clock=at;document.visibilityState=visible?'visible':'hidden';listeners.visibilitychange?.();};
  const ctx={familyPageMode:live?'live':'test',location:{origin:live?'https://dishfinder.ru':'https://recipeboibot-test.89-223-123-75.sslip.io'},document,
    crypto:{randomUUID},AbortSignal,setTimeout,clearTimeout,performance:{now:()=>page.clock},requestAnimationFrame:fn=>fn(),
    getComputedStyle:()=>({visibility:'visible'}),addEventListener:document.addEventListener,removeEventListener:document.removeEventListener,
    familyTrack:internal?undefined:()=>{},Robokassa:{StartPayment(fields,callbacks){frame.isConnected=true;page.complete=callbacks.onComplete;},ClosePaymentForm(){}},
    fetch:async(_,init)=>{events.push(JSON.parse(init.body));return {ok:true};}};
  ctx.window=ctx;
  runInNewContext(script,ctx);
  await ctx.startFamilyCashbox({id:randomUUID(),checkoutKey:'a'.repeat(64)},{
    live,priceRub,request:async path=>path.endsWith('status')?{status:paid?'paid':'pending'}:{
      ...(live?{Shp_contour:'production',InvId:'800000000001'}:{IsTest:'1',Shp_contour:'test',InvId:'900000000001'}),
      OutSum:'200.00',...changes},
    panel:(title,desc,buttons)=>{pay.open=true;page.panels.push({title,buttons});},
    pay,back:['Назад',()=>{}],resume:()=>page.resumed++,track:()=>{},validOrder:()=>true});
  return page;
}

test('live widget checks the signed order shape and skips the question after server confirmation',async()=>{
  for(const changes of [{IsTest:'1'},{IsTest:'0'},{InvId:'900000000001'},{Shp_contour:'test'},{OutSum:'1.00'},{Recurring:'true'}]){
    const invalid=await attempt({live:true,changes});
    assert.equal(invalid.complete,undefined);
    assert.equal(invalid.events.at(-1).value,'fields');
  }
  assert.equal((await attempt({live:true,changes:{OutSum:'349.00'}})).complete,undefined);
  assert.equal((await attempt({live:true,priceRub:349})).complete,undefined);
  assert.equal(typeof (await attempt({live:true,priceRub:349,changes:{OutSum:'349.00'}})).complete,'function');
  const paid=await attempt({live:true,paid:true});
  await paid.complete({status:'close',paymentStarted:true});
  assert.equal(paid.resumed,1);
  assert.deepEqual(paid.events.map(e=>e.action),['launch','window','close']);
  const retry=await attempt({live:true});
  await retry.complete({status:'close',paymentStarted:false});
  await retry.panels.at(-1).buttons.find(([label])=>label==='Вернуться к оплате')[1]();
  assert.equal(new Set(retry.events.map(e=>e.run)).size,2);
  assert.equal(retry.events.at(-1).action,'window');
});

test('test widget excludes hidden time, ignores duplicate callbacks and allows skipping the question',async()=>{
  const a=await attempt();
  a.visible(false,1300);a.visible(true,9900);a.clock=10500;
  await a.complete({status:'close',paymentStarted:true});
  await a.complete({status:'success'});
  assert.equal(a.resumed,0);
  assert.deepEqual(a.events.map(e=>e.action),['launch','window','close','survey']);
  assert.equal(a.events[2].elapsed,1900);
  assert.equal(a.events[2].value,'started');
  a.panels.at(-1).buttons.find(([label])=>label==='Пропустить')[1]();
  assert.equal(a.events.at(-1).value,'skip');
  assert.equal(new Set(a.events.map(e=>e.run)).size,1);
});
test('hidden and internal visits, provider failures, script errors and unverified success',async()=>{
  assert.equal((await attempt({hidden:true})).events.length,0);
  const internal=await attempt({internal:true});
  await internal.complete({status:'close',paymentStarted:false});
  assert.equal(internal.events.length,0);
  const broken=await attempt({broken:true});
  assert.equal(broken.events.at(-1).value,'sdk');
  assert.match(broken.panels.at(-1).buttons[0][0],/Робокассы/);
  const fail=await attempt();
  await fail.complete({status:'fail'});
  assert.equal(fail.events.at(-1).action,'fail');
  const success=await attempt();
  await success.complete({status:'success'});
  assert.equal(success.resumed,1);
  assert.equal(success.events.at(-1).action,'success');
  assert.ok(!success.events.some(e=>e.action==='paid'));
});
