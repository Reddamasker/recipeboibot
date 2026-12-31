// Browser and DB fixtures never contact Metrika, a bot, or the payment provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {readFileSync} from 'node:fs';
import {familyAdsConstants,familyAdsVersion,familyBehaviorVersion,familyCampaign,familyClick} from '../src/family-web/direct.mjs';
import {setupFamilyAttribution,expireFamilyAttribution,linkFamilyVisit,recordFamilyConsent} from '../src/family-web/attribution.mjs';
import {build,counterFrame} from '../src/family-web/build.mjs';
import {familyEdition,familyEditions,familySearchId,familyFunnelVersion} from '../src/family-web/direct.mjs';

const origin='https://dishfinder.ru', params={...familyCampaign,campaign_id:'12345',ad_id:'9999999999999999999',yclid:'1234567890123456789012345'};
const search='?'+new URLSearchParams(params);
const script=familyAdsConstants()+readFileSync(new URL('../src/family-web/ads.js',import.meta.url),'utf8');

test('reload can deliver a pending diagnostic once without replaying the counter or granting consent',async()=>{
  const load=name=>readFileSync(new URL('../src/family-web/'+name+'.js',import.meta.url),'utf8');
  const code=familyAdsConstants()+load('delivery')+load('funnel');
  const key=randomUUID(),row={key,entry:'hero',version:familyFunnelVersion,edition:'budget',
    at:Date.now(),attempt:2,signals:['tagged','hit','result','goal']};
  for(const [changes,owns,reload,want] of [[{},true,true,1],[{},false,true,0],[{},true,false,0],
    [{at:Date.now()-600001},true,true,0],[{attempt:18},true,true,0],[{signals:['yclid']},true,true,0]]){
    let saved=JSON.stringify({...row,...changes,untrusted:'extra'});
    const requests=[],window={addEventListener(){},familyFunnelControl:{blocked:()=>false,owns:k=>owns&&key===k}};
    window.self=window.top=window;
    runInNewContext(code,{URLSearchParams,window,AbortSignal,location:{origin,search:'?'+new URLSearchParams({
      ...familyCampaign,campaign_id:familySearchId,ad_id:familyEditions.budget,yclid:'123456789'})},
      familySearchId,familyEditions,familyEdition,document:{addEventListener(){},querySelectorAll:()=>[]},
      performance:{getEntriesByType:()=>[{type:reload?'reload':'navigate'}]},
      sessionStorage:{getItem:()=>saved,setItem:(k,v)=>saved=v,removeItem:()=>saved=null},
      fetch:async(path,o)=>{requests.push([path,JSON.parse(o.body)]);return {ok:true};}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(requests.length,want);
    if(want)assert.deepEqual(requests[0],['/api/family-menu/attribution',{funnel:{
      key,entry:row.entry,edition:row.edition,version:row.version,signals:row.signals,state:'progress'}}]);
    assert.equal(saved,null);
    assert.equal(window.familyFunnel.enabled(),false);
  }
});

test('only known family links classify the page without reading yclid or inventing an ad',()=>{
  const q=new URLSearchParams({...familyCampaign,campaign_id:familySearchId});
  assert.equal(familyEdition(q),'campaign');
  for(const [name,id] of Object.entries(familyEditions)){
    q.set('ad_id',id);
    assert.equal(familyEdition(q),name);
    assert.equal(familyEdition(new URLSearchParams(q+'&yclid=1234567890123456789012345')),name);
    for(const tail of ['&return=x','&failed=1','&ad_id='+id,'&campaign_id=1','&utm_source=ya'])
      assert.equal(familyEdition(new URLSearchParams(q+tail)),undefined);
  }
  q.set('ad_id','12345');assert.equal(familyEdition(q),'campaign');
  q.set('campaign_id','717607138');assert.equal(familyEdition(q),undefined);
  assert.equal(familyEdition(new URLSearchParams()),undefined);
});
test('ad metadata is live-only and the bounded click allowlist never forwards other fields',()=>{
  for(const mode of ['test','preview','offline']){
    assert.doesNotMatch(build({mode,online:mode!=='offline',ads:true}),/family-ads-permissions|ya-family-menu-202612|data-accept|mc\.yandex/);
  }
  assert.deepEqual(familyClick(new URLSearchParams(search+'&etext=redacted&query=secret')),params);
  for(const tail of ['&return=secret','&failed=1','&yclid=1','&campaign_id=1','&ad_id=1','&utm_source=ya']){
    assert.equal(familyClick(new URLSearchParams(search+tail)),null);
  }
  const ad=new URLSearchParams(search);
  ad.delete('ad_id');
  assert.equal(familyClick(ad).yclid,params.yclid);
  ad.delete('yclid');
  assert.equal(familyClick(ad),null);
});

test('first consent expiry and withdrawal are independent of receipts and cannot be extended by retries',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE family_web_orders (id TEXT PRIMARY KEY);');
  const at=new Date(),visit=randomUUID(),input={visit,version:familyAdsVersion,allow:true,click:params};
  try{
    setupFamilyAttribution(db);
    const get=table=>db.prepare('SELECT count(*) n FROM '+table).get().n;
    for(const id of ['one','two'])db.prepare('INSERT INTO family_web_orders VALUES(?)').run(id);
    assert.ok(recordFamilyConsent(db,input,at));
    assert.ok(recordFamilyConsent(db,input,new Date(+at+86400000)));
    linkFamilyVisit(db,'one',visit,at);
    linkFamilyVisit(db,'two',visit,new Date(+at+1800001));
    assert.equal(get('family_order_attribution'),1);
    expireFamilyAttribution(db,+at+30*86400000-1);
    assert.equal(get('family_web_attribution'),1);
    expireFamilyAttribution(db,+at+30*86400000);
    assert.equal(get('family_web_attribution'),0);
    assert.equal(get('family_order_attribution'),0);
    assert.equal(get('family_web_orders'),2);
  }finally{db.close();}
});

test('recording permission is versioned separately from ad linking and revocable without a click',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE family_web_orders (id TEXT PRIMARY KEY);');
  setupFamilyAttribution(db);
  try{
    const visit=randomUUID(),grant={visit,version:familyAdsVersion,allow:true,behavior:familyBehaviorVersion};
    assert.equal(recordFamilyConsent(db,{...grant,behavior:'old'}),false);
    assert.equal(recordFamilyConsent(db,{...grant,click:null}),false);
    assert.equal(recordFamilyConsent(db,grant),true);
    assert.equal(recordFamilyConsent(db,grant),true);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM family_behavior_consent').get().n,1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM family_web_attribution').get().n,0);
    assert.ok(recordFamilyConsent(db,{visit,version:grant.version,allow:false}));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM family_behavior_consent').get().n,0);
    assert.equal(recordFamilyConsent(db,grant),false);
    assert.equal(recordFamilyConsent(db,{...grant,visit:randomUUID(),click:params}),true);
    expireFamilyAttribution(db,Date.now()+31*86400000);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM family_behavior_consent').get().n,0);
  }finally{db.close();}
});

