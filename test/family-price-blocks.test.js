import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runInNewContext} from 'node:vm';
import {setupFamilyPriceTest,assignFamilyPrice,purgeFamilyPriceTest} from '../src/family-price-experiment.js';

test('every four allocations contain two of each across restarts, cleanup, duplicate calls and a failed write',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'price-block-'));
  const file=path.join(dir,'blocks.sqlite');
  let db=new DatabaseSync(file);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  db.exec('CREATE TABLE product_analytics_metadata(key PRIMARY KEY,value); CREATE TABLE family_web_orders(id TEXT PRIMARY KEY)');
  const now=Date.now();
  setupFamilyPriceTest(db,now);
  const draws=[];
  for(let i=0;i<80;i++){
    const request={receipt:randomUUID(),offerRub:200};
    if(i===2){
      db.close();
      db=new DatabaseSync(file);
      setupFamilyPriceTest(db,now+1000);
      assert.equal(db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_price_blocks_since'").get().value,new Date(now).toISOString());
      purgeFamilyPriceTest(db,new Date(now+1).toISOString());
      assert.equal(db.prepare('SELECT count(*) n FROM family_price_assignments').get().n,0);
    }
    if(i===3){
      db.exec("CREATE TRIGGER broken BEFORE UPDATE ON family_price_block BEGIN SELECT RAISE(ABORT,'broken'); END");
      assert.throws(()=>assignFamilyPrice(db,request,now),/broken/);
      db.exec('DROP TRIGGER broken');
      assert.equal(db.prepare('SELECT count(*) n FROM family_price_assignments').get().n,1);
    }
    const chosen=assignFamilyPrice(db,request,now);
    assert.deepEqual(assignFamilyPrice(db,request,now),chosen);
    draws.push(chosen.variant);
    if(i%4===3)assert.deepEqual(draws.slice(-4).sort(),['month','month','week','week']);
  }
});

test('the browser retries the same receipt, honours old assignments and leaves checkout usable on failure',async()=>{
  const js=readFileSync(new URL('../src/family-web/quiz.js',import.meta.url),'utf8');
  const part=js.slice(js.indexOf('const priceKey='),js.indexOf('window.startFamilyQuiz ='));
  const storage=new Map(),posts=[],errors=[];
  let fail=true;
  const browser=()=>{
    const ctx={window:{familyPriceSeen(){}},crypto:{randomUUID},AbortSignal,track:event=>errors.push(event),
      localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
      fetch:async(url,options)=>{
        assert.equal(url,'/api/family-menu/price-assignment');
        posts.push(JSON.parse(options.body));
        if(fail)throw Error('offline');
        return {ok:true,json:async()=>({variant:'week'})};
      }};
    return runInNewContext(part+'\n;({choosePrice,requestPrice})',ctx);
  };
  const tab=browser();
  await tab.requestPrice(()=>false);
  assert.equal(posts.length,0);
  await Promise.all([tab.requestPrice(()=>true),tab.requestPrice(()=>true)]);
  assert.equal(posts.length,2);
  assert.equal(tab.choosePrice(),'fallback');
  assert.deepEqual(errors,['price_assignment_error']);
  fail=false;
  const reloaded=browser();
  await reloaded.requestPrice(()=>true);
  assert.equal(reloaded.choosePrice(),'week');
  assert.deepEqual(posts,[posts[0],posts[0],posts[0]]);
  assert.equal(browser().choosePrice(),'week');
  assert.ok(!storage.get('family-price-v2').includes(posts[0].receipt));
  storage.set('family-price-v2',JSON.stringify({variant:'month',expires:Date.now()+10000}));
  assert.equal(browser().choosePrice(),'month');
  storage.set('family-price-v2',JSON.stringify({variant:'month',expires:1}));
  assert.equal(browser().choosePrice(),'pending');
});

test('a live screen ignores old price assignments and keeps the new arm on reload without persisting the receipt',async()=>{
  const js=readFileSync(new URL('../src/family-web/quiz.js',import.meta.url),'utf8');
  const part=js.slice(js.indexOf('const priceKey='),js.indexOf('window.startFamilyQuiz ='));
  const saved=new Map([['family-price-v2',JSON.stringify({variant:'week',expires:Date.now()+60000})]]);
  const posts=[];
  const ctx=()=>({window:{familyPaywall:{},familyPriceSeen(){}},crypto:{randomUUID},AbortSignal,track:()=>{},
    localStorage:{getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)},
    fetch:async(_,options)=>{
      posts.push(JSON.parse(options.body));
      return {ok:true,json:async()=>({variant:'calendar'})};
    }});
  const tab=()=>runInNewContext(part+'\n;({choosePrice,requestPrice})',ctx());
  const first=tab();
  await first.requestPrice(()=>false);
  assert.equal(posts.length,0);
  assert.equal(first.choosePrice(),'pending');
  await first.requestPrice(()=>true);
  assert.equal(posts.length,1);
  assert.equal(posts[0].experiment,'paywall-v1');
  assert.equal(tab().choosePrice(),'calendar');
  assert.ok(!saved.get('family-paywall-v1').includes(posts[0].receipt));
});
