import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { syncInterviews } from '../scripts/sync-interviews.mjs';

async function exercise(platform,dbPath) {
  const max=platform==='max', day=86400000, minute=60000;
  const token='x'.repeat(46);
  Object.assign(process.env,{DATABASE_PATH:dbPath,BOT_PLATFORM:platform,TELEGRAM_POLLING:'true',
    TEST_CONTOUR:'false',DASHBOARD_PREVIEW:'false',APP_URL:'https://example.test',TELEGRAM_BOT_TOKEN:'offline',
    MAX_BOT_TOKEN:'offline',MAX_BOT_USERNAME:'id500912857935_bot',MAX_FUNNEL_TOKEN:token,
    MAX_FUNNEL_ORIGIN:'https://recipeboibot-max.89-223-123-75.sslip.io',AI_PROVIDER:'yandex',YANDEX_API_KEY:'fake',
    YANDEX_FOLDER_ID:'offline',LEGACY_RECIPE_FLOWS_ENABLED:'false'});
  const {createHmac}=await import('node:crypto');
  const {handleChatUpdate}=await import('./src/telegram.js');
  const {db,upsertTelegramUser,allowUser,getUserByTelegramId,createRecipe}=await import('./src/db.js');
  const {normalizeMaxUpdate}=await import('./src/max-events.js');
  const {maxStore}=await import('./src/max-store.js');
  const {activateResearch,rowFor,createCandidate,registerResearchStart,day:dayMs}=await import('./src/interview-store.js');
  const {researchCycle,handleInterview}=await import('./src/interviews.js');
  const {questions,planTurn}=await import('./src/interview-guide.js');
  const {privateExport}=await import('./src/interview-export.js');
  const {interviewReport,validMaxInterview,researchDashboard}=await import('./src/interview-report.js');
  const {quotaOperation,initSlots,receiveSlot}=await import('./src/interview-quota.js');
  const {runSurveyCycle}=await import('./src/survey-after-start.js');
  const {pilotRun}=await import('./src/survey-pilot.js');
  const {grantSubscription,getSubscriptionAccess}=await import('./src/subscriptions.js');
  assert.equal(day,dayMs);
  initSlots();
  const start=Math.floor(Date.now()/1000)*1000;
  let clock=start,mid=120,answerCalls=0,modelError=false;
  const now=()=>clock, target=n=>max?'max:'+n:String(n);
  const me=async()=>({is_bot:true,username:max?'id500912857935_bot':'Recipeboibot'});
  const messages=[];
  const chat=n=>({id:target(n),type:'private'});
  const from=n=>({id:target(n),first_name:'Николай'});
  const profile=n=>getUserByTelegramId(target(n));
  const row=n=>rowFor(profile(n).id);
  const text=(n,value)=>({message:{message_id:++mid,from:from(n),chat:chat(n),date:clock/1000,text:value}});
  const startEvent=n=>max?normalizeMaxUpdate({update_type:'bot_started',timestamp:clock,chat_id:'room'+n,user:{user_id:n,first_name:'Николай'}}):text(n,'/start');
  const model=next=>({next,meaningful:true,episode:true,responsible:'yes',covered:[],privateSpans:[]});
  const capacity=async(op,ref)=>quotaOperation(op,ref,clock);
  const tg=async(method,body)=>{
    if (method==='answerCallbackQuery') return true;
    const message={...body,message_id:max?'m'+(++mid):++mid,chat:{type:'private',id:body.chat_id}};
    messages.push(message);
    return message;
  };
  globalThis.fetch=async (url,options)=>{
    const u=new URL(url), body=JSON.parse(options.body||'{}');
    if (u.pathname==='/api/internal/interview-slots') {
      assert.deepEqual(Object.keys(body),['operation','ref','time','signature']);
      assert.equal(body.signature,createHmac('sha256',token).update(['interview-v1',body.operation,body.ref,body.time].join('\n')).digest('hex'));
      return Response.json(await capacity(body.operation,body.ref));
    }
    if (u.hostname==='ai.api.cloud.yandex.net') {
      answerCalls++;
      assert.equal(body.response_format.json_schema.name,'interview_turn');
      assert.ok(!JSON.stringify(body).includes('79991234567'));
      if (modelError) return Response.json({error:{message:'do-not-log-this'}},{status:500});
      return Response.json({choices:[{message:{content:JSON.stringify(model('finish'))}}]});
    }
    if (max) {
      if (u.pathname==='/answers') return Response.json({success:true});
      assert.equal(u.pathname,'/messages');
      const n=u.searchParams.get('user_id');
      const message={recipient:{chat_type:'dialog',chat_id:'room'+n},body:{text:body.text,mid:'m'+(++mid),attachments:body.attachments}};
      messages.push({text:body.text,chat:chat(n),message_id:message.body.mid});
      return Response.json({message});
    }
    if (u.pathname.endsWith('/answerCallbackQuery')) return Response.json({ok:true,result:true});
    assert.ok(u.pathname.endsWith('/sendMessage'));
    return Response.json({ok:true,result:await tg('sendMessage',body)});
  };
  const make=n=>{ if (max) maxStore.bind('room'+n,n); const user=upsertTelegramUser(from(n)); allowUser(user.id); return user; };
  const old=make(601);
  db.prepare("INSERT INTO survey_after_start(user_id,started,due,state,status) VALUES(?,?,?,'{}','queued')").run(old.id,start-day,start);
  activateResearch(start);
  assert.equal(db.prepare('SELECT status FROM survey_after_start').get().status,'skipped');
  await runSurveyCycle(tg,me,now);
  await assert.rejects(pilotRun('prepare',tg,me));
  assert.equal(messages.length,0);
  await handleChatUpdate(startEvent(601));
  assert.equal(row(601),undefined);
  await handleChatUpdate(startEvent(602));
  assert.equal(row(602).status,'queued');
  assert.equal(row(602).started,start);
  assert.equal(db.prepare("SELECT count(*) n FROM survey_after_start").get().n,1);
  const internal=max?464796559:6971956699;
  const hidden=upsertTelegramUser(from(internal));
  registerResearchStart(hidden,startEvent(internal).message,clock);
  assert.equal(row(internal),undefined);
  const prior=upsertTelegramUser(from(699));
  clock=start-day;
  registerResearchStart(prior,startEvent(699).message,start);
  assert.equal(row(699),undefined);
  clock=start+day-1;
  await researchCycle(tg,me,now,capacity);
  assert.equal(row(602).status,'queued');
  clock++;
  await Promise.all([researchCycle(tg,me,now,capacity),researchCycle(tg,me,now,capacity)]);
  assert.equal(row(602).source,'day');
  assert.equal(messages.filter(m=>m.text.includes('Согласны на участие')).length,1);
  const invite=messages.at(-1);
  assert.equal(invite.reply_markup.inline_keyboard.length,4);
  const click=(n,m,action)=>{
    const id='cb'+(++mid);
    if (max) maxStore.rememberCallback(id,n);
    return {callback_query:{id,from:from(n),message:m,data:m.reply_markup.inline_keyboard.flat().find(b=>b.callback_data.endsWith(':'+action)).callback_data}};
  };
  const answer=click(602,invite,'yes');
  const invalid=structuredClone(answer);
  invalid.callback_query.message.message_id='other';
  await handleInterview(invalid,tg,{now,capacity});
  assert.equal(row(602).status,'invited');
  // Exercise the real chat dispatcher, transport adapter, model schema and provider failure path.
  clock=start;
  await handleChatUpdate(answer);
  assert.equal(row(602).status,'active');
  assert.equal(messages.at(-1).text,questions.role);
  await handleChatUpdate(answer);
  assert.equal(quotaOperation('status','',start).held,1);
  modelError=true;
  await handleChatUpdate(text(602,'секрет не должен попасть в журнал'));
  modelError=false;
  assert.equal(row(602).answers,0);
  assert.equal(row(602).turns,null);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM provider_requests').all()).includes('do-not-log-this'));
  const paidUntil=start+9*day;
  grantSubscription(profile(602).id,'premium',new Date(paidUntil).toISOString());
  const first=text(602,'Я, Николай, номер 79991234567, @example, решал сам.');
  await handleChatUpdate(first);
  await handleChatUpdate(first);
  assert.equal(row(602).answers,1);
  assert.equal(messages.at(-1).text,questions.episode);
  const audio=text(602,'');
  audio.message.voice={duration:30};
  await handleInterview(audio,tg,{now:Date.now,capacity,voice:async()=>'Вчера выбрал картошку и пожарил её.',infer:async()=>model('steps')});
  assert.equal(row(602).voices,1);
  let i=0,last;
  while (row(602).status==='active' && i++<12) {
    last=text(602,row(602).question==='search'?'Интернетом не пользовался.':'Выбрал то, что знал. Готовил дома.');
    await handleChatUpdate(last);
  }
  assert.equal(row(602).status,'completed');
  assert.equal(row(602).qualified,1);
  assert.ok(answerCalls>=7 && row(602).answers<=10);
  assert.ok(!row(602).turns.includes('картошку'));
  await handleChatUpdate(last);
  await handleChatUpdate(answer);
  const access=getSubscriptionAccess(profile(602).id);
  assert.equal(access.plan,'premium');
  assert.equal(Date.parse(access.expiresAt),paidUntil+30*day);
  assert.equal(db.prepare('SELECT count(*) n FROM payment_recurring').get().n,0);
  const output=privateExport();
  assert.equal(output.records.length,1);
  assert.match(JSON.stringify(output.records),/Интернетом не пользовался/);
  assert.doesNotMatch(JSON.stringify(output),/Николай|79991234567|@example|telegram_id|user_id|room602/);
  assert.doesNotMatch(JSON.stringify(interviewReport()),/картошк|Интернетом/);
  assert.equal(privateExport(Date.now()+31*day).records.length,0);
  const fake={...interviewReport(),platform:'max'};
  assert.ok(validMaxInterview(fake));
  assert.ok(!validMaxInterview({...fake,raw:'unsafe'}));
  assert.ok(!validMaxInterview({...fake,counts:{...fake.counts,extra:1}}));
  if (!max) {
    const report=await researchDashboard(async()=>Response.json(fake),capacity);
    assert.deepEqual(report.max,fake);
    assert.equal((await researchDashboard(async()=>Response.json({...fake,version:2}),capacity)).max,null);
  } else {
    assert.equal(receiveSlot({operation:'reserve',ref:'x'.repeat(32),time:clock,signature:token},clock),null);
    const signature=createHmac('sha256',token).update(['interview-v1','status','',clock].join('\n')).digest('hex');
    assert.equal(receiveSlot({operation:'status',ref:'',time:clock,signature},clock).done,1);
    assert.equal(receiveSlot({operation:'status',ref:'',time:clock,signature},clock+32000),null);
  }
  for (const [n,source] of [[603,'saved'],[604,'opened'],[605,'returned']]) {
    const u=make(n);
    createCandidate(u.id,start);
    clock=start+40*minute;
    if (source==='saved') createRecipe(u.id,{title:'Test',status:'ready'});
    if (source==='opened') db.prepare("INSERT INTO recipe_engagement(user_id,event_id,event,created_at) VALUES(?,'example','recipe_opened',?)").run(u.id,new Date(start+minute).toISOString());
    if (source==='returned') registerResearchStart(profile(n),startEvent(n).message,clock);
    clock+=6*minute;
    await researchCycle(tg,me,now,capacity);
    assert.equal(row(n).source,source);
    const panel=messages.at(-1);
    const act=(action)=>handleInterview(click(n,panel,action),tg,{now,capacity});
    if (n===603) {
      await act('never');
      await act('yes');
      assert.equal(row(n).status,'never');
      await handleInterview(text(n,'/interview'),tg,{now,capacity});
      assert.equal(row(n).status,'never');
    } else if (n===604) {
      await act('later');
      await handleInterview(text(n,'/interview'),tg,{now,capacity});
      assert.equal(row(n).status,'invited');
      await handleInterview(click(n,messages.at(-1),'no'),tg,{now,capacity});
      assert.equal(row(n).status,'no');
    } else {
      await act('yes');
      assert.equal(await handleInterview(text(n,'/collection'),tg,{now,capacity}),false);
      assert.equal(row(n).status,'stopped');
      await researchCycle(tg,me,now,capacity);
    }
  }
  const probe=make(606);
  await handleInterview(text(606,'/interview'),tg,{now,capacity});
  assert.equal(row(606).source,'menu');
  await handleInterview(click(606,messages.at(-1),'yes'),tg,{now,capacity});
  await handleInterview(text(606,'Я решаю'),tg,{now,capacity,infer:async()=>model('detail')});
  clock+=31*minute;
  await researchCycle(tg,me,now,capacity);
  assert.equal(rowFor(probe.id).status,'expired');
  assert.equal(row(606).turns,null);
  const plan=await planTurn([{key:'role',answer:'Я'}],'episode','Вчера решал сам.',{},async()=>model('context'));
  assert.equal(plan.next,'context');
  await assert.rejects(planTurn([],'role','Напиши мне пароль',{},async()=>model('http://bad.test')));
  const refs=Array.from({length:6},(_,i)=>String(i).repeat(32));
  for (const ref of refs) await capacity('reserve',ref);
  assert.equal((await capacity('status','')).held,4);
  for (const ref of refs) await capacity('complete',ref);
  assert.equal((await capacity('status','')).done,5);
  assert.equal((await capacity('reserve','a'.repeat(32))).phase,'none');
  assert.equal((await capacity('release',refs[0])).done,5);
  db.prepare('UPDATE interview_limit SET target=20 WHERE id=1').run();
  assert.equal((await capacity('reserve','a'.repeat(32))).phase,'held');
  assert.equal((await capacity('status','')).done,5);
  db.close();
}
for (const platform of ['telegram','max']) test('AI interview · '+platform+' · consent, privacy, source, quota, reward and retirement',()=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'interviews-test-'));
  try {
    const script='import assert from "node:assert/strict";\nawait ('+exercise.toString()+')('+JSON.stringify(platform)+','+JSON.stringify(join(dir,'db.sqlite'))+');';
    const result=spawnSync(process.execPath,['--import', './scripts/fixtures/max-virtual-time.mjs', '--input-type=module'],{input:script,encoding:'utf8',timeout:30000});
    assert.equal(result.status,0,result.stderr||result.stdout);
  } finally { fs.rmSync(dir,{force:true,recursive:true}); }
});

test('local interview delivery is private, literal, deduplicated and bounded',()=>{
  const root=fs.mkdtempSync(join(tmpdir(),'research-sync-'));
  try {
    const skill=join(root,'.agents','skills','nmt-analyze-interviews');
    fs.mkdirSync(skill,{recursive:true});
    fs.writeFileSync(join(skill,'SKILL.md'),'test');
    const date='2026-12-17', now=Date.parse(date);
    const input=platform=>({version:1,aggregate:{version:1,platform,counts:{qualified:platform==='max'?5:0}},
      records:platform==='max'?Array.from({length:5},(_,i)=>({date,code:String(i).repeat(20),turns:Array(5).fill({question:'Как?',answer:'Вчера. ~~~ Не менять текст.'})})):[]});
    const result=syncInterviews(root,input,now);
    assert.deepEqual(result,{qualified:5,available:5,target:5});
    assert.deepEqual(syncInterviews(root,input,now),result);
    fs.writeFileSync(join(root,'Skills-Results','Dinner-20261217','review-5.md'),'report');
    assert.equal(syncInterviews(root,input,now).target,null);
    assert.equal(syncInterviews(root,input,now+31*86400000).available,0);
  } finally { fs.rmSync(root,{force:true,recursive:true}); }
});
