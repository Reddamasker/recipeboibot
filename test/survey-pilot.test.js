import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function exercise(platform, dbPath) {
  const max = platform === 'max';
  Object.assign(process.env,{ DATABASE_PATH:dbPath, TEST_CONTOUR:'false', BOT_PLATFORM:platform, TELEGRAM_POLLING:'false',
    TELEGRAM_BOT_TOKEN:'offline', MAX_BOT_TOKEN:'offline', MAX_BOT_USERNAME:'id500912857935_bot', APP_URL:'https://example.test' });
  const { db, upsertTelegramUser, allowUser, createRecipe } = await import('./src/db.js');
  // Start with a completed first-wave invitation in the deployed December 11 schema.
  const legacy = upsertTelegramUser({ id:max ? 'max:33300' : '33300' });
  db.exec(`CREATE TABLE survey_pilot_batch(id INTEGER PRIMARY KEY CHECK(id=1),platform TEXT NOT NULL,prepared INTEGER NOT NULL);
    CREATE TABLE survey_pilot(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      cohort TEXT NOT NULL,state TEXT NOT NULL,status TEXT NOT NULL,attempted INTEGER,sent INTEGER,
      failures INTEGER NOT NULL DEFAULT 0,rejected INTEGER NOT NULL DEFAULT 0)`);
  db.prepare('INSERT INTO survey_pilot_batch VALUES(1,?,?)').run(platform,1);
  const legacyState = JSON.stringify({ step:'declined', declined:3, mid:32, nonce:'old' });
  db.prepare("INSERT INTO survey_pilot(user_id,cohort,state,status,attempted,sent) VALUES(?,'saved',?,'sent',1,2)")
    .run(legacy.id,legacyState);
  const { handleChatUpdate } = await import('./src/telegram.js');
  const { surveyPanel } = await import('./src/survey-flow.js');
  const { pilotRun, pilotStatus, handlePilot } = await import('./src/survey-pilot.js');
  const { pilotReport, validMaxPilot } = await import('./src/survey-report.js');
  const { grantSubscription, getSubscriptionAccess } = await import('./src/subscriptions.js');
  const { createMaxClient } = await import('./src/max-client.js');
  const { maxStore } = await import('./src/max-store.js');
  const { normalizeMaxUpdate } = await import('./src/max-events.js');
  const { config } = await import('./src/config.js');
  const count = max ? 13 : 2, empty = max ? 9 : 1, day = 86400000, at = Date.now();
  const iso = n => new Date(at+n*day).toISOString();
  const me = async () => ({is_bot:true, username:max?'id500912857935_bot':'Recipeboibot'});
  const ids = [], targets = [];
  function add(i,days=-2,home=false) {
    const target = max?'max:'+i:String(i);
    const {id} = upsertTelegramUser({ id:target });
    allowUser(id);
    if (max) maxStore.bind('chat'+i,i);
    db.prepare('INSERT INTO product_events(id,subject,user_id,event,step,detail_json,created_at) VALUES(?,?,?,?,?,?,?)')
      .run('e'+i,'subject',id,home?'step_submit':'screen_view',home?'home':'collection','{}',iso(days));
    return id;
  }
  for (let i=0;i<count;i++) {
    ids.push(add(8000+i));
    targets.push((max?'max:':'')+(8000+i));
    if (i>=empty) {
      createRecipe(ids[i],{title:'Test',status:'ready'});
      db.prepare('UPDATE recipes SET created_at=? WHERE user_id=?').run(iso(-30),ids[i]);
    }
  }
  add(3001,-0.5); add(3002,-16); add(3003,-2,true); add(max?464796559:6971956699);
  const opted = add(3004);
  db.prepare("INSERT INTO trial_reminder_members(user_id,created_at,trial_started_at,next_due_at,stop_reason) VALUES(?,?,?,?,'opt_out')")
    .run(opted,iso(-4),iso(-4),iso(-2));
  if (max) db.prepare("DELETE FROM max_chat_bindings WHERE user_id='3003'").run();
  const panels = new Map(), sent = [];
  let mid = 1, fail = false, callback = 1;
  const url = 'https://example.test/app?view=collection';
  const client = createMaxClient(config,{sleep:async()=>{},fetchImpl:async (url,options)=>{
    const body = JSON.parse(options.body);
    if (url.pathname==='/answers' || options.method==='PUT') return Response.json({success:true});
    const user = url.searchParams.get('user_id');
    return Response.json({message:{ recipient:{chat_type:'dialog',chat_id:'chat'+user},body:{text:body.text,mid:'m'+(++mid)} }});
  }});
  async function tg(method,body) {
    if (method==='answerCallbackQuery') return max ? client.chatCall(method,body) : true;
    if (fail && method==='editMessageText') { fail=false; throw Error('unreachable'); }
    const target = body.chat_id;
    assert.ok(targets.includes(target));
    const reply = max ? await client.chatCall(method,body)
      : { chat:{id:Number(target),type:'private'},message_id:body.message_id??++mid };
    if (body.reply_markup?.inline_keyboard) {
      if (method==='sendMessage') sent.push(target);
      panels.set(target,{ ...body,chat:{id:target,type:'private'},message_id:body.message_id||reply.message_id });
    }
    return reply;
  }
  const run = (phase,send=tg) => pilotRun(phase,send,me,()=>at);
  assert.equal(pilotReport().saved.declined,1);
  assert.equal(db.prepare('SELECT state FROM survey_pilot WHERE user_id=? AND wave=1').get(legacy.id).state,legacyState);
  db.prepare('DELETE FROM users WHERE id=?').run(legacy.id);
  db.prepare('DELETE FROM survey_pilot_batch WHERE id=1').run();
  assert.equal(pilotReport(),null);
  await assert.rejects(pilotRun('prepare',tg,async()=>({is_bot:true,username:'wrong'})));
  await assert.rejects(run('send'));
  await run('prepare');
  assert.equal(sent.length,0);
  assert.equal(pilotStatus().reduce((n,r)=>n+r.n,0),count);
  await Promise.all([run('send'),run('send')]);
  await run('prepare'); await run('send');
  assert.deepEqual([...sent].sort(),[...targets].sort());
  assert.equal(pilotReport().empty.sent,empty);
  let who=0;
  const read = () => panels.get(targets[who]);
  const state = () => JSON.parse(db.prepare('SELECT state FROM survey_pilot WHERE user_id=?').get(ids[who]).state);
  const input = text => ({message:{chat:read().chat,from:{id:targets[who]},text}});
  function click(action) {
    const m=read(), data=m.reply_markup.inline_keyboard.flat().find(b=>b.callback_data?.endsWith(':'+action))?.callback_data;
    assert.ok(data && Buffer.byteLength(data)<=64,action+' '+state().step);
    if (!max) return {callback_query:{id:'cb',from:{id:targets[who]},message:m,data}};
    return normalizeMaxUpdate({update_type:'message_callback',callback:{callback_id:'c'+callback++,payload:data,user:{user_id:8000+who}},
      message:{sender:{is_bot:true},recipient:{chat_id:'chat'+(8000+who),chat_type:'dialog'},body:{mid:m.message_id,text:m.text}}});
  }
  const choose = async (...actions) => {for (const a of actions) assert.equal(await handlePilot(click(a),tg,url,at),true);};
  assert.match(read().text,/Хочешь поучаствовать/);
  const old = click('yes');
  assert.equal(await handlePilot(input('recipe'),tg,url,at),false);
  assert.equal(await handlePilot({callback_query:{...old.callback_query,from:{id:targets[1]}}},tg,url,at),false);
  await choose('yes','save','paper','back','screenshot','ok','write');
  assert.equal(await handlePilot({...input('recipe'),message:{...input('recipe').message,forward_origin:{}}},tg,url,at),false);
  await choose('write');
  const privateText='Текст только для команды';
  await handlePilot(input(privateText),tg,url,at);
  assert.equal(pilotReport().empty.comments,0);
  await choose('problem');
  assert.equal(pilotReport().empty.comments,1);
  assert.doesNotMatch(JSON.stringify(pilotReport()),/Текст только|user_id|telegram_id|nonce/);
  assert.doesNotMatch(read().text,/тест|Тест/);
  grantSubscription(ids[who],'premium',iso(10),new Date(at));
  const activation=click('activate');
  fail=true;
  await handlePilot(activation,tg,url,at);
  const access=getSubscriptionAccess(ids[who],new Date(at));
  assert.equal(access.plan,'premium');
  assert.ok(Date.parse(access.expiresAt)>=at+38*day);
  await handlePilot(activation,tg,url,at);
  await handlePilot(activation,tg,url,at);
  assert.equal(getSubscriptionAccess(ids[who],new Date(at)).expiresAt,access.expiresAt);
  assert.equal(pilotReport().empty.activated,1);
  assert.equal(pilotReport().empty.failures,1);
  assert.equal(pilotReport().empty.rejected,1);
  assert.match(read().text,/Подарок активирован!/);
  assert.equal(pilotReport(at+day-1).empty.observed24h,0);
  assert.equal(pilotReport(at+day).empty.observed24h,empty);
  who=empty;
  await choose('yes','find','ok','skip','activate');
  assert.equal(getSubscriptionAccess(ids[who],new Date(at)).expiresAt,iso(7));
  assert.equal(pilotReport().saved.activated,1);
  if (max) {
    who=1;
    await choose('no');
    assert.equal(state().step,'declined');
    assert.equal(read().reply_markup.inline_keyboard.length,0);
    who=2;
    await choose('yes','other','error','skip');
    await handlePilot(click('activate'),tg,url,at+14*day);
    assert.equal(state().step,'expired');
    assert.equal(getSubscriptionAccess(ids[who],new Date(at)).active,false);
    assert.ok(validMaxPilot(pilotReport()));
    const dirty=pilotReport(); dirty.saved.text=privateText;
    assert.equal(validMaxPilot(dirty),false);
  } else {
    const fake={step:'consent',nonce:'f'.repeat(18)};
    globalThis.fetch=async()=>Response.json({ok:true,result:true});
    await handleChatUpdate({callback_query:{...old.callback_query,data:surveyPanel(fake).reply_markup.inline_keyboard[0][0].callback_data}});
    assert.equal(pilotReport().empty.rejected,2);
  }
  db.prepare('DELETE FROM users WHERE id=?').run(ids[0]);
  assert.equal(db.prepare('SELECT count(*) n FROM survey_pilot_notes').get().n,0);
  const n=sent.length;
  await run('prepare'); await run('send');
  assert.equal(sent.length,n);
  const original = JSON.stringify(pilotReport(at));
  const runSecond = (phase,transport=tg) => pilotRun(phase,transport,me,()=>at,2);
  await assert.rejects(runSecond('prepare'),/Insufficient/);
  assert.equal(pilotReport(at,2),null);
  for (let i=0;i<count;i++) {
    const external = 8000+count+i;
    const id = add(external);
    ids.push(id);
    targets.push((max ? 'max:' : '')+external);
    if (max && i>=8) {
      createRecipe(id,{title:'Saved',status:'ready'});
      db.prepare('UPDATE recipes SET created_at=? WHERE user_id=?').run(iso(-30),id);
    }
  }
  await runSecond('prepare');
  await runSecond('prepare');
  assert.equal(sent.length,n);
  const failedTarget = targets.at(-1);
  const transport = (method,body) => {
    assert.ok(targets.slice(count).includes(body.chat_id));
    if (body.chat_id === failedTarget) throw Object.assign(Error('forbidden'),{status:403});
    return tg(method,body);
  };
  await Promise.all([runSecond('send',transport),runSecond('send',transport)]);
  await runSecond('send',transport);
  assert.deepEqual(sent.slice(n).sort(),targets.slice(count,-1).sort());
  assert.equal(db.prepare('SELECT delivery_code FROM survey_pilot WHERE user_id=?').get(ids.at(-1)).delivery_code,403);
  who=count;
  assert.match(read().text,/как минимум <b>7 дней полного доступа/);
  assert.equal(read().reply_markup.inline_keyboard.length,2);
  await choose('yes','explore','later','skip','activate');
  assert.equal(pilotReport(at,2).empty.activated,1);
  assert.equal(JSON.stringify(pilotReport(at)),original);
  assert.equal(getSubscriptionAccess(ids[who],new Date(at)).expiresAt,iso(7));
  if (max) {
    assert.equal(validMaxPilot(pilotReport(at,2),2),true);
    assert.equal(validMaxPilot(pilotReport(at,2)),false);
    assert.equal(validMaxPilot(pilotReport(at),2),false);
  }
  db.close();
}

for (const platform of ['telegram','max']) test('fixed survey pilot · '+platform,()=>{
  const dir=mkdtempSync(join(tmpdir(),'pilot-'+platform+'-'));
  try {
    const script='import assert from "node:assert/strict";\nawait ('+exercise.toString()+')('+JSON.stringify(platform)+','+JSON.stringify(join(dir,'db.sqlite'))+');';
    const result=spawnSync(process.execPath,['--input-type=module'],{input:script,encoding:'utf8',timeout:30000});
    assert.equal(result.status,0,result.stderr||result.stdout);
  } finally { rmSync(dir,{force:true,recursive:true}); }
});
