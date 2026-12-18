import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {build} from '../src/family-web/build.mjs';
import snapshot from '../src/family-web/moscow-20261218.json' with {type:'json'};

test('all calls to action start the website quiz, no direct Telegram links or tracking in the standalone file',()=>{
  const html=build();
  assert.ok(html.includes('Меню на троих') && html.includes('за 4 744 ₽'));
  assert.doesNotMatch(html,/\{\{(?:asset|bot|script|style)|<(?:script|img)\b[^>]*src="https?:|<iframe|ym\(|telegram-web-app\.js/);
  const links=[...html.slice(0,html.indexOf('<script>')).matchAll(/href="(https?:[^"]+)"/g)];
  assert.equal(links.length,0);
  assert.equal(html.split('<script>')[0].match(/data-start-quiz/g).length,4);
  assert.ok(!html.includes('family-web-events-v1'));
  assert.ok(build({online:true}).includes('family-web-events-v1'));
  assert.doesNotThrow(()=>new Script(html.split('<script>')[1].split('</script>')[0]));
});
test('all store and portion combinations use the same seven days and preserve gaps and rounding',()=>{
  const E=FamilyMenuEngine.withPrices(snapshot,Date.parse(snapshot.asOf)), state=E.fresh();
  assert.equal(E.stores.length,13);
  assert.equal(E.basket(state,12).cost,711300);
  assert.equal(E.basket(state,6).cost,474400);
  const complete=[1,6,7,8,9,12];
  for(let n=1;n<=6;n++){
    state.counts.forEach(day=>day.fill(n));
    E.stores.forEach((name,shop)=>{
      const basket=E.basket(state,shop), shares=E.mealShares(state,shop);
      assert.equal(basket.missing,!complete.includes(shop),name);
      if(basket.missing) {
        assert.equal(shares,null);
        assert.equal(basket.cost,null);
      } else {
        assert.equal(shares.flat().length,21);
        assert.equal(shares.flat().reduce((a,b)=>a+b,0),basket.cost);
        assert.equal(basket.a+basket.b,basket.cost);
      }
    });
  }
});
