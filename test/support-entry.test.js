import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import path from 'node:path';
import {tmpdir} from 'node:os';

const dir=mkdtempSync(path.join(tmpdir(),'support-entry-'));
const origin='https://recipeboibot-test.89-223-123-75.sslip.io';
Object.assign(process.env,{DATABASE_PATH:path.join(dir,'support.sqlite'),BOT_PLATFORM:'telegram',TEST_CONTOUR:'true',
  TELEGRAM_POLLING:'false',TEST_BOT_USERNAME:'recipeboi_test_bot',APP_URL:origin,TELEGRAM_BOT_TOKEN:'test-only',
  ROBOKASSA_MERCHANT_LOGIN:'unit-test-store',ROBOKASSA_PASSWORD1:'password-one',ROBOKASSA_PASSWORD2:'password-two',
  ROBOKASSA_HASH_ALGORITHM:'md5',ROBOKASSA_TEST:'true',PAYMENT_TAX:'none',FAMILY_CHECKOUT_PREVIEW:'0',LEGACY_RECIPE_FLOWS_ENABLED:'false'});
const requests=[], network=globalThis.fetch;
let rejectOwner=false;
globalThis.fetch=async (url,options)=>{
  if(String(url).startsWith('http://127.0.0.1:'))return network(url,options);
  assert.match(String(url),/^https:\/\/api\.telegram\.org\/bottest-only\/(sendMessage|answerCallbackQuery)$/);
  const body=JSON.parse(options.body);
  if(body.chat_id)requests.push(body);
  if(rejectOwner&&String(body.chat_id)==='6971956699')throw Error('offline');
  return Response.json({ok:true,result:{message_id:requests.length}});
};
const {db,resolvePrivateTelegramUser,getPendingIntent}=await import('../src/db.js');
const {handleChatUpdate}=await import('../src/telegram.js');
const {createFamilyCheckout}=await import('../src/family-checkout.js');
const {createServer}=await import('../src/server.js');
const {flushFeedback}=await import('../src/feedback.js');
const {renderSupportWeek}=await import('../src/support-chat.js');
const {supportStats}=await import('../src/support-events.js');
test.after(()=>{globalThis.fetch=network;db.close();rmSync(dir,{recursive:true,force:true});});
const look=id=>requests.findLast(row=>String(row.chat_id)===String(id));
const buttons=row=>row.reply_markup.inline_keyboard.flat();
const callback=(row,text)=>buttons(row).find(button=>button.text===text)?.callback_data;
const mail=/support@dishfinder\.ru/;
let seq=0;
function buyer(id){
  const from={id,first_name:'Покупатель'}, chat={id,type:'private'};
  return {from,chat,user:resolvePrivateTelegramUser(from),
    send:text=>handleChatUpdate({message:{chat,from,message_id:++seq,text}}),
    tap:data=>handleChatUpdate({callback_query:{id:'test-'+ ++seq,data,from,message:{chat,message_id:seq}}}),
    last:()=>look(id)};
}
const orderInput=()=>({checkoutKey:randomBytes(32).toString('hex'),consent:true,
  payload:{adults:2,kids:0,state:{...FamilyMenuEngine.fresh(),plan:Array.from({length:7},()=>[0,1,2]),
    counts:Array.from({length:7},()=>[1,2,0])}}});

