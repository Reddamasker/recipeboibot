import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,rmSync} from 'node:fs';
import vm from 'node:vm';
const file='data/menu-activity-'+randomUUID()+'.sqlite';
Object.assign(process.env,{DATABASE_PATH:file,BOT_PLATFORM:'telegram',TEST_CONTOUR:'true',TELEGRAM_BOT_TOKEN:'test',TELEGRAM_POLLING:'false',DINNER_LLM_ENABLED:'false',DINNER_IMAGES_ENABLED:'false',OPENAI_API_KEY:'disabled'});
const {db,upsertTelegramUser}=await import('../src/db.js');
const {acceptProductEvents}=await import('../src/product-analytics.js');
const {familyUsage,maxUsage,validMaxUsage}=await import('../src/family-usage.js');
const {menuFields}=await import('../src/menu-activity.js');
test.after(()=>{db.close();for(const ext of ['','-wal','-shm'])rmSync(file+ext,{force:true});});
const card={week:2,day:1,meal:2,dish:0};
const action=(menu=card)=>({id:randomUUID(),event:'workspace_interaction',step:'other',flowId:randomUUID(),durationMs:345,kind:'family_recipe',outcome:'visible',menu});
test('menu activity is private, typed, batched and idempotent',()=>{
  const uid=upsertTelegramUser({id:72003001}).id;
  const events=[action(),{id:randomUUID(),event:'menu_observation',step:'other',menu:{week:3,day:6,view:'day'}}];
  for(let i=0;i<2;i++)assert.equal(acceptProductEvents(uid,{events}).accepted.length,2);
  assert.equal(db.prepare('SELECT count(*) n FROM product_events WHERE user_id=?').get(uid).n,2);
  assert.throws(()=>acceptProductEvents(null,{visitor:randomUUID(),events}));
  for(const field of [{week:0},{day:7},{meal:3},{dish:999999},{dish:'user title'},{dish:randomUUID()},{url:'secret'},{title:'private'}])
    assert.throws(()=>acceptProductEvents(uid,{events:[action(),action({...card,...field})]}));
  assert.equal(db.prepare('SELECT count(*) n FROM product_events WHERE user_id=?').get(uid).n,2);
  assert.throws(()=>acceptProductEvents(uid,{events:[{...events[1],free:'answer'}]}));
  assert.deepEqual(menuFields(action({...card,dish:'private'})),{menu:{...card,dish:'private'}});
  assert.deepEqual(menuFields({...action(),menu:undefined}),{});
});
const now=Date.parse('2026-12-22T13:00:00Z'),time=minutes=>new Date(now+minutes*60000).toISOString();
const hash=s=>createHash('sha256').update(s).digest('hex');
function setup(){
  const d=new DatabaseSync(':memory:');
  d.exec(`CREATE TABLE users(id,telegram_id);
    CREATE TABLE family_web_orders(id,user_id,mode,browser_hash,claimed_at,paid_at,created_at,expires_at,amount_kopeks);
    CREATE TABLE family_web_max_orders(order_id,owner_hash,internal);
    CREATE TABLE family_order_editions(order_id,edition);
    CREATE TABLE family_live_max_access(user_id,expires_at);
    CREATE TABLE product_events(user_id,created_at,event,detail_json,duration_ms,flow_id);
    CREATE TABLE menu_week_edits(user_id,scope,version,data_json);
    CREATE TABLE product_analytics_metadata(key,value);
    INSERT INTO users VALUES('u','123456'),('m','max:856123'),('hidden','6971956699');
    INSERT INTO family_live_max_access VALUES('m','2027-01-15');
    INSERT INTO family_order_editions VALUES('first','budget'),('second','list');
    INSERT INTO menu_week_edits VALUES('u','first',2,'{"checked":["secret"],"state":{"name":"private"}}');`);
  d.prepare('INSERT INTO product_analytics_metadata VALUES(?,?)').run('menu_activity_since',time(-75));
  const order=(id,u,at,mode='live',prefix='')=>d.prepare('INSERT INTO family_web_orders VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id,u,mode,prefix+id,at==null?null:time(at),time((at??-30)-1),time((at??-30)-2),time(500),20000);
  order('first','u',-100);order('second','u',-10);order('test','u',-8,'test');order('owner','hidden',-18);
  order('remote',null,-35,'live','bot:');order('private-max',null,-26);order('waiting',null,null);
  d.prepare('INSERT INTO family_web_max_orders VALUES(?,?,?)').run('remote',hash('family-live-owner-v1:m'),0);
  d.prepare('INSERT INTO family_web_max_orders VALUES(?,?,?)').run('private-max',hash('x'),1);
  const event=(u,t,event,detail={},flow=null)=>d.prepare('INSERT INTO product_events VALUES(?,?,?,?,?,?)').run(u,time(t),event,JSON.stringify(detail),null,flow);
  const dish={kind:'family_recipe',outcome:'visible',menu:card};
  event('u',-110,'workspace_interaction',dish);event('u',-90,'workspace_view',{feature:'meal_plan'});
  event('u',-60,'telemetry_health',{dropped:2});event('u',-49,'workspace_interaction',dish);
  event('u',-45,'workspace_interaction',{kind:'family_groceries',outcome:'started'});
  event('u',-44,'workspace_interaction',{kind:'family_groceries',outcome:'visible'});
  event('u',-43,'workspace_interaction',{kind:'family_swap',outcome:'cancelled'});
  event('u',-42,'menu_saved');event('u',-41,'client_error');event('u',-5,'menu_observation',{menu:{week:1,view:'week'}});
  event('m',-32,'workspace_interaction',dish);return d;
}
test('paid cohorts exclude internal and test orders, clip later purchases, retain partial history and distinguish receipt from action',async()=>{
  const d=setup(),get=q=>familyUsage(d,new URLSearchParams(q),{now,transport:async()=>new Response('',{status:503})});
  const r=await get('source=budget');
  assert.equal(r.total,1);
  const u=r.items[0].usage;
  assert.equal(u.revisions,2);assert.equal(u.checked,1);
  assert.deepEqual(u.counts,{sessions:2,days:1,recipes:1,shopping:1,swaps:0,checks:0,writes:1,errors:1,dropped:2});
  assert.equal(u.events.find(p=>p.kind==='family_recipe').title,globalThis.FamilyMenuData.dishes[0][0]);
  assert.doesNotMatch(JSON.stringify(r),/secret|private|123456/);
  assert.equal((await get('source=list')).items[0].usage.total,1);
  assert.equal((await get('source=site')).total,3);assert.equal((await get('source=tagged')).total,2);
  assert.equal((await get('platform=max')).items[0].usage,null);
  assert.equal((await get('platform=telegram')).total,3);
  assert.equal((await get('')).total,4);
  await assert.rejects(get('source=unknown'));await assert.rejects(get('offset=1'));
  d.close();
});
test('MAX resolves opaque owner only and rejects another order, extra fields and missing counters',async()=>{
  const d=setup();
  let requests,reply;
  const r=await familyUsage(d,new URLSearchParams('source=bot'),{now,token:'a'.repeat(48),origin:'https://recipeboibot-max.89-223-123-75.sslip.io',
    transport:async(_,init)=>{const input=JSON.parse(init.body);requests=input.items;reply=maxUsage(d,input);return Response.json(reply);}});
  assert.equal(r.items[0].usage.counts.recipes,1);
  assert.ok(validMaxUsage(reply,requests));
  for(const mutate of [s=>s.key='other',s=>s.events[0].menu.title='private',s=>delete s.counts.sessions,s=>s.events[0].at=time(-60)]){
    const bad=structuredClone(reply);mutate(bad.items[0]);assert.equal(validMaxUsage(bad,requests),false);
  }
  assert.throws(()=>maxUsage(d,{version:1,items:[{...requests[0],userId:'other'}]}));
  d.close();
});
test('hidden and repeated renders do not create extra week or day views, scrolling and switching weeks do',()=>{
  const events=[],listeners={},frames=[];
  const ctx=vm.createContext({document:{visibilityState:'hidden',addEventListener(){},removeEventListener(){}},
    requestAnimationFrame(fn){frames.push(fn);return frames.length;},addEventListener(k,f){listeners[k]=f;},removeEventListener(k){delete listeners[k];},
    RecipeAnalytics:{visible:e=>e.shown,event:(name,step,data)=>events.push(data.menu)}});
  ctx.window=ctx;
  vm.runInContext(readFileSync(new URL('../public/family-menu-analytics.js',import.meta.url),'utf8'),ctx);
  const group={dataset:{group:'3'},shown:false},main={shown:true,isConnected:true,querySelectorAll:()=>[group]};
  const watch=ctx.FamilyMenuAnalytics.watch(main,1),flush=()=>frames.splice(0).forEach(f=>f());
  watch.draw('week',0);flush();assert.equal(events.length,0);
  ctx.document.visibilityState='visible';watch.draw('week',0);flush();watch.draw('week',0);flush();
  group.shown=true;listeners.scroll();flush();listeners.scroll();flush();watch.stop();
  const next=ctx.FamilyMenuAnalytics.watch(main,2);next.draw('week',0);flush();next.stop();
  assert.deepEqual(events.map(x=>[x.view,x.week]),[['week',1],['day',1],['week',2],['day',2]]);
});

test('only an authenticated, original menu_observation confirms the matching delivery marker',async()=>{
  const {setupFulfillment,issueFulfillment}=await import('../src/family-fulfillment.js');
  const uid=upsertTelegramUser({id:80198923}).id,other=upsertTelegramUser({id:80198924}).id;
  setupFulfillment(db,false);
  const order={id:randomUUID(),paidAt:new Date(Date.now()-3000).toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()};
  const marker=issueFulfillment(db,uid,order,Date.now()-2000),later=issueFulfillment(db,uid,{...order,id:randomUUID()});
  const event={id:randomUUID(),event:'menu_observation',step:'other',menu:{week:2,view:'week'},deliveryMarker:marker};
  const read=m=>db.prepare('SELECT visible_at FROM family_delivery_reads WHERE marker=?').get(m).visible_at;
  assert.throws(()=>acceptProductEvents(null,{visitor:randomUUID(),events:[event]}));
  for(const changes of [{deliveryMarker:'bad'},{menu:{week:2,view:'day',day:2}},{event:'client_error'}])
    assert.throws(()=>acceptProductEvents(uid,{events:[{...event,...changes}]}),{status:400});
  acceptProductEvents(other,{events:[{...event,id:randomUUID()}]});
  assert.equal(read(marker),null);
  acceptProductEvents(uid,{events:[event]});
  assert.ok(read(marker));
  acceptProductEvents(uid,{events:[{...event,deliveryMarker:later}]});
  assert.equal(read(later),null);
  const detail=db.prepare('SELECT detail_json FROM product_events WHERE id=?').get(event.id).detail_json;
  assert.equal(detail.includes(marker),false);
  assert.equal(detail.includes(order.id),false);
});
