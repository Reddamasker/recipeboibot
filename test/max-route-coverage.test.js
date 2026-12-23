import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { applyRouteReports, fetchRoute, matchesPage, maxRoutes, routeTargets, familyRoute } from '../scripts/operator-route-monitor.mjs';
import { targets } from '../scripts/monitor-public-route.mjs';

test('workstation and remote observers cover both real launches, site, checkout and two independent MAX addresses', () => {
  const routes = routeTargets();
  assert.deepEqual(new Set(routes.map(t => [t.url,t.address].join())), new Set(targets.map(t => [t.url,t.address].join())));
  assert.equal(routes.length, 7);
  assert.ok(routes.some(t=>t.url==='https://dishfinder.ru/family-menu/'));
  assert.ok(routes.some(t=>t.url==='https://max.dishfinder.ru/'&&!t.address));
  assert.equal(new Set(routes.map(t=>t.address).filter(Boolean)).size,2);
});

test('a pinned probe replaces only DNS lookup and a truncated or wrong app fails', async () => {
  const {url,marker,address}=maxRoutes[1];
  const example='<div id="max-entry"></div><div id="max-entry-retry"></div><script>window.__recipePlatform={"name":"max"}</script><script src="https://st.max.ru/js/max-web-app.js"></script></html>';
  const response = await fetchRoute(url, {}, address, (u,opts,done) => {
    assert.equal(new URL(u).hostname,'max.dishfinder.ru');
    assert.notEqual(opts.rejectUnauthorized,false);
    opts.lookup('max.dishfinder.ru',{},(err,ip,f)=>{ assert.equal(ip,address); assert.equal(f,4); });
    const stream=Readable.from([Buffer.from(example)]);
    stream.statusCode=200; stream.headers={}; done(stream);
    return stream;
  });
  assert.equal(matchesPage(await response.text(),marker),true);
  for (const bad of [example.slice(0,-5),example.replace('max-web-app','missing'),example.replace('max-entry-retry','oops')]) {
    assert.equal(matchesPage(bad,marker),false);
  }
  assert.equal(matchesPage(example,familyRoute.marker),false);
  assert.throws(()=>fetchRoute(url,{},'127.0.0.1'));
});

test('failure of one MAX entrance stays visible when DNS succeeds and needs two recovery samples', () => {
  const state={pending:[],targets:{}};
  const tick=outcome=>applyRouteReports(state,maxRoutes.map(({target},index)=>({target,stateKey:target,
    probes:[{key:'full-page',name:'сервера',outcome:index===1?outcome:'up'}]})));
  for (const x of ['down','unknown','down']) tick(x);
  assert.equal(state.pending.length,0);
  for (const x of ['down','down','up']) tick(x);
  assert.equal(state.pending.length,1);
  assert.match(state.pending[0],/MAX через Москву/);
  assert.equal(state.targets['Вход в MAX'].routes['full-page'].down,false);
  assert.equal(state.targets['MAX через Москву'].routes['full-page'].down,true);
  tick('up');
  assert.equal(state.pending.length,2);
  assert.match(state.pending[1],/восстановлен/);
  assert.ok(Date.parse(state.checkedAt));
});
