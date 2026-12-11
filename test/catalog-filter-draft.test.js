import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {discoveryGroups} from '../src/catalog-discovery.js';

const source=fs.readFileSync('public/review/recime-20261109/discovery.js','utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));

function sheet(){
  const nodes=new Map(),timers=new Map(),requests=[],applied=[],events=[];
  const node=()=>({setAttribute(){},focus(){},remove(){},insertAdjacentHTML(){},
    append(value){this.button=value;},value:'',firstElementChild:{},querySelector:get,
    set innerHTML(value){this.html=value;this.button=null;},get innerHTML(){return this.html;}});
  function get(name){if(!nodes.has(name))nodes.set(name,node());return nodes.get(name);}
  const dialog=get('dialog');
  Object.assign(dialog,{showModal(){this.open=true;},close(){this.open=false;this.onclose();},addEventListener(k,f){this['on'+k]=f;}});
  const document={createElement:name=>name==='dialog'?dialog:node(),body:node()};
  let seq=0;
  const window={RecipeAnalytics:{observe:(el,event,step,data)=>{if(data)events.push(data.phase);},event:(ev,step,data)=>events.push(data.phase)}};
  vm.runInNewContext(source,{window,document,AbortController,crypto:{randomUUID},
    setTimeout(fn,ms){timers.set(++seq,{fn,ms});return seq;},clearTimeout:id=>timers.delete(id)});
  window.RecipeDiscovery.open(discoveryGroups.find(g=>g.id==='occasion'),[],(values,hint)=>applied.push([[...values],hint]),
    (values,signal)=>new Promise((resolve,reject)=>requests.push({values:[...values],resolve,reject,signal})));
  return {dialog,get,requests,events,applied,forecast:get('.d-forecast'),
    toggle(value,checked=true){get('.d-filter-options').onchange({target:{value,checked}});},
    flush(){for(const [id,t] of timers)if(t.ms===180){timers.delete(id);void t.fn();}}};
}
test('forecast coalesces quick edits, protects against late responses and applies a suggestion once',async()=>{
  const h=sheet();h.toggle('batch');h.toggle('tea');h.flush();
  assert.equal(h.requests.length,1);assert.deepEqual(h.requests[0].values,['batch','tea']);
  h.toggle('tea',false);h.flush();assert.ok(h.requests[0].signal.aborted);
  const suggestion={group:'occasion',id:'batch',label:'На несколько дней',total:2};
  h.requests[1].resolve({total:0,suggestion});await settle();
  h.requests[0].resolve({total:14});await settle();
  assert.match(h.forecast.button.textContent,/Убрать «На несколько дней» — 2 рецепта/);
  const click=h.forecast.button.onclick;click();click();
  assert.deepEqual(h.applied,[[['batch'],suggestion]]);assert.deepEqual(h.events,['open','zero','hint']);
});
test('failed forecasts allow retry and a closed or cleared sheet never applies a stale choice',async()=>{
  const h=sheet();h.toggle('batch');h.flush();h.requests[0].reject(Error('offline'));await settle();
  assert.match(h.forecast.html,/Не удалось посчитать/);h.get('button').onclick();h.flush();
  h.requests[1].resolve({total:11});await settle();assert.match(h.forecast.html,/11 рецептов/);
  h.get('[data-clear]').onclick();h.flush();assert.deepEqual(h.requests[2].values,[]);
  h.dialog.close();h.requests[2].resolve({total:0});await settle();
  assert.ok(h.requests[2].signal.aborted);assert.deepEqual(h.applied,[]);
  assert.deepEqual(h.events,['open','error','count','cancel']);
});
