import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {familyAdsConstants,familyEditionScript} from '../src/family-web/direct.mjs';
const source=name=>readFileSync(new URL('../src/family-web/'+name+'.js',import.meta.url),'utf8');

test('only the public document records interactions, with no arbitrary query or checkout context',()=>{
  const make=({stored=false,privateMode=false,busy=false}={})=>{
    const location=new URL('https://dishfinder.ru/family-menu/?junk=secret#private');
    let reloads=0;
    location.reload=()=>reloads++;
    const history={state:null,replaceState(state,_,path){this.state=state;location.href=new URL(path,location).href;}};
    const window={},scripts=[];
    const document={querySelector:q=>busy&&q.includes('aria-busy')?{}:null,getElementById:()=>({hidden:true}),
      querySelectorAll:()=>[],createElement:()=>({}),head:{append:s=>scripts.push(s)}};
    const sessionStorage={getItem:k=>k==='family-web-events-v1'?'{"visit":"one"}':null,removeItem(){}};
    if(stored)sessionStorage['fw-checkout:latest']='should-never-be-read';
    if(privateMode)history.state={familyHandoff:{type:'family-private-v1',shops:[1,6],at:Date.now(),ack:true}};
    const meter=runInNewContext(familyEditionScript()+'{'+familyAdsConstants()+source('public-meter')+';familyPublicMeter(null)}',
      {location,history,window,document,sessionStorage,URLSearchParams});
    return {meter,scripts,history,window,reloads:()=>reloads};
  };
  for(const opts of [{stored:true},{busy:true},{privateMode:true}]){
    const c=make(opts);
    assert.equal(c.meter.start('one'),false);
    assert.equal(c.scripts.length,0);
    assert.equal(c.meter.openForm(),false);
  }
  const c=make();
  assert.equal(c.meter.start('one'),true);
  assert.equal(c.meter.start('one'),true);
  assert.equal(c.scripts.length,1);
  const calls=c.window.ym.a;
  assert.ok(calls[0][2].webvisor&&calls[0][2].clickmap&&calls[0][2].trackLinks);
  assert.equal(calls[1][2],'https://dishfinder.ru/family-menu/');
  assert.doesNotMatch(JSON.stringify(calls),/secret|private/);
  calls[1][3].callback();
  assert.equal(c.meter.openForm(),true);
  assert.equal(c.history.state.familyHandoff.ack,true);
  assert.equal(c.reloads(),1);
});

test('store experiment records a visible offer and the first choice once, never on a hidden tab or after starting',()=>{
  for(const shopTest of ['shop_control','shop_picker']){
    const events=[],listeners={};
    let active=false;
    const on=(k,f)=>{listeners[k]=f;};
    const window={addEventListener:on};window.self=window.top=window;
    const document={addEventListener:on,documentElement:{scrollHeight:3000},querySelector:q=>q==='dialog[open]'?null:{
      dataset:{shopTest},getBoundingClientRect:()=>q==='.hero'?{top:0,bottom:750,height:750}:{top:900,bottom:1420,height:520}
    }};
    runInNewContext(source('behavior')+';observeFamilyLanding(push,()=>{},visible)',{
      window,document,URLSearchParams,location:{search:''},scrollY:0,innerHeight:650,clearInterval(){},setInterval(){},
      performance:{now:()=>1},push:(step,kind,code)=>events.push(code),visible:()=>active
    });
    assert.deepEqual(events,[]);
    active=true;listeners.visibilitychange();listeners.visibilitychange();
    if(shopTest==='shop_picker')for(let i=0;i<2;i++)window.familyLandingDiagnostic('shop_choice');
    window.stopFamilyLanding();window.familyLandingDiagnostic('shop_choice');
    assert.deepEqual(events.filter(x=>x.startsWith('shop_')),shopTest==='shop_picker'?[shopTest,'shop_choice']:[shopTest]);
  }
});
test('public timing excludes hidden intervals, stops before the form, and never needs DOM text',()=>{
  const records=[],listeners={};
  let visible=false,clock=0;
  const listen=(k,f)=>{listeners[k]=f;};
  const window={addEventListener:listen};window.self=window.top=window;
  const document={addEventListener:listen,documentElement:{scrollHeight:2400},querySelector:q=>q==='dialog[open]'?null:{
    getBoundingClientRect:()=>q==='.hero'?{top:0,bottom:750,height:750}:{top:900,bottom:1420,height:520}
  }};
  runInNewContext(source('behavior')+';observeFamilyLanding(push,()=>{},visible)',{
    window,document,URLSearchParams,location:{search:''},scrollY:0,innerHeight:650,clearInterval(){},setInterval(){},
    performance:{now:()=>clock},push:(...args)=>records.push(args),visible:()=>visible
  });
  assert.equal(records.length,0);
  visible=true;listeners.visibilitychange();
  clock+=2000;visible=false;listeners.visibilitychange();
  clock+=30000;visible=true;listeners.visibilitychange();
  clock+=1500;window.stopFamilyLanding();
  clock+=60000;listeners.pagehide();
  assert.deepEqual(records.map(e=>e[2]),['seen_offer','depth_25','time_offer','time_offer']);
  assert.equal(records.reduce((sum,e)=>sum+e[3],0),3500);
});
