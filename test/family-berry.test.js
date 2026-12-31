import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {runInNewContext,Script} from 'node:vm';
import {build} from '../src/family-web/build.mjs';
import {familyAdsConstants,familyEditionScript} from '../src/family-web/direct.mjs';

const read=file=>readFileSync(new URL('../'+file,import.meta.url));
const source=name=>read('src/family-web/'+name+'.js').toString('utf8');
test('branded family example is the test and live default, shares all four entry points, checkout and recovery',()=>{
  for(const mode of ['live','preview','test']){
    const classic=build({online:true,mode,ads:true,berry:false});
    assert.ok(!classic.includes('id="berry-pot"'));
    assert.ok(classic.includes('class="hero-shop '));
    const page=build({online:true,mode,ads:true,berry:true});
    assert.equal(page.includes('class="hero-shop '),mode==='live');
    assert.ok(build({online:true,mode,ads:true})===(mode==='preview'?classic:page));
    assert.ok(!page.includes('{{hero-shop}}'));
    assert.ok(page.includes('data-family-paywall="v1"'));
    const markup=page.slice(page.indexOf('<body'),page.indexOf('<script>'));
    assert.equal((markup.match(/<button[^>]+data-start-quiz/g)||[]).length,4);
    assert.equal((markup.match(/data-start-quiz>Рассчитать для моей семьи/g)||[]).length,3);
    assert.ok(markup.includes('data-start-quiz>Рассчитать</button>'));
    assert.doesNotMatch(markup,/Собрать своё меню|Изменить меню/);
    assert.ok(!classic.includes('data-start-quiz>Рассчитать для моей семьи'));
    assert.ok(classic.includes('data-start-quiz>Рассчитать своё меню'));
    for(const id of ['berry-pot','compare','week','pantry','payment','resume-order','faq','result','shops'])
      assert.equal(markup.split('id="'+id+'"').length,2,id);
    assert.ok(markup.includes('на 18 декабря 2026 года'));
    const sections=['berry-hero','id="compare"','id="week"','class="berry-recipe"','id="pantry"','berry-final','id="faq"'];
    const offsets=sections.map(id=>markup.indexOf(id));
    assert.ok(offsets.every((pos,i)=>pos>=0&&(!i||pos>offsets[i-1])));
    assert.ok(markup.includes('href="#compare">Сравнить цены'));
    assert.ok(!markup.includes('pot-v1.bin'));
    new Script(page.slice(page.indexOf('<script>')+8,page.lastIndexOf('</script>')));
  }
  assert.throws(()=>build({berry:true}),/checkout API/);
});
test('only the branded presentation rounds kopecks, including ties and small savings',()=>{
  const window={};
  runInNewContext(source('berry'),{window});
  const money=n=>window.familyBerryMoney(n).replaceAll('\u00a0',' ');
  assert.equal(money(444706),'4 447 ₽');
  assert.equal(money(444749),'4 447 ₽');
  assert.equal(money(444750),'4 448 ₽');
  assert.equal(money(99999),'1 000 ₽');
  assert.equal(money(0),'0 ₽');
  assert.equal(money(1),'меньше 1 ₽');
  assert.equal(money(20000),'200 ₽');
});
test('poster, WebGL mesh layout and atlas fit the mobile download budget',()=>{
  const asset=name=>read('public/assets/family-berry/'+name);
  for(const name of ['pot','basket','closed','pasta']){
    const webp=asset(name+'.webp');
    assert.equal(webp.toString('ascii',8,12),'WEBP');
    assert.ok(webp.length<80000);
  }
  const compressed=asset('pot-v1.bin');
  assert.ok(compressed.length<650000);
  const bytes=gunzipSync(compressed);
  let pos=0;
  const u32=()=>{pos+=4;return bytes.readUInt32LE(pos-4)};
  const meshes=u32(),count=u32(),atlas=u32();
  assert.equal(meshes,16);assert.equal(count,85);
  for(let i=0;i<meshes;i++){
    const vertices=u32(),indices=u32();
    assert.ok(bytes.readFloatLE(pos)>0);
    pos+=4+vertices*12;
    for(let n=0;n<indices;n++,pos+=2)assert.ok(bytes.readUInt16LE(pos)<vertices);
  }
  for(let i=0;i<count;i++){
    assert.ok(u32()<meshes);assert.ok(u32()<16);
    for(let j=0;j<16;j++,pos+=4)assert.ok(Number.isFinite(bytes.readFloatLE(pos)));
  }
  assert.equal(pos+atlas,bytes.length);
  assert.equal(bytes.toString('ascii',pos+8,pos+12),'WEBP');
});