test('Telegram without a Mini App or subscription saves in two taps, reuses the case and keeps previous work',async()=>{
  const customer=buyer(41710001);
  await customer.send('/start');
  const welcome=customer.last();
  assert.match(welcome.text,mail);
  const prior=getPendingIntent(customer.user.id);
  await customer.tap(callback(welcome,'Нужна помощь'));
  const choices=customer.last();
  assert.deepEqual(buttons(choices).map(b=>b.text),['Не открывается меню','Оплатил, доступа нет','Другая проблема']);
  rejectOwner=true;
  await customer.tap(callback(choices,'Не открывается меню'));
  const first=customer.last();
  assert.match(first.text,/Обращение №[0-9A-F]{10} сохранено\. Ответим в этом чате\. Повторно платить не нужно\./);
  assert.equal(callback(first,'Получить неделю в чате'),undefined);
  await customer.tap(callback(choices,'Не открывается меню'));
  assert.equal(first.text,customer.last().text);
  const ref=db.prepare('SELECT * FROM support_cases WHERE user_id=?').get(customer.user.id);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM support_incoming WHERE case_id=?').get(ref.id).n,1);
  rejectOwner=false;
  db.prepare('UPDATE feedback_messages SET next_attempt_at=0 WHERE user_id=?').run(customer.user.id);
  const delivered=[];
  await flushFeedback(async row=>delivered.push(row.caseNumber));
  assert.deepEqual(delivered,[ref.number]);
  await customer.tap(callback(first,'Добавить подробности'));
  await customer.send('После открытия вижу белый экран');
  assert.match(customer.last().text,new RegExp(ref.number));
  assert.deepEqual(getPendingIntent(customer.user.id),prior);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM support_incoming WHERE case_id=?').get(ref.id).n,2);
  await customer.tap(callback(first,'Статус обращения'));
  assert.match(customer.last().text,/ждёт ответа/);
  const other=buyer(41710002);
  await other.tap(callback(first,'Статус обращения'));
  assert.doesNotMatch(other.last().text,new RegExp(ref.number));
  assert.match(other.last().text,/недоступно/);
  await customer.tap(callback(choices,'Другая проблема'));
  await customer.send('/cancel');
  assert.deepEqual(getPendingIntent(customer.user.id),prior);
  assert.equal(supportStats(db),null,'test traffic excluded');
});

test('a week is sent only on request to the bound owner and entitlement is checked again on every tap',async()=>{
  const customer=buyer(41710003), other=buyer(41710004);
  const data=orderInput(),order=createFamilyCheckout(data);
  db.prepare('UPDATE family_web_orders SET paid_at=?,claimed_at=?,user_id=?,expires_at=? WHERE id=?')
    .run(new Date().toISOString(),new Date().toISOString(),customer.user.id,new Date(Date.now()+30*86400000).toISOString(),order.id);
  await customer.send('/start family_menu');
  assert.ok(buttons(customer.last()).find(b=>b.web_app&&b.text==='Открыть моё меню'));
  await customer.tap(callback(customer.last(),'Нужна помощь'));
  await customer.tap(callback(customer.last(),'Не открывается меню'));
  assert.doesNotMatch(customer.last().text,/Завтрак —/);
  const week=callback(customer.last(),'Получить неделю в чате');
  assert.equal(week,'support:week');
  await other.tap(week);
  assert.match(other.last().text,/нет действующего/);
  const before=requests.length;
  for(const chat of [{...customer.chat,type:'group'},other.chat])
    await handleChatUpdate({callback_query:{from:customer.from,id:'foreign',data:week,message:{chat}}});
  assert.equal(requests.length,before);
  await customer.tap(week);
  const text=customer.last().text;
  assert.equal((text.match(/Завтрак — /g)||[]).length,7);
  assert.equal((text.match(/Обед — /g)||[]).length,7);
  assert.ok(text.includes(FamilyMenuData.dishes[0][0]));
  assert.doesNotMatch(text,/Ужин — /);
  db.prepare('UPDATE family_web_orders SET expires_at=? WHERE id=?').run(new Date(Date.now()-1000).toISOString(),order.id);
  await customer.tap(week);
  assert.match(customer.last().text,/нет действующего/);
  await customer.send('/start fm_bad');
  assert.ok(callback(customer.last(),'Нужна помощь'));
  assert.match(customer.last().text,mail);
});

test('a failed write gives a retry and email without a false receipt',async()=>{
  const customer=buyer(41710005);
  db.exec("CREATE TRIGGER support_write_failure BEFORE INSERT ON support_cases BEGIN SELECT RAISE(ABORT,'offline'); END");
  try{
    await customer.tap('support:paid_no_access');
    assert.match(customer.last().text,/Не удалось сохранить/);
    assert.doesNotMatch(customer.last().text,/Обращение №/);
    assert.match(customer.last().text,mail);
  }finally{db.exec('DROP TRIGGER support_write_failure');}
  await customer.tap(callback(customer.last(),'Повторить'));
  assert.match(customer.last().text,/Обращение №/);
});