function browser({query=search,internal=false,prior={},fail=false,hold=false}={}){
  const messages=[],requests=[],timers=[],storage={...prior},nodes={},docEvents={};
  let activeFrame,resolve;
  const element=key=>nodes[key]??={hidden:true,events:{},setAttribute(){},addEventListener(k,fn){this.events[k]=fn;},querySelector:element};
  const document={visibilityState:'visible',querySelector:element,addEventListener(k,fn){docEvents[k]=fn;},
    createElement(tag){assert.equal(tag,'iframe');return {...element('frame'),remove(){activeFrame=null;},contentWindow:{postMessage(o){messages.push(o);}}};},
    body:{append(el){activeFrame=el;el.events.load();}}};
  const window={diagnostics:[],familyTrack(name){this.diagnostics.push(name);}};window.self=window.top=window;
  const context={window,document,URLSearchParams,location:{origin,search:query},navigator:{userAgent:'Mozilla/5.0'},
    performance:{getEntriesByType:()=>[]},AbortSignal,setTimeout:fn=>timers.push(fn),
    localStorage:{getItem:()=>internal?String(Date.now()+300000):null},
    sessionStorage:{getItem:k=>storage[k],setItem:(k,v)=>storage[k]=v,removeItem:k=>delete storage[k]},
    fetch:async(path,options)=>{
      assert.equal(path,'/api/family-menu/attribution');
      const body=JSON.parse(options.body);requests.push(body);
      if(hold && body.allow)await new Promise(r=>resolve=r);
      return {ok:!fail,status:fail?503:200};
    }};
  runInNewContext(script,context);
  const visit=randomUUID(),ads=window.familyAdvertising;
  ads?.start(visit);
  const click=(key,trusted=true)=>element(key).events.click({isTrusted:trusted});
  return {click,storage,messages,requests,ads,visit,docEvents,document,timers,nodes,diagnostics:window.diagnostics,frame:()=>activeFrame,release:()=>resolve()};
}

