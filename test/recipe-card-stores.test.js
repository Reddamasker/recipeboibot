import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const shell = readFileSync(new URL('../public/review/recime-20261109/shell.js', import.meta.url), 'utf8');
const part = (from, to) => shell.slice(shell.indexOf(from), shell.indexOf(to, shell.indexOf(from)));
const code = part('  const oneMenu=', '  function calendar(') +
  part('  function showReferenceCard(', '  function showRecipeQuestion(');

test('only test Telegram offers per-ingredient lookup on saved, catalog and weekly cards', () => {
  for (const [platform, testContour, enabled] of [
    ['telegram',true,true], ['telegram',false,false], ['telegram',undefined,false],
    ['telegram','false',false], ['max',false,false], ['max',true,false]
  ]) {
    const week = {servings:4, shops:[2]};
    for (const options of [{}, {catalogId:12}, {week}, {week,catalogId:12}]) {
      let hooks, lookup;
      const el = {querySelector:()=>el, insertAdjacentHTML(){}, addEventListener(){}};
      el.parentNode = el;
      runInNewContext(code + '\nshowReferenceCard({id:1},options)', {
        state:{me:{platform,testContour}}, options, ui:{}, safeImage:()=>'', overlay:()=>el,
        RecipeReferenceCard:{render(){},mount(node,recipe,h){ hooks=h; return {}; }},
        RecipeAnalytics:{step(){},observe(){}}, toast(){}, pickPosition:()=>0, num:()=>'', esc:x=>x,
        api:async()=>({}), lookupProduct:(...args)=>{lookup=args;}
      });
      assert.equal(typeof hooks.groceries,'function');
      assert.equal(typeof hooks.saveRecipe,'function');
      assert.equal(hooks.portionCount,options.week?.servings);
      if (enabled) {
        hooks.lookup('Гречка');
        assert.deepEqual(lookup,['Гречка',options.week?.shops]);
      } else assert.equal(hooks.lookup,undefined);
    }
  }
});
