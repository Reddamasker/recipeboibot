import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

function dashboard(link, answer) {
  const elements = new Map(), requests = [], intervals = [];
  function get(selector) {
    if (!elements.has(selector)) elements.set(selector,{
      id:selector.slice(1), hidden:['#login','#dashboard','#map-report'].includes(selector),
      value:({'#heatmap-source':'direct','#heatmap-layout':'mobile','#family-period':'run','#family-edition':'all','#fi-filter':'quiz'})[selector] || '',
      elements:[], children:[], reportValidity:()=>true, contains:()=>false, querySelectorAll:()=>[],
      addEventListener(name,fn){this[name]=fn;}, append(child){child.parentElement=this;},
      querySelector:get, replaceChildren(){}, removeAttribute(){}, getAttribute(){return null;}
    });
    return elements.get(selector);
  }
  const document={querySelector:get,querySelectorAll:()=>[],createElement:()=>({append(){}}),hidden:false};
  const context={window:{},document,location:new URL('https://dishfinder.ru/dashboard'+link),URL,URLSearchParams,
    ResizeObserver:class{observe(){}}, setInterval:fn=>intervals.push(fn),Option:class{},history:{replaceState(){}},
    fetch:async path=>{requests.push(path);return answer(path);}};
  for(const name of ['dashboard-heatmap','dashboard'])runInNewContext(readFileSync('public/'+name+'.js','utf8'),context);
  return {get,requests,intervals,document};
}

for (const link of ['#landing-heatmap-panel','?view=heatmap']) {
  test('direct landing map is independent of funnel loading and requires a valid session '+link,async()=>{
    const app=dashboard(link,()=>({status:401,ok:false}));
    assert.equal(app.get('#dashboard').hidden,false);
    assert.equal(app.get('#full-report').hidden,true);
    assert.equal(app.get('#map-report').hidden,false);
    assert.match(app.get('#heatmap-status').textContent,/Загружаем/);
    assert.equal(app.requests.length,1);
    assert.match(app.requests[0],/^\/api\/dashboard\/landing-heatmap\?campaign=ya-my-recipes-202612&/);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(app.get('#login').hidden,false);
    assert.equal(app.get('#dashboard').hidden,true);
    assert.equal(app.get('#dashboard-loading').hidden,true);
    app.intervals[0]();
    assert.equal(app.requests.length,1);
  });
}

test('map shows retry after a failed request and never polls a hidden page',async()=>{
  const app=dashboard('?view=heatmap',()=>{throw new TypeError('offline');});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(app.get('#heatmap-status').textContent,/Показать/);
  assert.equal(app.get('.hm-layout').hidden,true);
  app.document.hidden=true;
  app.intervals[0]();
  assert.equal(app.requests.length,1);
  app.get('#heatmap-filters').submit({preventDefault(){}});
  assert.equal(app.requests.length,2);
});

test('ordinary dashboard renders loading state in the initial document before fetching the funnel',async()=>{
  const html=readFileSync('public/dashboard.html','utf8');
  assert.match(html,/<section id="dashboard-loading" class="login" role="status">/);
  const app=dashboard('',()=>({status:401,ok:false,json:async()=>({error:'Войдите'})}));
  assert.deepEqual(app.requests,['/api/dashboard/funnel?initial=1']);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(app.get('#login').hidden,false);
  assert.equal(app.get('#dashboard-loading').hidden,true);
});

test('family dates are applied together to funnel, details and spend, and drafts survive the refresh timer',async()=>{
  const slug='ya-family-menu-202612',min='2026-12-19',max='2026-12-20';
  const app=dashboard('?campaign='+slug,path=>{
    const url=new URL(path,'https://dishfinder.ru'),params=url.searchParams;
    const from=params.get('from')||min,to=params.get('to')||max;
    const family={min,max,from,to,since:min,tagged:{},site:{}};
    const body=url.pathname.endsWith('/funnel')?{familyOnly:true,campaign:{slug},campaigns:[],family,generatedAt:max}:
      url.pathname.endsWith('/family-spend')?{from,to,stats:null}:{total:0,visits:[],pageSize:15,since:min};
    return {ok:true,json:async()=>body};
  });
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  await tick();
  const period=app.get('#family-period'),form=app.get('#family-dates'),to=app.get('#family-to');
  assert.equal(form.hidden,true);
  assert.equal(to.value,max);
  assert.equal(to.min,min);
  assert.equal(to.max,max);
  period.value='custom';period.change();
  assert.equal(form.hidden,false);
  to.value=min;
  app.intervals.at(-1)();
  await tick();
  assert.equal(app.requests.length,3);
  form.submit({preventDefault(){}});
  await tick();
  assert.equal(app.requests.length,6);
  for(const path of app.requests.slice(3))assert.ok(path.includes('period=custom&from='+min+'&to='+min),path);
  assert.match(app.get('#family-date').textContent,/19\.12\.2026/);
  assert.equal(app.get('#family-delivery-table').hidden,true);
  assert.match(app.get('#family-delivery-note').textContent,/данных о передаче нет/);
  period.value='run';period.change();
  await tick();
  assert.equal(form.hidden,true);
  assert.match(app.requests[6],/period=run$/);
});
