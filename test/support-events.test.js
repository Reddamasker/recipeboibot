import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
Object.assign(process.env,{BOT_PLATFORM:'telegram',TEST_CONTOUR:'false',ANALYTICS_OWNER_ID:'97111332'});
const {setupSupportEvents,supportAction,supportStats}=await import('../src/support-events.js');

test('operations are idempotent and reports exclude service accounts even when an order is bound later',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    assert.equal(supportStats(db),null);
    db.exec(`CREATE TABLE family_web_orders (id TEXT, mode TEXT, browser_hash TEXT, user_id TEXT, claimed_at TEXT);
      CREATE TABLE family_web_max_orders (order_id TEXT, owner_hash TEXT, internal INTEGER);
      CREATE TABLE users (id TEXT, telegram_id TEXT);
      INSERT INTO users VALUES ('staff','97111332'),('shopper','97111334');
      INSERT INTO family_web_orders VALUES ('unbound','live','a',NULL,NULL),('owner','live','b',NULL,NULL),
        ('bot','live','bot:local','shopper','bound'),('test','test','c',NULL,NULL),('max','live','d',NULL,'bound');
      INSERT INTO family_web_max_orders VALUES ('max','opaque',1);`);
    const now=Date.now();
    setupSupportEvents(db,now);
    setupSupportEvents(db,now+1000);
    for(const orderId of ['unbound','owner','bot','test','max']){
      const key={orderId,requestKey:randomUUID()};
      for(const action of ['open','submit','saved','repeat','saved','unapproved'])supportAction(db,key,action,now);
    }
    const key={senderId:'97111334',requestKey:randomUUID()};
    for(const action of ['open','open','submit','saved','repeat'])supportAction(db,key,action,now);
    for(const senderId of ['97111332','private-test:owner'])supportAction(db,{senderId,requestKey:randomUUID()},'open');
    const before=supportStats(db);
    assert.equal(before.since,new Date(now).toISOString());
    assert.equal(before.channels.site.saved,2);
    assert.equal(before.channels.site.repeat,0);
    assert.equal(before.channels.telegram.open,1);
    assert.equal(before.channels.telegram.saved,1);
    assert.equal(before.channels.telegram.repeat,0);
    assert.ok(!JSON.stringify(before).includes('97111334'));
    db.exec("UPDATE family_web_orders SET user_id='staff',claimed_at='bound' WHERE id='owner'");
    assert.equal(supportStats(db).channels.site.saved,1);
    assert.equal(supportStats(db,now-10000,now),null);
    const later=supportStats(db,now+120000,now+180000);
    assert.equal(later.channels.site.saved,0);
    assert.equal(later.channels.telegram.avgMs,null);
    db.exec('DROP TABLE support_events');
    assert.doesNotThrow(()=>supportAction(db,key,'error'));
    assert.equal(supportStats(db),null);
  }finally{db.close();}
});
