import test from 'node:test';
import assert from 'node:assert/strict';
import {comparePicks} from '../scripts/compare-recipe-picks.mjs';
import release from '../src/recipe-picks.json' with {type:'json'};

test('separate demand mix from a new answer and leave missing periods undefined',()=>{
  const old=structuredClone(release);
  delete old.answers['борщ'];
  const catalog=[['dish','хачапури','хачапури',20],['dish','борщ','борщ',80],['general','ужин','ужин',500]];
  const changed=[['dish','хачапури','хачапури',30],['dish','борщ','борщ',70]];
  const result=comparePicks(old,release,catalog,changed);
  assert.deepEqual(result.previous,{covered:20,total:100,percent:20});
  assert.equal(result.demandDeltaPoints,10);
  assert.equal(result.collectionDeltaPoints,70);
  assert.equal(result.current.percent,100);
  assert.equal(result.changes.length,1);
  assert.equal(result.changes[0].status,'added');
  const none=comparePicks(release,old,changed,[]);
  assert.equal(none.current.percent,null);assert.equal(none.demandDeltaPoints,null);
  assert.equal(none.collectionDeltaPoints,null);assert.equal(none.changes[0].status,'lost');
});
test('a change of leader does not inflate coverage',()=>{
  const old=structuredClone(release);
  old.answers['борщ'].items.reverse();
  const data=[['dish','борщ','борщ',12],['dish','борщ','борщ!',3]];
  const same=comparePicks(old,release,data,data);
  assert.equal(same.changes[0].status,'leaderChanged');
  assert.equal(same.changes[0].impressions,15);
  assert.equal(same.collectionDeltaPoints,0);
  assert.equal(comparePicks(release,release,data,data).changes.length,0);
});