test('anonymous traffic, payment returns, hidden views, refusals and internal devices never start the tag',async()=>{
  for(const options of [{query:search+'&return=private'},{query:'?failed=1'},{internal:true}]){
    const b=browser(options);
    assert.equal(b.ads,undefined);
    assert.equal(b.requests.length,0);
    assert.equal(b.frame(),undefined);
  }
  const direct=browser({query:''});
  assert.equal(direct.frame(),undefined);
  assert.equal(direct.requests.length,0);
  await direct.click('[data-decline]');
  assert.equal(direct.frame(),undefined);
  const b=browser();
  b.document.visibilityState='hidden';
  await b.click('[data-accept]');
  b.document.visibilityState='visible';
  await b.click('[data-accept]',false);
  await b.click('[data-decline]');
  assert.deepEqual(b.diagnostics,['notice_shown','notice_declined']);
  assert.equal(b.requests.length,0);
  assert.equal(b.frame(),undefined);
  assert.equal(b.ads.visit(),undefined);
});

test('granting recording does not activate the advertising funnel',async()=>{
  const b=browser({hold:true});
  b.document.querySelector('#family-quiz').open=true;
  const grant=b.click('[data-accept]');
  assert.equal(b.frame(),undefined);
  assert.deepEqual(b.diagnostics,['notice_shown']);
  b.release();await grant;
  assert.deepEqual(b.messages,[]);
  assert.equal(b.requests[0].click,undefined);
  assert.deepEqual(b.diagnostics,['notice_shown','notice_saved']);
});

test('the isolated tag receives a single safe hit and only approved visible, non-payment goals',async()=>{
  const b=browser({query:search+'&interest=private&etext=hidden'});
  assert.equal(b.requests.length,0);
  await b.click('[data-accept]');
  assert.equal(b.ads.visit(),b.visit);
  assert.equal(b.frame(),undefined);
  assert.equal(b.requests[0].click,undefined);
  const parent={},events={},window={parent,addEventListener(k,fn){events[k]=fn;}},document={createElement:()=>({}),head:{append(){}}};
  const source=counterFrame().split('<script>')[1].split('</script>')[0];
  runInNewContext(source,{window,document,location:{search:'',hash:''},URLSearchParams});
  const send=(data,source=parent,host=origin)=>events.message({source,origin:host,data});
  const start={type:'family-metrika',action:'start',click:params};
  send(start,{});
  send(start,parent,'https://different.invalid');
  assert.equal(window.ym,undefined);
  send(start);send(start);
  for(const action of ['quiz','quiz','calculated','checkout','paid','claimed','redirect','error'])send({type:'family-metrika',action});
  const calls=JSON.parse(JSON.stringify(window.ym.a));
  assert.equal(calls[0][2].webvisor,false);
  assert.equal(calls[0][2].defer,true);
  assert.equal(calls[1][2],origin+'/family-menu/'+search);
  assert.deepEqual(calls.slice(2).map(c=>c[2]),['family_menu_quiz','family_menu_calculated','family_menu_checkout']);
  assert.doesNotMatch(JSON.stringify(calls)+JSON.stringify(b.storage),/interest|private|etext|hidden|claimed|_paid|_redirect/);
  assert.doesNotMatch(JSON.stringify(b.storage),/yclid|campaign_id|ad_id/);
  const ret=browser({query:'?return=secret',prior:b.storage});
  assert.equal(ret.nodes['#family-ads-off'].hidden,false);
  await ret.click('#family-ads-off');
  assert.equal(ret.requests.length,1);
  assert.deepEqual(ret.requests[0],{visit:b.visit,version:familyAdsVersion,allow:false});
  assert.equal(ret.frame(),undefined);
  await b.click('#family-ads-off');
  assert.equal(b.frame(),undefined);
  assert.equal(b.ads.visit(),undefined);
});

test('withdrawal beats a delayed grant and measurement retries stay bounded',async()=>{
  const b=browser({hold:true});
  const request=b.click('[data-accept]');
  await b.click('#family-ads-off');
  b.release();await request;
  assert.equal(b.frame(),undefined);
  assert.equal(b.ads.visit(),undefined);
  const f=browser({fail:true});
  const task=f.click('[data-accept]');
  for(let i=0;i<2;i++){await new Promise(resolve=>setImmediate(resolve));f.timers.shift()();}
  await task;
  assert.equal(f.requests.length,3);
  assert.deepEqual(f.diagnostics,['notice_shown','notice_failed']);
  assert.equal(f.nodes['#family-ads'].hidden,false);
  assert.equal(f.ads.visit(),undefined);
  assert.equal(f.frame(),undefined);
});

