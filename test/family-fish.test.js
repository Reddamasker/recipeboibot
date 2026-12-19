import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {matches} from '../src/family-price-parser.js';
import {withExtraPrices} from '../src/family-prices.js';
import raw from '../src/family-web/moscow-20261218.json' with {type:'json'};
import '../public/family-menu-data.js';
import '../public/family-menu-engine.js';
import '../public/family-menu-options.js';

const now=Date.parse('2026-12-19T11:00:00Z');
const D=FamilyMenuData;
const fish=['f','cod','trout','pinkSalmon','salmon','hake','tuna','herring'];
const prices=withExtraPrices(raw,now);
const E=FamilyMenuEngine.withPrices(prices,now);
const state={...E.fresh(),store:9,shops:[9],devices:['stove','oven'],counts:Array.from({length:7},(_,i)=>[0,0,i===0?4:0])};

test('eight fish options have separate photos and exclusions, kitchen quantities reduce the basket',()=>{
  assert.deepEqual(FamilyOptions.groups.find(([name])=>name==='Рыба')[1],fish);
  assert.equal(new Set(fish.map(k=>FamilyOptions.assets[k])).size,8);
  const choices=E.choices(state,0,2);
  assert.equal(choices.filter(id=>id>=174).length,9);
  for(const key of fish){
    assert.ok(existsSync(new URL('../public'+FamilyOptions.assets[key],import.meta.url)));
    const ids=choices.filter(id=>D.dishes[id][1][key]);
    assert.ok(ids.length, key);
    const alternatives=E.choices({...state,excluded:[key]},0,2);
    assert.deepEqual(alternatives,choices.filter(id=>!ids.includes(id)));
    for(const id of ids){
      const x=structuredClone(state);
      x.plan[0][2]=id;
      const b=E.basket(x),row=b.rows.find(r=>r.k===key);
      assert.equal(b.missing,false,D.dishes[id][0]);
      assert.equal(row.required,4*D.dishes[id][1][key]);
      assert.ok(row.a>0 && row.pack.u);
      x.home[key]=row.required;
      assert.equal(E.basket(x).cost,b.cost-row.a);
    }
  }
});

test('each fish requires its own compatible product in the chosen store',()=>{
  assert.ok(matches('cod','Филе трески 300 г'));
  assert.ok(matches('trout','Стейк форели 500 г'));
  const feed=structuredClone(prices);
  delete feed.stores[9].items.cod;
  const e=FamilyMenuEngine.withPrices(feed,now);
  const options=e.choices(state,0,2);
  assert.ok(options.some(id=>D.dishes[id][1].trout));
  assert.ok(!options.some(id=>D.dishes[id][1].cod));
  for (const [k,name] of [
    ['cod','Печень трески 300 г'],['cod','Треска филе в панировке 300 г'],
    ['trout','Форель стейк копчёный 500 г'],['pinkSalmon','Горбуша филе в соусе 400 г'],
    ['salmon','Сёмга филе слабосолёное 500 г'],['hake','Хек фарш филе 300 г'],
    ['tuna','Тунец натуральный в масле 185 г'],['herring','Сельдь филе в масле с горчицей 220 г']
  ])assert.equal(matches(k,name),false,name);
});
