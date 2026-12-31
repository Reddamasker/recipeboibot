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

test('test and live describe the same package and render it once on a priced result',()=>{
  for(const mode of ['test','live']){
    const {template}=presentation(mode);
    const hero=template.match(/<section class="hero wrap">[\s\S]*?<\/section>/)?.[0];
    assert.ok(hero?.includes('Рассчитать для моей семьи'));
    assert.ok(hero.includes('Доступ на 30 дней за 200 ₽'));
    assert.equal((template.match(/data-start-quiz/g)||[]).length,4);
    for(const id of ['sample','ex-base','ex-both','ex-gain','ex-month','payment','resume-order','shops','result'])
      assert.equal(template.split('id="'+id+'"').length,2,id);
    assert.ok(template.includes('class="hero-shop '));
    assert.doesNotMatch(template,/автопродлен|data-portion|data-pack|id="berry-pot"/i);
    assert.doesNotMatch(hero,/Расчёт бесплатный|200 ₽ за 30 дней|Сейчас оплата тестовая|Платёж разовый|\{\{payment-note\}\}/);
    assert.match(template,/Что входит в стоимость\?<\/summary><p>200 ₽ за 30 дней[^<]+В один платёж входят[^<]+импорт рецептов из соцсетей[^<]+личная книга рецептов/);
    const page=build({online:true,mode,ads:mode==='live'});
    assert.equal(page.split('Что ещё получаете в боте').length,2);
    const extras=page.match(/<section class="fq-extras"[^>]*>([\s\S]+?)<\/section>/)?.[1];
    assert.deepEqual([...extras.matchAll(/<li>([^<]+)<\/li>/g)].map(m=>m[1]),[
      'Импорт рецептов из соцсетей по ссылке','Личную книгу рецептов с поиском'
    ]);
    assert.match(extras,/Всё это входит в семейный доступ на 30 дней/);
    assert.doesNotMatch(page,/Подбор блюд из того, что есть дома|подбор блюд по продуктам|У «ВкусВилла» общие цены|Москва, цены каталога на|class="fq-disclaimer"/i);
    assert.match(page,/Для одной из следующих недель не хватает цен/);
    assert.doesNotMatch(page,/Импорт по личной подписке|7 дней бесплатно|\{\{included-features\}\}/);
  }
});

test('test ships only the shopping illustration, live retains both, local preview stays independent',()=>{
  for(const mode of ['test','live','preview']){
    const page=build({online:true,mode,ads:true});
    const art=page.match(/window\.familyPaywall=(\{[^\n]+\});/)?.[1];
    assert.equal(page.includes('data-family-paywall="v1"'),mode!=='preview');
    assert.equal(page.includes('.fq-art svg'),mode!=='preview');
    if(mode==='preview')assert.equal(art,undefined);
    else assert.deepEqual(Object.keys(JSON.parse(art)),mode==='test'?['shopping']:['shopping','calendar']);
  }
});

test('static presentation round-trips the page without transporting local checkout JS',()=>{
  for (const mode of ['test','live']) {
    const {template,assets}=presentation(mode);
    const original=build({online:true,mode,ads:mode==='live'}).replaceAll('\r\n','\n');
    const script=original.match(/<script>([\s\S]+?)<\/script>/)[1];
    assert.ok(!template.includes('const familyPageMode='));
    assert.equal(template.includes('id="family-ads"'),mode==='live');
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
