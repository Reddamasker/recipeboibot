import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { constants, gunzipSync } from 'node:zlib';
import { buildMiniAppDocument } from '../src/web-document.js';

const doc = buildMiniAppDocument(path.resolve('public'), { botPlatform:'max', botUsername:'fixture_bot' });
const prefix = gunzipSync(doc.gzip.subarray(0, 8192), {finishFlush:constants.Z_SYNC_FLUSH}).toString();
const html = doc.bytes.toString();

test('MAX first gzip chunk is usable before the SDK, styles and local application', () => {
  assert.deepEqual(gunzipSync(doc.gzip), doc.bytes);
  const sdk = '<script id="max-sdk" src="https://st.max.ru/js/max-web-app.js"></script>';
  const positions = ['id="max-entry"', 'id="max-entry-retry"', 'window.maxEntry =', sdk, '<style>'].map(s => prefix.indexOf(s));
  assert.ok(positions.every((p,i) => p >= 0 && (!i || p > positions[i-1])));
  assert.equal(html.split(sdk).length, 2);
  assert.doesNotMatch(html, /telegram-web-app\.js|<script[^>]* src="\/|<link rel="stylesheet"/);
  assert.ok(html.indexOf("window.miniProbe?.('app-script')") > prefix.length);
  assert.ok(html.indexOf('window.maxEntry(sdk =>') > html.indexOf('window.RecipeReview='));
});

function entry(hidden = false) {
  const events = {}, probes = [], message = {}, bot = {hidden:true};
  const retry = {hidden:true, addEventListener(name, fn) { events[name]=fn; }};
  const panel = {isConnected:true, querySelector:name=>({button:retry,p:message,a:bot})[name]};
  const addEventListener = (name, fn) => { events[name]=fn; };
  const window = {addEventListener};
  const document = {hidden, addEventListener, getElementById:name=>name==='max-entry' ? panel : null};
  const location = {hash:'#WebAppData=untrusted', reload() { location.reloaded=true; }};
  const context = vm.createContext({
    window, document, location,
    setTimeout(fn, delay) { assert.equal(delay,15000); events.timeout=fn; },
    setInterval(fn) { events.poll=fn; }, clearInterval() {},
    fetch(url) { probes.push(url); return Promise.resolve(); }
  });
  const scripts = [...prefix.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length,2);
  for (const [,script] of scripts) vm.runInContext(script,context);
  return {window,document,events,location,panel,probes,retry,bot};
}

const sdkEvent = {target:{id:'max-sdk'}};
test('optional MAX swipe settings cannot delay or reject the launch', async () => {
  for (const asyncFailure of [false,true]) {
    const {window,events,probes}=entry();
    let launched=0;
    window.WebApp={initData:'fixture',ready() {},disableVerticalSwipes() {
      if(asyncFailure)return Promise.reject(new Error('native timeout'));
      throw new Error('unsupported');
    }};
    events.load(sdkEvent);
    window.maxEntry(()=>{launched++;});
    assert.equal(launched,1);
    events.pageshow();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(probes.filter(p=>p.endsWith('max-swipes-error')).length,1);
    assert.equal(launched,1);
  }
});

test('slow or interrupted MAX response has a working retry even without the application', () => {
  const {window,events,location,probes,retry,bot}=entry();
  let ready=0;
  window.WebApp={initData:'fixture',ready() { ready++; }};
  events.load(sdkEvent);
  assert.equal(ready,1);
  assert.equal(retry.hidden,true);
  events.timeout();
  assert.equal(retry.hidden,false);
  assert.equal(bot.href,'https://max.ru/fixture_bot');
  events.click();
  assert.ok(location.reloaded);
  assert.deepEqual(probes,['entry-start','max-ready','interface-timeout','entry-retry'].map(s=>'/healthz?mini='+s));
});

test('missing MAX credentials never launch from a URL, and SDK failure offers immediate recovery', () => {
  for (const event of ['load','error']) {
    const {window,events,retry,probes}=entry();
    if(event==='load')window.WebApp={initData:'',initDataUnsafe:{start_param:'fixture'}};
    window.maxEntry(()=>assert.fail('unauthenticated start'));
    events[event](sdkEvent);
    assert.equal(retry.hidden,false);
    events.timeout();
    assert.equal(probes.length,2);
  }
});

test('late SDK and late workspace launch once, including a return from the background', () => {
  for (const sdkFirst of [true,false]) {
    const {window,document,events,panel,probes,retry}=entry(true);
    let launches=0, ready=0;
    const complete=()=>window.maxEntry(sdk=>{
      assert.equal(sdk,window.WebApp);
      launches++;
      panel.isConnected=false;
    });
    if(!sdkFirst)complete();
    assert.deepEqual(probes,[]);
    document.hidden=false;
    events.visibilitychange();
    if(!sdkFirst)events.timeout();
    window.WebApp={initData:'fixture',ready(){ready++;}};
    events.load(sdkEvent);
    if(sdkFirst) {
      assert.equal(launches,0);
      assert.equal(ready,1);
      complete();
      events.timeout();
      assert.equal(retry.hidden,true);
    }
    events.pageshow();
    events.visibilitychange();
    events.poll();
    assert.equal(ready,1);
    assert.equal(launches,1);
    assert.equal(probes.filter(p=>p.endsWith('entry-start')).length,1);
  }
});