test('public-to-private transition restores only known quantities, once, without answer values in the URL or meter',()=>{
  const location=new URL('https://dishfinder.ru/family-menu/');
  let reloads=0;
  location.reload=()=>reloads++;
  const history={state:null,replaceState(state,_,path){this.state=state;location.href=new URL(path,location).href}};
  const document={querySelector:()=>null,getElementById:()=>({hidden:true}),querySelectorAll:()=>[],
    createElement:()=>({}),head:{append(){}}};
  const sessionStorage={getItem:k=>k==='family-web-events-v1'?'{"visit":"one"}':null,removeItem(){}};
  function boot(){
    const window={};
    const meter=runInNewContext(source('berry')+familyEditionScript()+'{'+familyAdsConstants()+source('public-meter')+';familyPublicMeter(null)}',
      {location,history,window,document,sessionStorage,URLSearchParams});
    return {window,meter};
  }
  const publicDoc=boot();
  publicDoc.window.FamilyComparison={selection:()=>({initialShop:1,nearby:[1,6],initialCount:4,initialStock:['v','q','q','private']})};
  assert.equal(publicDoc.meter.start('one'),true);
  assert.equal(publicDoc.meter.openForm(),true);
  assert.equal(reloads,1);
  assert.equal(location.href,'https://dishfinder.ru/family-menu/');
  assert.doesNotMatch(JSON.stringify(publicDoc.window.ym.a),/portions|stock|private/);
  const saved=history.state;
  const next=boot();
  const options=next.window.familyResumeQuiz;
  assert.equal(next.meter.start('one'),false);
  assert.deepEqual([...options.nearby],[1,6]);
  assert.equal(options.initialShop,1);
  assert.equal(options.initialCount,4);
  assert.deepEqual({...next.window.familyBerryStock(options.initialStock)},{q:400,v:500});
  assert.deepEqual({...next.window.familyBerryStock({q:99999})},{});
  assert.equal(history.state,null);
  assert.equal(boot().window.familyResumeQuiz,undefined);
  saved.familyHandoff.portions=7;
  history.state=saved;
  assert.equal(boot().window.familyResumeQuiz.initialStock,undefined);
  saved.familyHandoff.at=Date.now()-121000;
  history.state=saved;
  assert.equal(boot().window.familyResumeQuiz,undefined);
});

test('only visible, trusted public interactions count and repeated taps do not duplicate them',()=>{
  const events=[],listeners={};
  let active=false;
  const on=(k,f)=>{listeners[k]=f};
  const window={addEventListener:on};window.self=window.top=window;
  const document={addEventListener:on,documentElement:{scrollHeight:4400},querySelector:q=>q==='dialog[open]'?null:{
    classList:{contains:k=>q==='.hero'&&k==='berry-hero'},
    getBoundingClientRect:()=>q==='.hero'?{top:0,bottom:750,height:750}:{top:900,bottom:1420,height:520}
  }};
  runInNewContext(source('behavior')+';observeFamilyLanding(push,()=>{},visible)',{
    window,document,URLSearchParams,location:{search:''},scrollY:0,innerHeight:650,clearInterval(){},setInterval(){},
    performance:{now:()=>1},push:(step,kind,code)=>events.push(code),visible:()=>active
  });
  const click=(selector,isTrusted=true)=>listeners.click({isTrusted,target:{closest:()=>({
    matches:name=>name===selector,closest:name=>name==='header',parentElement:{open:false}
  })}});
  click('[data-pack]');
  assert.deepEqual(events,[]);
  active=true;listeners.visibilitychange();
  click('[data-meal]',false);
  for(let i=0;i<2;i++)for(const key of ['[data-berry-day]','[data-meal]','[data-pack]','[data-portion]','.berry-list summary'])click(key);
  click('[data-start-quiz]');click('[data-pack]');
  assert.deepEqual(events,['seen_offer','berry','berry_day','berry_recipe','berry_stock','berry_portions','berry_list','start_header']);
});
test('the public week uses real packages and prices, reverses selections and keeps incomplete baskets distinct',()=>{
  const window={},nodes={},diagnostics=[];
  window.familyLandingDiagnostic=code=>diagnostics.push(code);
  const el=k=>nodes[k]??={classList:{toggle(){}},querySelector:el,
    addEventListener(name,fn){this[name]=fn},dataset:{}};
  const portion=n=>{const button=el('[data-portion="'+n+'"]');button.dataset.portion=n;return button};
  const links=[el('shops-link'),el('stock-link')];
  const document={querySelector:el,querySelectorAll:s=>s==='[data-portion]'?[portion(-1),portion(1)]:s==='.berry-return'?links:[]};
  const context={window,document,pictures:FamilyMenuData.photos,FamilyMenuData,FamilyMenuEngine};
  runInNewContext(read('public/family-savings.js').toString()+'\n'+source('berry'),context);
  const snapshot=JSON.parse(read('src/family-web/moscow-20261218.json'));
  const now=Date.parse(snapshot.asOf), planner=context.FamilySavings(snapshot,now);
  const state={...FamilyMenuEngine.fresh(),store:6,shops:[6]};
  const example=window.mountFamilyBerry(state,()=>example.render(planner));
  const price=()=>planner.routes(state,state.home,state.shops).winner.cost;
  const stock=key=>el('#berry-stock').click({target:{closest:()=>({dataset:{pack:key},setAttribute(){}})}});
  example.render(planner);
  assert.equal(price(),474400);
  assert.match(el('#result').innerHTML,/4\s744/);
  for(const link of links)assert.match(link.textContent,/4\s744/);
  stock('q');
  for(const link of links)assert.doesNotMatch(link.textContent,/4\s744/);
  assert.equal(state.home.q,400);
  assert.ok(price()<474400);
  stock('q');
  assert.equal(price(),474400);
  for(let i=0;i<5;i++)portion(1).click();
  assert.ok(state.counts.flat().every(x=>x===6));
  assert.equal(portion(1).disabled,true);
  for(let i=0;i<7;i++)portion(-1).click();
  assert.ok(state.counts.flat().every(x=>x===1));
  assert.equal(portion(-1).disabled,true);
  example.render(context.FamilySavings(snapshot,now+14*86400000));
  assert.match(el('#result').innerHTML,/data-price-warning/);
  for(const link of links)assert.match(link.textContent,/≈/);
  assert.match(el('[data-price-warning]').textContent,/18\.12\.2026/);
  snapshot.stores[6].items={};
  example.render(context.FamilySavings(snapshot,now));
  assert.match(el('#result').innerHTML,/Не хватает цен/);
  assert.doesNotMatch(el('#result').innerHTML,/₽/);
  for(const link of links)assert.doesNotMatch(link.textContent,/₽/);
  assert.equal(diagnostics.at(-1),'sample_error');
});
