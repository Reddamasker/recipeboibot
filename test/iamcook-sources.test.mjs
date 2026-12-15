import test from 'node:test';
import assert from 'node:assert/strict';
import {iamcookSnapshot} from '../scripts/iamcook-sources.mjs';

const url='https://www.iamcook.ru/showrecipe/1234';
const recipe='<script type="application/ld+json">'+JSON.stringify({
  '@type':'Recipe',name:'Оладьи',author:{name:'Аймкук'},image:'https://img.iamcook.ru/example.jpg',
  aggregateRating:{ratingValue:'4.85',ratingCount:'210'}
})+'</script>';
const body='<div class="authorinfo"><div class="ailink"><a href="/user/23">Автор примера</a></div></div>'+
  '<div class="ilist"><div><p>Кефир 200 мл</p><p><a>Мука</a> 120 г</p></div></div>'+
  '<div class="instructions"><p>Смешать.</p><p><div class="primg"><img></div></p><p>Выпечь.</p></div>'+
  '<div class="recipehint"><p>Отзыв</p></div>';
test('single rated publication uses displayed author and excludes photos and comments from cooking steps',()=>{
  const r=iamcookSnapshot(recipe+body,url,'2026-12-15');
  assert.equal(r.author,'Автор примера');assert.equal(r.rating,4.85);assert.equal(r.votes,210);
  assert.deepEqual(r.ingredients,['Кефир 200 мл','Мука 120 г']);
  assert.deepEqual(r.steps,['Смешать.','Выпечь.']);
  assert.equal(r.date,'2026-12-15');
});
test('ignore mixed publications, hidden counts, wrong domains or unverified authors',()=>{
  for(const s of [recipe+recipe+body,recipe.replace('210','0')+body,recipe+body.replace('ailink','other'),recipe+body.replace('instructions','other')]){
    assert.throws(()=>iamcookSnapshot(s,url));
  }
  assert.throws(()=>iamcookSnapshot(recipe+body,url.replace('iamcook.ru','example.org')));
});