test('isolated www tag queues the ID lookup and all goals and only replies to the public parent',()=>{
  const replies=[],parent={postMessage:(data,target)=>replies.push({data,target})},events={};
  const window={parent,addEventListener(k,fn){events[k]=fn;}},document={createElement:()=>({}),head:{append(){}}};
  const source=counterFrame().split('<script>')[1].split('</script>')[0];
  const location={origin:'https://www.dishfinder.ru',pathname:'/family-menu/measure-v1',search:'',hash:''};
  runInNewContext(source,{window,document,location,URLSearchParams});
  const send=action=>events.message({source:parent,origin,data:{type:'family-metrika',action,click:params}});
  for(const action of ['start','quiz','calculated','checkout','checkout','paid'])send(action);
  assert.deepEqual(Array.from(window.ym.a,c=>c[1]),['init','hit','getClientID','reachGoal','reachGoal','reachGoal']);
  assert.deepEqual(Array.from(window.ym.a.slice(3),c=>c[2]),['family_menu_quiz','family_menu_calculated','family_menu_checkout']);
  assert.equal(window.ym.a[0][2].webvisor,false);
  window.ym.a[2][2]('8456789012345678901');
  window.ym.a[1][3].callback();
  window.ym.a[4][4]();
  assert.ok(replies.every(r=>r.target===origin));
  assert.deepEqual(replies.map(r=>r.data.state),['tagged','result','ready','hit','goal']);
  assert.equal(replies.find(r=>r.data.state==='ready').data.client,'8456789012345678901');
});

test('campaign measurement starts on a visible trusted action, with no consent event or extra quiz entry',async()=>{
  const html=build({mode:'live',online:true,ads:true});
  assert.equal((html.split('<script>')[0].match(/data-start-quiz/g)||[]).length,4);
  assert.doesNotMatch(html,/с аналитикой Яндекса|Без аналитики|С вашего согласия Яндекс|measure-options|data-no-measure/);
  assert.match(html,/<footer[\s\S]*?<details class="privacy-settings"><summary>Управление данными<\/summary>[\s\S]*?id="family-order-off"/);
  const code=familyAdsConstants()+readFileSync(new URL('../src/family-web/funnel.js',import.meta.url),'utf8');
  const url='?'+new URLSearchParams({...familyCampaign,campaign_id:familySearchId,ad_id:familyEditions.list,yclid:'114411'});
  for(const kind of ['campaign','declined','hidden','offscreen','return','organic','synthetic','foreign','unavailable']){
    const events={},requests=[],frames=[],key=randomUUID();
    const search=kind==='organic'?'':kind==='return'?url+'&failed=1':kind==='foreign'?url.replace(familySearchId,'12345'):url;
    const window={addEventListener(){},familyFunnelControl:{blocked:()=>kind==='declined',open:()=>key}};
    window.self=window.top=window;
    const location={origin,search};
    const document={visibilityState:kind==='hidden'?'hidden':'visible',addEventListener:(k,fn)=>events[k]=fn,
      createElement:()=>({setAttribute(){},addEventListener(){}}),body:{append:f=>frames.push(f)}};
    runInNewContext(code,{URLSearchParams,window,AbortSignal,location,familySearchId,familyEditions,familyEdition,document,
      innerHeight:800,innerWidth:390,getComputedStyle:()=>({visibility:'visible'}),setTimeout(){},clearTimeout(){},
      fetch:async(path,o)=>{requests.push(JSON.parse(o.body));return {ok:kind!=='unavailable',status:kind==='unavailable'?403:200};}});
    assert.equal(requests.length,0);
    const button={closest:s=>s==='.hero',getBoundingClientRect:()=>({width:200,height:45,top:15,bottom:60,left:kind==='offscreen'?500:20,right:kind==='offscreen'?700:220})};
    for(let i=0;i<2;i++)events.click?.({isTrusted:kind!=='synthetic',target:{closest:()=>button}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(frames.length,kind==='campaign'?1:0,kind);
    if(kind==='campaign'||kind==='unavailable'){
      assert.deepEqual(requests,[{funnel:{key,entry:'hero',version:'family-direct-20261231-v1',edition:'list',state:'started',source:'valid'}}]);
    }else assert.equal(requests.length,0,kind);
  }
});
