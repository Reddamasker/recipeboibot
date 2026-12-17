import { config } from './config.js';
import { db } from './db.js';
import { log } from './log.js';
import { deliveryId, verifySurveyBot } from './survey-delivery.js';
import { pilotCapacity } from './interview-quota.js';
import { introduction, questions, planTurn } from './interview-guide.js';
import { activateResearch, createCandidate, day, decryptTurns, eligible, endDraft, max, minute,
  recordTurn, rowFor, since, targetFormat } from './interview-store.js';

const button=(text,action,ref)=>[{text,callback_data:'iv1:'+ref+':'+action}];
const send=(tg,target,text,buttons=[])=>tg('sendMessage',{chat_id:target,text,
  ...(buttons.length?{reply_markup:{inline_keyboard:buttons}}:{})});
const postInvitation=(tg,target,row)=>send(tg,target,introduction,[
  button('Соглашаюсь участвовать','yes',row.ref),button('Не сейчас','later',row.ref),
  button('Нет, спасибо','no',row.ref),button('Больше не приглашать','never',row.ref)]);
const ask=(tg,target,row)=>send(tg,target,questions[row.question],
  [button('Завершить без подарка','stop',row.ref)]);
const unavailable='Сейчас набор закрыт. Спасибо за интерес!';
const finishText=row=>'Спасибо за участие! Добавили 30 дней полного доступа до '+
  new Date(row.expires).toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'})+'. Новых платежей не подключали.';
const fail=ref=>db.prepare('UPDATE dinner_interviews SET failures=failures+1 WHERE ref=?').run(ref);

async function sync(row,capacity) {
  if (!row?.sync) return;
  const result=await capacity(row.sync,row.ref);
  if (row.sync==='complete' && result.phase!=='done') throw Error('Interview slot unavailable');
  db.prepare('UPDATE dinner_interviews SET sync=NULL WHERE ref=? AND sync=?').run(row.ref,row.sync);
}

async function invite(row,source,tg,capacity,now,identify) {
  const snapshot=await capacity('status','');
  if (snapshot.held+snapshot.done>=snapshot.limit) return 'full';
  if (identify) await verifySurveyBot(identify);
  const target=eligible(row.user_id)?.telegram_id;
  if (!target || !targetFormat.test(target)) return 'excluded';
  const at=now();
  const claim=db.prepare("UPDATE dinner_interviews SET source=?,status='sending',attempted=?,retry=NULL WHERE ref=? AND status='queued'")
    .run(source,at,row.ref);
  if (!claim.changes) return 'busy';
  try {
    const mid=deliveryId(await postInvitation(tg,target,row),target);
    db.prepare("UPDATE dinner_interviews SET status='invited',sent=?,last_mid=? WHERE ref=? AND status='sending'")
      .run(now(),String(mid),row.ref);
    return 'sent';
  } catch(error) {
    const code=Number(error.telegramStatus || error.status);
    const retry=code===429 && row.failures<2 ? now()+Math.max(30,Number(error.retryAfter)||0)*1000 : null;
    db.prepare("UPDATE dinner_interviews SET status=?,retry=?,failures=failures+1 WHERE ref=? AND status='sending'")
      .run(retry?'queued':code>=400 && code<500?'failed':'unknown',retry,row.ref);
    return 'failed';
  }
}

function due(row,at) {
  const start=new Date(row.started).toISOString();
  const saved=db.prepare("SELECT min(created_at) at FROM recipes WHERE user_id=? AND status IN ('ready','archived') AND created_at>=?").get(row.user_id,start).at;
  const opened=db.prepare("SELECT min(created_at) at FROM recipe_engagement WHERE user_id=? AND event='recipe_opened' AND created_at>=?").get(row.user_id,start).at;
  const events=[['day',row.started+day],['saved',Date.parse(saved)+5*minute],
    ['opened',Date.parse(opened)+5*minute],['returned',row.returned?row.returned+5*minute:Infinity]];
  return events.filter(([,time])=>time<=at).sort((a,b)=>a[1]-b[1])[0]?.[0];
}

