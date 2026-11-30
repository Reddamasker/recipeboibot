import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const script = fs.readFileSync('public/landing-hero-experiment.js', 'utf8');
const campaign = '?campaign=ya-product-landing-202611&campaign_id=716018649';
function render(search, bucket, options = {}) {
  const title = {firstChild:{textContent:'Все рецепты.'}, querySelector:()=>({}), nextElementSibling:{}};
  const window = {};
  window.top = window.self = window;
  const store = new Map();
  if (options.internal) store.set('recipe-landing-internal-until', Infinity);
  const context = {
    window, URLSearchParams, location:{pathname:'/',search,hash:''}, navigator:{userAgent:'Browser'},
    Date:class extends Date { static now() { return Date.UTC(2026,11,1); } },
    crypto:{getRandomValues:bytes=>bytes.fill(bucket)}, Uint8Array,
    localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},
    document:{getElementById:()=>title}
  };
  vm.runInNewContext(script, context);
  context.crypto.getRandomValues = () => { throw Error('unexpected reassignment'); };
  vm.runInNewContext(script, context);
  return [window.recipeHeroExperiment?.variant,title.firstChild.textContent];
}
test('exactly half the random byte values select each copy and repeat visits retain it', () => {
  const initial = Array.from({length:256}, (_, byte)=>render(campaign, byte));
  assert.equal(initial.filter(([v])=>v==='B').length,128);
  assert.deepEqual(initial[127],['A','Все рецепты.']);
  assert.deepEqual(initial[128],['B','Тот самый рецепт — под рукой,']);
});
test('organic, conflicting campaigns, Mini App entry and internal visits stay outside the split', () => {
  for (const search of ['',campaign.replace('716018649','999'),campaign+'&view=collection','?campaign=other']) {
    assert.equal(render(search,255)[0],undefined);
  }
  assert.equal(render(campaign,255,{internal:true})[0],undefined);
});