test('the fallback follows the paid week, saved edits and private calendar without reading notes or foreign recipes',()=>{
  const {user}=buyer(41710006),other=buyer(41710007);
  const now=Date.parse('2026-12-21T09:00:00.000Z'),monday=Date.UTC(2026,11,21);
  const payload=orderInput().payload;
  payload.bundle={weeks:Array.from({length:4},(_,i)=>({plan:Array.from({length:7},()=>[i,1,2])}))};
  const access={id:randomUUID(),payload,expiresAt:new Date(now+23*86400000).toISOString()};
  assert.ok(renderSupportWeek(user.id,access,now).includes('Завтрак — '+FamilyMenuData.dishes[1][0]));
  const recipe=randomUUID(),foreign=randomUUID();
  for(const [id,owner,title] of [[recipe,user.id,'Мой завтрак'],[foreign,other.user.id,'Другая семья']])
    db.prepare("INSERT INTO recipes(id,user_id,status,title,created_at,updated_at) VALUES(?,?,'ready',?,?,?)")
      .run(id,owner,title,new Date(now).toISOString(),new Date(now).toISOString());
  const edit={state:{...payload.state,picks:{'0-0':recipe,'0-1':''}}};
  db.prepare('INSERT INTO menu_week_edits VALUES(?,?,?,?,?,?)')
    .run(user.id,access.id,monday,1,JSON.stringify(edit),new Date(now).toISOString());
  const manual={plan:[{date:'2026-12-22',meal:'breakfast',kind:'note',note:'Не для чата'},
    {date:'2026-12-22',meal:'dinner',kind:'recipe',recipeId:recipe}]};
  db.prepare('INSERT INTO recipe_workspaces VALUES(?,?,?,?)')
    .run(user.id,1,JSON.stringify(manual),new Date(now).toISOString());
  const week=renderSupportWeek(user.id,access,now);
  const extended={...access,paidAt:new Date(now-7*86400000).toISOString(),
    expiresAt:new Date(Date.parse(access.expiresAt)+7*86400000).toISOString()};
  assert.equal(renderSupportWeek(user.id,extended,now),week,'seven additional days keep the original week and saved edits');
  assert.equal(renderSupportWeek(user.id,extended,now+25*86400000).split('\n')[0],
    renderSupportWeek(user.id,access,now+21*86400000).split('\n')[0],'extension keeps the final paid slot');
  assert.match(week,/Завтрак — Мой завтрак/);
  assert.match(week,/Ужин — Мой завтрак/);
  assert.equal((week.match(/Обед —/g)||[]).length,6);
  assert.doesNotMatch(week,/Другая семья|Не для чата/);
  edit.state.picks['0-0']=foreign;
  db.prepare('UPDATE menu_week_edits SET data_json=? WHERE user_id=?').run(JSON.stringify(edit),user.id);
  assert.throws(()=>renderSupportWeek(user.id,access,now),/Missing meal/);
});

test('order support validates the browser key on reads and writes and never issues a new purchase link',async()=>{
  const orderData=orderInput(), order=createFamilyCheckout(orderData);
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const url='http://127.0.0.1:'+server.address().port+'/api/family-menu/support';
    const send=(extra={},host=origin)=>fetch(url,{method:'POST',headers:{origin:host,'content-type':'application/json'},
      body:JSON.stringify({id:order.id,checkoutKey:orderData.checkoutKey,requestKey:randomUUID(),action:'open',...extra})});
    assert.deepEqual(await (await send()).json(),{support:null});
    const request={requestKey:randomUUID(),action:'submit',category:'paid_no_access'};
    assert.equal((await send(request,'https://foreign.invalid')).status,403);
    assert.equal((await send({...request,checkoutKey:'0'.repeat(64)})).status,404);
    assert.equal((await send({...request,orderRef:randomUUID()})).status,400);
    const r=await send(request);
    assert.equal(r.status,200);
    const {support}=await r.json();
    assert.deepEqual(Object.keys(support).sort(),['number','status']);
    assert.equal(support.status,'open');
    assert.match(support.number,/^[A-F0-9]{10}$/);
    assert.equal(look('6971956699').text.includes('Telegram ID'),false);
    assert.deepEqual(await (await send(request)).json(),{support});
    assert.deepEqual(await (await send({action:'status'})).json(),{support});
    assert.equal((await send({action:'status',checkoutKey:'0'.repeat(64)})).status,404);
    assert.deepEqual(await (await send({action:'submit',category:'other',message:'Не пришло подтверждение'})).json(),{support});
    assert.equal(db.prepare("SELECT COUNT(*) n FROM support_cases WHERE platform='site'").get().n,1);
    const row=db.prepare('SELECT * FROM family_web_orders WHERE id=?').get(order.id);
    assert.equal(row.claim_hash,null);
    assert.equal(row.paid_at,null);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