export async function researchCycle(tg,identify,now=Date.now,capacity=pilotCapacity) {
  if (!since() || config.testContour || config.dashboardPreview) return;
  const at=now();
  db.prepare("UPDATE dinner_interviews SET turns=NULL WHERE turns IS NOT NULL AND finished<=?").run(at-30*day);
  db.prepare("UPDATE dinner_interviews SET status='unknown' WHERE status='sending' AND attempted<?").run(at-2*minute);
  db.prepare("UPDATE dinner_interviews SET status='skipped' WHERE status='queued' AND started<?").run(at-2*day);
  db.prepare("UPDATE dinner_interviews SET status='expired' WHERE status='invited' AND sent<?").run(at-7*day);
  for (const row of db.prepare("SELECT ref FROM dinner_interviews WHERE (status='reserving' AND touched<?) OR (status='active' AND consent<=?)")
    .all(at-2*minute,at-30*minute)) endDraft(row,'expired',at);
  for (const row of db.prepare("SELECT ref,sync FROM dinner_interviews WHERE sync IS NOT NULL LIMIT 20").all())
    await sync(row,capacity).catch(()=>log('warn','interview_bridge_pending',{}));
  for (const row of db.prepare('SELECT * FROM interview_orphans LIMIT 20').all()) {
    try {
      await sync(row,capacity);
      db.prepare('DELETE FROM interview_orphans WHERE ref=?').run(row.ref);
    } catch { log('warn','interview_bridge_pending',{}); }
  }
  const rows=db.prepare(`SELECT * FROM dinner_interviews i WHERE status='queued' AND started<=? AND (retry IS NULL OR retry<=?)
    AND NOT EXISTS (SELECT 1 FROM pending_intents p WHERE p.user_id=i.user_id AND p.updated_at>=?
      AND (json_extract(p.payload_json,'$.kind')='feedback' OR json_extract(p.payload_json,'$.explicitSave')=1))
    ORDER BY started`).all(at-5*minute,at,new Date(at-day).toISOString());
  for (const row of rows) {
    const source=due(row,at);
    if (!source) continue;
    const outcome=await invite(row,source,tg,capacity,now,identify);
    if (outcome==='excluded') {
      db.prepare("UPDATE dinner_interviews SET status='skipped' WHERE ref=? AND status='queued'").run(row.ref);
      continue;
    }
    // A single invitation per tick, independent of how many starts became due.
    break;
  }
}

let timer,running;
export function startResearch(tg,identify) {
  if (config.testContour || config.dashboardPreview || (!max && !config.telegramPolling)) return;
  activateResearch();
  const tick=()=>{ running??=researchCycle(tg,identify).catch(()=>log('warn','interview_cycle_failed',{})).finally(()=>{running=null;}); };
  clearInterval(timer);
  timer=setInterval(tick,30000);
  timer.unref();
  tick();
}
export function stopResearch() { clearInterval(timer); return running; }

async function accept(row,tg,target,capacity,now) {
  if (!eligible(row.user_id) || row.sent<now()-7*day) return send(tg,target,unavailable);
  if (!db.prepare("UPDATE dinner_interviews SET status='reserving',touched=? WHERE ref=? AND status IN ('invited','reserving')").run(now(),row.ref).changes) return;
  let slot;
  try { slot=await capacity('reserve',row.ref); }
  catch {
    fail(row.ref);
    return send(tg,target,'Не удалось начать. Попробуйте ещё раз той же кнопкой в течение двух минут.');
  }
  if (slot.phase!=='held') {
    db.prepare("UPDATE dinner_interviews SET status='full' WHERE ref=? AND status='reserving'").run(row.ref);
    return send(tg,target,unavailable);
  }
  const at=now();
  if (db.prepare("UPDATE dinner_interviews SET status='active',consent=?,touched=?,question='role' WHERE ref=? AND status='reserving'").run(at,at,row.ref).changes)
    await ask(tg,target,rowFor(row.user_id));
}

