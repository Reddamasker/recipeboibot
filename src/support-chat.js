import {createHash} from 'node:crypto';
import {config} from './config.js';
import {db, getPendingIntent, setPendingIntent, clearPendingIntent} from './db.js';
import {getFamilyAccess} from './family-checkout.js';
import {fulfillmentCustomer} from './family-fulfillment.js';
import {queryFamilyMax} from './family-max-bridge.js';
import {analyticsExcludedIds} from './analytics-exclusions.js';
import {publicCatalogRecipes} from './public-catalog.js';
import {submitFeedback, isSupportReplyEnabled, getChatSupportCase} from './feedback.js';
import {setupSupportEvents, supportAction} from './support-events.js';
import '../public/family-menu-data.js';

setupSupportEvents(db);
export const supportEmail = 'support@dishfinder.ru';
export const backupContact = '\n\nЕсли бот не отвечает, напишите на '+supportEmail+'.\nПомощь — https://dishfinder.ru/help';
export const helpRow = [{text:'Нужна помощь',callback_data:'support:open'}];
const weekRow = [{text:'Получить неделю в чате',callback_data:'support:week'}];
const button = (text,key) => [{text,callback_data:'support:'+key}];
const options = rows => ({reply_markup:{inline_keyboard:rows}});
const choices = [button('Не открывается меню','menu_unavailable'),button('Оплатил, доступа нет','paid_no_access'),button('Другая проблема','other')];
const caseFormat = /^[a-f0-9-]{36}$/i;
const validSender = value => (config.botPlatform==='max'?/^max:[1-9]\d*$/:/^[1-9]\d*$/).test(String(value));
export const privateSupportChat = (chat,from) => chat?.type==='private' && !from?.is_bot &&
  validSender(from?.id) && String(chat.id)===String(from.id);
export const supportReceipt = number => 'Обращение №'+number+' сохранено.'+
  (isSupportReplyEnabled()?' Ответим в этом чате.':'')+' Повторно платить не нужно.';

export function replyOptions(url,caseId) {
  if(!caseFormat.test(caseId))throw Error('Invalid support case');
  return options([...(url?[[{text:'Открыть моё меню',web_app:{url}}]]:[]),button('По-прежнему не открывается','again:'+caseId)]);
}

function shouldOfferWeek(user) {
  try {
    if(config.botPlatform==='max'){
      // Leaving MAX at the bank can prevent the normal return from creating
      // a live marker. These hints only show the button. A pending attempt
      // or reconciliation record never authorizes sending a week.
      const now=new Date().toISOString();
      if(db.prepare(`SELECT 1 FROM family_live_max_access WHERE user_id=? AND expires_at>?
          UNION ALL SELECT 1 FROM family_max_pending WHERE user_id=? AND until_at>? LIMIT 1`)
        .get(user.id,now,user.id,now))return true;
      return fulfillmentCustomer(db,user.id)?.platform==='max';
    }
    const access=getFamilyAccess(user.id);
    return !!access&&!access.ownerGrant;
  } catch { return false; }
}

const dayMs=86400000;
function moscowDay(ms) {
  const d=new Date(ms+3*3600000);
  return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate());
}

// Match UnifiedMenu's first Monday and clamped paid slot. Read only the
// authenticated user's persisted edits to that order. Never regenerate a plan.
export function renderSupportWeek(userId,access,now=Date.now()) {
  const {state:original,bundle}=access.payload;
  // Extending access must not move the paid weeks or hide existing edits.
  // Legacy/test receipts, like UnifiedMenu, may still lack paidAt.
  const paid=moscowDay(new Date(access.paidAt||Date.parse(access.expiresAt)-30*dayMs).getTime());
  const first=paid+(8-new Date(paid).getUTCDay())%7*dayMs;
  const slot=Math.max(0,Math.min(bundle?3:0,Math.floor((moscowDay(now)-first)/(7*dayMs))));
  const week=first+slot*7*dayMs;
  const edits=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='menu_week_edits'").get() &&
    db.prepare('SELECT data_json FROM menu_week_edits WHERE user_id=? AND scope=? AND monday=?').get(userId,access.id,week);
  const state=edits?JSON.parse(edits.data_json).state:{...original,plan:bundle?bundle.weeks[slot].plan:original.plan};
  if(state.plan?.length!==7)throw Error('No paid calendar');
  const workspace=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recipe_workspaces'").get() &&
    db.prepare('SELECT data_json FROM recipe_workspaces WHERE user_id=?').get(userId);
  const manual=workspace?JSON.parse(workspace.data_json).plan||[]:[];
  const personal=db.prepare("SELECT title FROM recipes WHERE id=? AND user_id=? AND status='ready'");
  const ownTitle=id=>personal.get(id,userId)?.title;
  const titleOf=title=>[...String(title).replace(/\s+/g,' ')].slice(0,78).join('');
  const slots=['breakfast','lunch','dinner'];
  const days=['Пн','Вт','Ср','Чт','Пт','Сб','Вс'], meals=['Завтрак','Обед','Ужин'];
  const date=d=>new Date(week+d*dayMs).toLocaleDateString('ru-RU',{timeZone:'UTC',day:'numeric',month:'long'});
  const lines=['Семейное меню с '+date(0)+' по '+date(6)];
  let total=0;
  for(let i=0;i<7;i++) {
    lines.push('',days[i]+', '+date(i));
    const isoDate=new Date(week+i*dayMs).toISOString().slice(0,10);
    const extra=manual.filter(row=>row.date===isoDate);
    let count=0;
    for(let j=0;j<3;j++){
      const pick=state.picks?.[i+'-'+j];
      if(state.manualOnly||extra.some(row=>row.meal===slots[j])||!state.counts[i][j]||pick==='')continue;
      let title;
      if(pick){
        title=pick.startsWith('seed:')?publicCatalogRecipes().find(row=>row.id===pick)?.title:ownTitle(pick);
      } else title=globalThis.FamilyMenuData.dishes[state.plan[i][j]]?.[0];
      if(!title)throw Error('Missing meal');
      lines.push(meals[j]+' — '+titleOf(title));
      count++;total++;
    }
    // A manually occupied slot replaces the generated suggestion. Never send
    // free-form workspace notes or any other account's recipe in chat.
    for (const entry of extra){
      const label=meals[slots.indexOf(entry.meal)]||'Дополнительно';
      const title=entry.kind==='note'?'Заметка в календаре':ownTitle(entry.recipeId);
      if(!title)throw Error('Missing manual meal');
      lines.push(label+' — '+titleOf(title));
      count++;total++;
    }
    if(!count)lines.push('Нет запланированных блюд');
  }
  if(!total||lines.join('\n').length>3600)throw Error('Week unavailable in one message');
  return lines.join('\n');
}

