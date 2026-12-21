import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {migrateFamilyOrderPrices} from '../src/family-order-pricing.js';
import {setupFamilyPriceTest, familyPriceReport} from '../src/family-price-experiment.js';

function oldDb(){
  const db=new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS family_web_orders (
      inv_id INTEGER PRIMARY KEY, id TEXT UNIQUE, amount_kopeks INTEGER NOT NULL CHECK(amount_kopeks = 34900),
      paid_at TEXT, consent_text TEXT, payload_json TEXT);
    CREATE INDEX family_web_orders_created ON family_web_orders(paid_at);
    CREATE TABLE family_web_max_orders(order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE);
    INSERT INTO family_web_orders VALUES(11,'old',34900,NULL,'old terms','{}'),(12,'paid',34900,'2026-12-19','prior terms','{}');
    INSERT INTO family_web_max_orders VALUES('old'),('paid');
    CREATE TABLE product_analytics_metadata(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE family_price_signals(receipt TEXT,action TEXT,variant TEXT,scenario TEXT,edition TEXT,created_at TEXT,PRIMARY KEY(receipt,action));
    INSERT INTO family_price_signals VALUES('old','price_seen','week','single',NULL,'2026-12-20');
  `);
  return db;
}

test('migrating a fixed-price database preserves old receipts, dependent rows, indexes and historical signals',t=>{
  const db=oldDb();t.after(()=>db.close());
  const rows=()=>db.prepare('SELECT * FROM family_web_orders ORDER BY inv_id').all();
  const old=rows();
  for(let i=0;i<2;i++){
    migrateFamilyOrderPrices(db);
    setupFamilyPriceTest(db,Date.UTC(2026,11,21));
    assert.deepEqual(rows(),old);
    assert.equal(db.prepare('SELECT count(*) n FROM family_web_max_orders').get().n,2);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name='family_web_orders_created'").get());
    assert.equal(db.prepare('SELECT offer_rub FROM family_price_signals').get().offer_rub,349);
    assert.equal(familyPriceReport(db,'2026-12-19','2026-12-20','2026-12-21'),null);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  }
  db.exec("INSERT INTO family_web_orders(inv_id,id,amount_kopeks) VALUES(13,'new',20000)");
  assert.throws(()=>db.exec("INSERT INTO family_web_orders(inv_id,id,amount_kopeks) VALUES(14,'bad',5000)"));
  assert.throws(()=>db.exec("INSERT INTO family_web_max_orders VALUES('missing')"));
});
test('failed schema check rolls back fully and restores enforcement',t=>{
  const db=oldDb();t.after(()=>db.close());
  db.exec("PRAGMA foreign_keys=OFF; INSERT INTO family_web_max_orders VALUES('missing'); PRAGMA foreign_keys=ON");
  assert.throws(()=>migrateFamilyOrderPrices(db),/integrity/);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
  assert.equal(db.prepare('SELECT count(*) n FROM family_web_orders').get().n,2);
  assert.throws(()=>db.exec("INSERT INTO family_web_orders(inv_id,id,amount_kopeks) VALUES(13,'new',20000)"));
  assert.equal(db.isTransaction,false);
});
