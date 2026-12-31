// First-party product diagnostics. Never accept forms, messages, dish names, links or external IDs.
const day=86400000;
const id=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const number=(n,max,min=0)=>Number.isInteger(n)&&n>=min&&n<=max;
const object=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&
  Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const unique=(arr,max,ok)=>Array.isArray(arr)&&arr.length<=max&&arr.every(ok)&&new Set(arr).size===arr.length;
const appliances=['stove','oven','airfryer','multi','microwave','grill','steam'];
const types=['any','quick','simple','variety'];
const validStep=[
  a=>unique(a,13,x=>number(x,12)),
  a=>Array.isArray(a)&&a.length===2&&number(a[0],6,1)&&number(a[1],6-a[0]),
  a=>Array.isArray(a)&&a.length===21&&a.every(x=>number(x,6)),
  a=>number(a,999999,1),
  a=>object(a,['style','devices'])&&types.includes(a.style)&&unique(a.devices,7,x=>appliances.includes(x)),
  a=>number(a,250),a=>number(a,250),
  a=>(object(a,['store','cost'])&&number(a.store,12)&&(a.cost===null||number(a.cost,10000000000)))||
    (object(a,['store','cost','base','first','second','single','month'])&&number(a.store,12)&&number(a.first,12)&&
      (a.second===null||number(a.second,12)&&a.second!==a.first&&a.first===a.store)&&
      number(a.cost,10000000000)&&number(a.single,10000000000,a.cost)&&number(a.base,10000000000,a.single)&&
      number(a.month,40000000000,-40000000000))
];
const payment=['created','returned','failed_return','no_key','expired','timeout','paid_screen','storage_error',
  'checkout_rejected','checkout_network','checkout_unavailable','checkout_limit','checkout_invalid','retry_pay','resume','checkout_timeout'];
const reasons=['price','menu','shop','app','technical','later','exploring','long','payment','other'];
const sections=['offer','comparison','questions','footer','week','dish','pantry'];
const landingCodes=new Set([...sections.flatMap(key=>['seen_'+key,'time_'+key]),
  'shop_control','shop_picker','shop_choice',
  'berry','berry_day','berry_recipe','berry_stock','berry_portions','berry_list',
  'depth_25','depth_50','depth_75','depth_95','compare','faq','top','terms','privacy',
  'faq_0','faq_1','faq_2','faq_3','faq_4','faq_5','month','products','stores',
  'sample_ready','sample_error','start_header','start_offer','start_bottom','start_edit',
  'meter_loaded','meter_error','meter_hit','meter_stopped']);