function pendingSupport(user,caseId) {
  const prior=getPendingIntent(user.id);
  setPendingIntent(user.id,{kind:'feedback',support:true,caseId,
    resumeIntent:prior?.kind==='feedback'?prior.resumeIntent:prior});
}

export async function handleSupport(user,{from,chat,message_id,text},transport,action='open') {
  if(!privateSupportChat(chat,from)||String(user.telegram_id)!==String(from.id))return;
  const started=Date.now();
  const key='help:'+createHash('sha256').update(JSON.stringify([String(from.id),action,String(message_id)])).digest('hex');
  const mark=event=>supportAction(db,{senderId:from.id,requestKey:key},event,started);
  const {send,notify,escape}=transport;
  const post=(body,rows=[])=>send(chat.id,body+backupContact,rows.length?options(rows):{});
  if(action==='open'){
    mark('open');
    await post('Что случилось? Выберите причину. Платёжные данные и коды присылать не нужно.',choices);
    return;
  }
  const [kind,caseId]=action.split(':');
  if(['add','again','status'].includes(kind)&&!caseFormat.test(caseId))return;
  if(kind==='status'){
    mark('status');
    const current=getChatSupportCase(user.id,from.id,caseId);
    if(!current)return post('Обращение недоступно в этом чате.',[helpRow]);
    const state={open:'Сохранено, ждёт ответа.',answered:'Получен ответ.',confirmed:'Вопрос решён.'};
    const rows=[button('Статус обращения','status:'+current.caseId),button('Добавить подробности','add:'+current.caseId)];
    if(shouldOfferWeek(user))rows.unshift(weekRow);
    await post('Обращение №'+escape(current.number)+'\n'+state[current.status]+
      (current.reply?'\n\n'+escape(current.reply):''),rows);
    return;
  }
  if(kind==='other'||kind==='add'){
    pendingSupport(user,caseId);
    await post('Напишите одним сообщением, что произошло. До 3000 символов. Не присылайте данные карты или коды. Для отмены — /cancel.');
    return;
  }
  if(kind==='week'){
    mark('week_request');
    let body;
    try {
      // The local MAX marker controls the suggestion only. A fresh signed
      // live lookup is mandatory for each request, with no test fallback.
      const access=config.botPlatform==='max'
        ?(await queryFamilyMax(user.id,analyticsExcludedIds.includes(user.telegram_id),'',fetch,true)).access
        :getFamilyAccess(user.id);
      if(!access || access.ownerGrant || !(Date.parse(access.expiresAt)>Date.now()))throw Object.assign(Error(),{status:404});
      body=renderSupportWeek(user.id,access);
    } catch(error) {
      if([404,410].includes(error.status)){
        mark('week_denied');
        await post('В этом аккаунте нет действующего оплаченного меню. Откройте чат, где вы получили доступ. Если оплата прошла, сообщите нам.',choices);
        return;
      }
      mark('week_error');
    }
    if(body){
      try { await post(escape(body),[helpRow]); }
      catch(error) { mark('week_error');throw error; }
      mark('week_sent');
      return;
    }
  }
  if(!['paid_no_access','menu_unavailable','again','week','details'].includes(kind))return;
  const pending=kind==='details'?getPendingIntent(user.id):null;
  if(kind==='details' && (!pending?.support||pending.kind!=='feedback'))return;
  if(kind==='details'&&(!text?.trim()||text.length>3000)){
    await post('Напишите текст от 1 до 3000 символов. Для отмены — /cancel.');
    return;
  }
  const category=kind==='details'?'other':kind==='paid_no_access'?kind:'menu_unavailable';
  mark('submit');
  let saved;
  try {
    saved=await submitFeedback(user.id,from,{source:'chat',deferDelivery:true,category,requestKey:key,
      ...(pending?{message:text,caseId:pending.caseId}:caseId?{caseId}:{})},notify);
  } catch {
    mark('error');
    await post('Не удалось сохранить обращение. '+(pending?'Отправьте текст ещё раз.':'Попробуйте ещё раз.'),
      pending?[]:[button('Повторить',action)]);
    return;
  }
  mark(saved.repeated?'repeat':'saved');
  if(pending){
    clearPendingIntent(user.id);
    if(pending.resumeIntent)setPendingIntent(user.id,pending.resumeIntent);
  }
  const next=[button('Статус обращения','status:'+saved.caseId),button('Добавить подробности','add:'+saved.caseId)];
  if(kind!=='week'&&shouldOfferWeek(user))next.unshift(weekRow);
  await post((kind==='week'?'Сервис меню пока недоступен. Отправить неделю не получилось.\n\n':'')+
    supportReceipt(escape(saved.number)),next);
}
