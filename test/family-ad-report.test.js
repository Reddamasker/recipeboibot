import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {familyAdReport} from '../src/family-ad-report.js';
import {familyAdsVersion} from '../src/family-web/direct.mjs';
import {analyticsExcludedIds} from '../src/analytics-exclusions.js';

function setup(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE product_analytics_metadata(key PRIMARY KEY,value);
    CREATE TABLE family_web_attribution(visit PRIMARY KEY,consent_version,created_at,campaign_id,ad_id,yclid);
    CREATE TABLE family_order_attribution(order_id PRIMARY KEY,visit);
    CREATE TABLE family_web_events(visit,action,mode,created_at);
    CREATE TABLE family_web_orders(id PRIMARY KEY,mode,created_at,paid_at,claimed_at,user_id,amount_kopeks);
    CREATE TABLE family_web_max_orders(order_id PRIMARY KEY,owner_hash,internal);
    CREATE TABLE users(id PRIMARY KEY,telegram_id);
    INSERT INTO users VALUES('u','some-external-id'),('p','private-test:1234');
    INSERT INTO family_web_events VALUES ('private-visit','quiz','live','2026-12-19T13:02:00.000Z'),
      ('private-visit','checkout','live','2026-12-19T13:05:00.000Z'),
      ('private-visit','calculated','live','2026-12-19T13:03:00.000Z'),
      ('private-visit','error','test','2026-12-19T13:03:00.000Z');
  `);
  db.prepare("INSERT INTO users VALUES('owner',?)").run(analyticsExcludedIds.at(-1));
  db.prepare("INSERT INTO family_web_attribution VALUES('private-visit',?,'2026-12-19T13:01:00.000Z','901','303','12341234567890')").run(familyAdsVersion);
  return db;
}
const at='2026-12-19T14:00:00.000Z';
const start=db=>db.exec("INSERT INTO product_analytics_metadata VALUES('family_web_attribution_since','2026-12-19T13:00:00.000Z')");
test('ad performance counts visits separately, includes only real orders and never exports a click or user key',t=>{
  const db=setup(t);
  assert.equal(familyAdReport(db,at),null);
  start(db);
  assert.equal(familyAdReport(db,'2026-12-18T12:00:00.000Z'),null);
  for(const [id,user,mode,internal] of [['one','u','live'],['two',null,'live',0],['three',null,'live',1],
      ['four','p','live'],['five','owner','live'],['six',null,'test'],['seven',null,'live']]) {
    db.prepare(`INSERT INTO family_web_orders VALUES(?,?,'2026-12-19T13:06:00.000Z',?,?,?,34900)`).run(
      id,mode,id==='seven'?null:'2026-12-19T13:10:00.000Z',id==='seven'?null:'2026-12-19T13:11:00.000Z',user);
    db.prepare("INSERT INTO family_order_attribution VALUES(?,'private-visit')").run(id);
    if(internal!=null)db.prepare("INSERT INTO family_web_max_orders VALUES(?,'hidden-owner',?)").run(id,internal);
  }
  const r=familyAdReport(db,at);
  assert.deepEqual({...r.rows[0]},{campaign:'901',ad:'303',visits:1,quiz:1,calculated:1,checkout:1,errors:0,orders:3,paid:2,claimed:2,kopeks:69800});
  assert.doesNotMatch(JSON.stringify(r),/private-visit|12341234567890|hidden-owner|some-external-id|private-test|yclid/);
  assert.equal(familyAdReport(db,'2026-12-19T13:08:00.000Z').rows[0].paid,0);
  assert.deepEqual(familyAdReport(db,'2027-01-19T00:00:00.000Z').rows,[]);
  db.exec('DELETE FROM family_web_attribution');
  assert.deepEqual(familyAdReport(db,at).rows,[]);
});
test('a visit without a browser delivery is retained and a mismatched consent is ignored',t=>{
  const db=setup(t);start(db);
  db.exec("DELETE FROM family_web_events;UPDATE family_web_attribution SET ad_id=NULL");
  const {rows}=familyAdReport(db,at);
  assert.equal(rows[0].ad,null);
  assert.equal(rows[0].visits,1);
  assert.equal(rows[0].quiz,0);
  db.exec("UPDATE family_web_attribution SET consent_version='obsolete'");
  assert.equal(familyAdReport(db,at).rows.length,0);
});