function validEvent(e) {
  if(!object(e,['seq','step','kind','ms','value','ago'])||!number(e.seq,128,1)||!number(e.step,8)||!number(e.ms,day)||!number(e.ago,600000))return false;
  const {step,kind,value}=e;
  if(kind==='landing')return step===0&&landingCodes.has(value)&&(value.startsWith('time_')?e.ms>0:e.ms===0);
  if(kind==='sample')return step===7&&validStep[0](value)&&value.length>0;
  if(kind==='breakdown')return step===7&&['month','products','stores'].includes(value);
  if(kind==='reason')return reasons.includes(value);
  if(step===8)return payment.includes(kind)&&value===null;
  if(kind==='open'||kind==='pause'||kind==='close')return value===null;
  if(kind==='block')return [0,2,3,4,5,6].includes(step)&&value===null;
  if(kind==='platform'||kind==='submit')return step===7&&['telegram','max'].includes(value);
  if(kind==='terms_on'||kind==='terms_off')return step===7&&value===null;
  if(kind==='pay_ready')return step===7&&[null,'shopping','calendar'].includes(value)&&e.ms===0;
  if(['terms_seen','pay_seen','pay_blocked'].includes(kind))return step===7&&value===null&&e.ms===0;
  return (kind==='change'||kind==='done'&&step<7||kind==='result'&&step===7)&&validStep[step](value);
}
export function purgeFamilyDetails(db,now=Date.now()){
  const before=new Date(now-30*day).toISOString();
  db.prepare('DELETE FROM family_quiz_steps WHERE created_at<=?').run(before);
  db.prepare('DELETE FROM family_order_steps WHERE created_at<=?').run(before);
}
export function setupFamilyDetails(db,now=Date.now()){
  db.exec(`CREATE TABLE IF NOT EXISTS family_quiz_steps(
    visit TEXT NOT NULL, seq INTEGER NOT NULL, step INTEGER NOT NULL, kind TEXT NOT NULL,
    active_ms INTEGER NOT NULL, answer TEXT, created_at TEXT NOT NULL,
    attempt INTEGER NOT NULL, dropped INTEGER NOT NULL, PRIMARY KEY(visit,seq));
    CREATE INDEX IF NOT EXISTS family_quiz_date ON family_quiz_steps(created_at);
    CREATE INDEX IF NOT EXISTS family_event_date ON family_web_events(mode,created_at);
    CREATE TABLE IF NOT EXISTS family_order_steps(
      order_id TEXT PRIMARY KEY REFERENCES family_web_orders(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, basket INTEGER, handoff_at TEXT, handoffs INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS family_order_steps_date ON family_order_steps(created_at);`);
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)').run('family_quiz_steps_since',new Date(now).toISOString());
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)').run('family_landing_since',new Date(now).toISOString());
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)').run('family_hero_shop_since',new Date(now).toISOString());
  db.prepare('INSERT OR IGNORE INTO product_analytics_metadata VALUES(?,?)').run('family_pay_controls_since',new Date(now).toISOString());
  const expire=()=>{try{purgeFamilyDetails(db);}catch{console.warn('family_details_cleanup_failed');}};
  expire();
  setInterval(expire,3600000).unref();
}
export function recordFamilyDetails(db,data,now=Date.now()){
  if(!object(data,['visit','events','attempt','dropped'])||typeof data.visit!=='string'||!id.test(data.visit)||
    !number(data.attempt,18,1)||!number(data.dropped,128)||!Array.isArray(data.events)||
    !number(data.events.length,8,1)||!data.events.every(validEvent))return false;
  const insert=db.prepare('INSERT OR IGNORE INTO family_quiz_steps VALUES(?,?,?,?,?,?,?,?,?)');
  db.exec('SAVEPOINT family_quiz_batch');
  try {
    for(const {seq,step,kind,ms,value,ago} of data.events)
      insert.run(data.visit,seq,step,kind,ms,value===null?null:JSON.stringify(value),new Date(now-ago).toISOString(),data.attempt,data.dropped);
    db.exec('RELEASE family_quiz_batch');
    return true;
  }catch(err){
    db.exec('ROLLBACK TO family_quiz_batch; RELEASE family_quiz_batch');
    throw err;
  }
}
export function recordFamilyBasket(db,order,amount,at) {
  if(!number(amount,10000000000))return;
  db.prepare('INSERT OR IGNORE INTO family_order_steps(order_id,created_at,basket) VALUES(?,?,?)').run(order,at.toISOString(),amount);
}
// Called after the response for our own redirect form finishes. The external page is unobservable.
export function familyFormSent(db,order,at=new Date()) {
  db.prepare(`INSERT INTO family_order_steps(order_id,created_at,handoff_at,handoffs)
    SELECT id,created_at,?,1 FROM family_web_orders WHERE mode='live' AND id=? AND paid_at IS NULL
    ON CONFLICT(order_id) DO UPDATE SET handoff_at=excluded.handoff_at, handoffs=MIN(1000,handoffs+1)`).run(at.toISOString(),order);
}
export function orderAnswers(payload) {
  try {
    const {adults,kids,state:s}=JSON.parse(payload);
    const fields=[s.shops,[adults,kids],s.counts.flat(),s.limit,{style:s.style,devices:s.devices??(s.noOven?['stove']:['stove','oven'])},
      s.excluded.length,Object.keys(s.home).length];
    return fields.map((v,i)=>validStep[i](v)?v:null);
  }catch{return null;}
}
