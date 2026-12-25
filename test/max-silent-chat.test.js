import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {serviceIssues} from '../src/service-watch.js';
import {routeTargets} from '../scripts/operator-route-monitor.mjs';

// Exercise the real HTTP entry and the actual consumer independently. No user
// sessions, no polling, no external messages, no production credentials.
test('MAX accepts a help button while its consumer is stopped. Alert, then recover exactly once',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'recipe-local-chat-'));
  Object.assign(process.env,{BOT_PLATFORM:'max',DATABASE_PATH:join(dir,'fixture.sqlite'),
    MAX_WEBHOOK_SECRET:'q'.repeat(40),MAX_BOT_TOKEN:'test-only',MAX_BOT_USERNAME:'id500912857935_bot',
    TELEGRAM_POLLING:'false',BILLING_REQUIRED:'false',APP_URL:'https://max.dishfinder.ru',
    MAX_API_ORIGIN:'https://platform-api2.max.ru',LEGACY_RECIPE_FLOWS_ENABLED:'false'});
  const request=globalThis.fetch;
  const sent=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const target=new URL(url);
    assert.equal(target.origin,'https://platform-api2.max.ru');
    if(target.pathname==='/answers')return Response.json({success:true});
    assert.equal(target.pathname,'/messages');
    assert.equal(target.searchParams.get('user_id'),'612345');
    sent.push(JSON.parse(options.body));
    return Response.json({message:{recipient:{chat_id:73245,chat_type:'dialog'},body:{mid:'fake-'+sent.length}}});
  });
  const {db,resolvePrivateTelegramUser,allowUser}=await import('../src/db.js');
  const {createServer}=await import('../src/server.js');
  const {handleChatUpdate}=await import('../src/telegram.js');
  const {supportTick,supportSummary}=await import('../src/support-desk.js');
  const {maxStore}=await import('../src/max-store.js');
  const {startMaxWorker}=await import('../src/max-events.js');
  const server=createServer();
  let worker;
  t.after(async()=>{
    await worker?.stop();
    await new Promise(resolve=>server.close(resolve));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  allowUser(resolvePrivateTelegramUser({id:'max:612345',first_name:'Тест'}).id);
  maxStore.rememberMessage('welcome',612345,73245);
  const event={update_type:'message_callback',message:{sender:{is_bot:true,user_id:873},
    recipient:{chat_type:'dialog',chat_id:73245},body:{mid:'welcome'}},
    callback:{callback_id:randomUUID(),payload:'support:open',user:{user_id:612345,first_name:'Тест'}}};
  const tap=()=>request(base+'/api/max/webhook',{method:'POST',
    headers:{'content-type':'application/json','x-max-bot-api-secret':process.env.MAX_WEBHOOK_SECRET},body:JSON.stringify(event)});
  assert.equal((await tap()).status,200);
  assert.equal((await tap()).status,200);
  const ready=await (await request(base+'/readyz')).json();
  assert.equal(ready.ok,true);
  assert.equal(sent.length,0);
  assert.equal(db.prepare("SELECT count(*) n FROM max_inbox WHERE status='pending'").get().n,1);
  // Advance only the observation clock, keeping all other checks fresh.
  const now=Date.now()+6*60_000, lastSuccessAt=new Date(now).toISOString();
  supportTick(db,{ready:true,now});
  const healthy={enabled:true,routeReady:true,stale:false,unavailable:false,lastSuccessAt,
    undelivered:0,unassigned:0,overdueDrafts:0,followUp:0,uncertain:0,stalledUpdates:0};
  const issues=()=>serviceIssues({ready,telegram:healthy,max:supportSummary(db,now),
    orders:{...healthy,due:0,urgent:0,open:0},routes:{checkedAt:lastSuccessAt,
      targets:Object.fromEntries(routeTargets().map(t=>[t.stateKey||t.target,{routes:{'full-page':{lastCheckedAt:now}}}]))}},now);
  const stalled=issues();
  worker=startMaxWorker(handleChatUpdate,{botId:873});
  await worker.wake();
  assert.equal(sent.length,1);
  assert.match(sent[0].text,/Что случилось/);
  assert.deepEqual(issues(),[]);
  assert.deepEqual(stalled,['MAX — есть необработанные сообщения или нажатия старше 5 минут']);
});