const busy=new Set();
export async function handleInterview(update,tg,{voice,infer,now=Date.now,capacity=pilotCapacity}={}) {
  const cb=update.callback_query, msg=cb?cb.message:update.message, actor=(cb||msg)?.from;
  const target=String(msg?.chat?.id), text=msg?.text?.trim()||'';
  const command=!cb && /^\/interview(?:@\w+)?$/i.test(text);
  const action=String(cb?.data||'').match(/^iv1:([a-f0-9]{32}):(yes|later|no|never|stop)$/);
  const menu=cb?.data==='interview';
  if (!targetFormat.test(target) || msg?.chat?.type!=='private' || actor?.is_bot || String(actor?.id)!==target) return false;
  if (config.testContour || !since()) return false;
  const user=db.prepare('SELECT * FROM users WHERE telegram_id=?').get(target);
  let row=user && rowFor(user.id);
  if (cb && (action||menu)) await tg('answerCallbackQuery',{callback_query_id:cb.id}).catch(()=>{});
  if (!action && !menu && !command && (!row || row.status!=='active')) {
    return !!(row?.last_answer && !cb && row.last_answer===String(msg.message_id));
  }
  try {
    if (menu || command) {
      if (!user || !eligible(user.id)) { await send(tg,target,unavailable); return true; }
      if (!row) { createCandidate(user.id,now()); row=rowFor(user.id); }
      if (row.status==='active' && now()-row.consent<30*minute) await ask(tg,target,row);
      else if (row.status==='completed') await send(tg,target,finishText(row));
      else if (row.status==='queued') {
        const outcome=await invite(row,'menu',tg,capacity,now);
        if (outcome==='full') await send(tg,target,unavailable);
      } else if (['later','invited'].includes(row.status) && row.sent>=now()-7*day) {
        const mid=deliveryId(await postInvitation(tg,target,row),target);
        db.prepare("UPDATE dinner_interviews SET status='invited',last_mid=? WHERE ref=? AND status IN ('later','invited')").run(String(mid),row.ref);
      } else await send(tg,target,unavailable);
      return true;
    }
    if (action) {
      if (!row || row.ref!==action[1]) return true;
      if (action[2]==='stop' && row.status==='active') {
        endDraft(row,'stopped',now());
        await send(tg,target,'Интервью остановлено. Черновик удалён.');
      } else if (['invited','reserving'].includes(row.status) && row.last_mid===String(msg.message_id)) {
        if (action[2]==='yes') await accept(row,tg,target,capacity,now);
        else if (['later','no','never'].includes(action[2])) {
          if (row.status==='reserving') endDraft(row,action[2],now());
          else db.prepare("UPDATE dinner_interviews SET status=?,touched=? WHERE ref=? AND status='invited'").run(action[2],now(),row.ref);
          await send(tg,target,action[2]==='later'?'Напоминать не будем. Вернуться к приглашению можно в течение недели по /interview.':'Спасибо за ответ. Больше приглашать не будем.');
        }
      }
      return true;
    }
    const exit=!cb && /^(?:\/(?:cancel|stop)(?:@\w+)?|стоп|выйти|завершить интервью|остановить интервью|отмена)[.!]?$/iu.test(text);
    const other=cb || /^\//.test(text) || msg.forward_origin || msg.photo || msg.document || msg.video ||
      /^(?:https?:\/\/|сохранить рецепт$|мои рецепты$|что приготовить$|найди |сохрани )/iu.test(text);
    if (other || exit || now()-row.consent>=30*minute) {
      endDraft(row,exit||other?'stopped':'expired',now());
      if (other && !exit) return false;
      await send(tg,target,'Интервью закрыто. Черновик удалён.');
      return true;
    }
    const audio=Boolean(msg.voice || msg.audio), mid=String(msg.message_id);
    if (busy.has(row.ref) || row.last_answer===mid || !msg.message_id) return true;
    if (row.calls>=15) {
      endDraft(row,'error',now());
      await send(tg,target,'Не удалось продолжить интервью. Черновик удалён.');
      return true;
    }
    if ((!audio && !text) || text.length>1200 || (msg.voice||msg.audio)?.duration>90) {
      await send(tg,target,'Пришлите ответ текстом до 1200 знаков или голосом до 90 секунд. Для выхода напишите /stop.');
      return true;
    }
    busy.add(row.ref);
    const start=now();
    db.prepare('UPDATE dinner_interviews SET calls=calls+1 WHERE ref=?').run(row.ref);
    let next;
    try {
      const answer=audio?String(await voice(msg)).trim():text;
      if (!answer || answer.length>1200) throw Error('Answer size');
      const plan=await planTurn(decryptTurns(row),row.question,answer,user,infer);
      next=recordTurn(row,plan,audio,mid,now());
    } catch {
      fail(row.ref);
      await send(tg,target,'Не удалось обработать ответ. Повторите его коротким текстом или напишите /stop.');
    } finally {
      busy.delete(row.ref);
      db.prepare('UPDATE dinner_interviews SET wait_ms=wait_ms+? WHERE ref=?').run(Math.max(0,now()-start),row.ref);
    }
    if (next?.finished) {
      await sync(next,capacity).catch(()=>log('warn','interview_bridge_pending',{}));
      await send(tg,target,finishText(next));
    } else if (next) await ask(tg,target,next);
    return true;
  } catch {
    if (row) fail(row.ref);
    log('warn','interview_action_failed',{});
    if (command || menu) await send(tg,target,'Интервью пока недоступно. Попробуйте позже.').catch(()=>{});
    return true;
  }
}
