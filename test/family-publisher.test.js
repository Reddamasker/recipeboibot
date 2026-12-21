import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {options,presentation} from '../scripts/deploy-family-landing.mjs';
import {build} from '../src/family-web/build.mjs';

test('family publisher requires an explicit action and scopes rollback to one site',()=>{
  for (const bad of [[],['--live'],['--apply','--rollback'],['--check','--apply'],['--apply','--test','--live'],['--apply','--max']])
    assert.throws(()=>options(bad));
  assert.deepEqual(options(['--check']).modes,['test','live']);
  assert.deepEqual(options(['--apply','--test','--rollback']),{apply:true,rollback:true,modes:['test']});
  assert.throws(()=>presentation('preview'));
});

test('static presentation round-trips the page without transporting local checkout JS',()=>{
  for (const mode of ['test','live']) {
    const {template,assets}=presentation(mode);
    const original=build({online:true,mode,ads:mode==='live'}).replaceAll('\r\n','\n');
    const script=original.match(/<script>([\s\S]+?)<\/script>/)[1];
    assert.ok(!template.includes('const familyPageMode='));
    assert.equal(template.includes('id="family-ads"'),mode==='live');
    assert.equal(template.includes('Сейчас оплата тестовая'),mode==='test');
    let restored=template.replace('{{runtime}}',()=>script);
    for(const [,url] of original.matchAll(/<img\b[^>]*?\bsrc="(\/assets\/[^"]+)"/g)){
      const buffer=readFileSync(new URL('../public'+url,import.meta.url));
      const key=createHash('sha256').update(buffer).digest('hex')+'.'+url.split('.').at(-1);
      assert.equal(assets[key],buffer.toString('base64'));
      restored=restored.replace('/family-menu/media/'+key,url);
    }
    assert.equal(restored===original,true);
  }
});
