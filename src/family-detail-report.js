import {createHash} from 'node:crypto';
import {config} from './config.js';
import {analyticsExcludedIds,analyticsUserCondition} from './analytics-exclusions.js';
import {familyPeriod} from './family-link-stats.js';
import {familyEditions,familySearchId} from './family-web/direct.mjs';
import {familyWidgetReport} from './family-widget.js';
import {orderAnswers} from './family-details.js';
import {stores} from './family-price-parser.js';

const key=(kind,value)=>createHash('sha256').update('family-report/'+kind+'/'+value).digest('hex').slice(0,16);
const visibleOrder=`o.mode='live' AND o.browser_hash NOT LIKE 'bot:%' AND ((o.user_id IS NULL AND o.claimed_at IS NULL) OR (${analyticsUserCondition})
  OR (m.owner_hash IS NOT NULL AND m.internal=0))`;
const joins=`FROM family_web_orders o LEFT JOIN family_web_max_orders m ON m.order_id=o.id
  LEFT JOIN users u ON u.id=o.user_id LEFT JOIN family_order_editions e ON e.order_id=o.id
  LEFT JOIN family_order_attribution a ON a.order_id=o.id LEFT JOIN family_order_steps h ON h.order_id=o.id`;
const errors=['error','store_error','menu_error','checkout_error','prices_error','status_error',
  'menu_conflict','unpriced','block','no_key','storage_error','checkout_rejected','checkout_network',
  'checkout_unavailable','checkout_limit','checkout_invalid','checkout_timeout','timeout'];
const pageSize=15;
function card(o,now){
  return {key:key('order',o.id),at:o.created_at,amount:o.amount_kopeks,paid:o.paid_at,issued:o.issued_at,
    claimed:o.claimed_at,platform:o.is_max?'max':'telegram',edition:o.edition,basket:o.basket,
    handoff:o.handoff_at,handoffs:o.handoffs,expired:!o.paid_at&&now-Date.parse(o.created_at)>=86400000,
    visit:o.visit?key('visit',o.visit):null};
}
export function familyDetailsReport(db,params,now=Date.now()){
  const {start,end}=familyPeriod(params,now);
  const range=[start,end],at=new Date(now).toISOString();
  const filter=params.get('filter')||'quiz';
  const page=Math.min(100000,Math.max(0,Math.trunc(Number(params.get('page'))||0)));
  const edition=Object.hasOwn(familyEditions,params.get('edition'))?params.get('edition'):null;
  const since=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_quiz_steps_since'").get()?.value;
  if(!since||since>range[1])return null;
  const landingSince=db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_landing_since'").get()?.value;
  const base={since,landingSince:landingSince&&landingSince<=end?landingSince:null,at,stores,page,pageSize};
  if(['orders','unpaid','paid'].includes(filter)){
    const where=`${joins} WHERE ${visibleOrder} AND o.created_at BETWEEN ? AND ?
      ${edition?'AND e.edition=?':''} ${filter==='orders'?'':filter==='paid'?'AND o.paid_at IS NOT NULL':'AND o.paid_at IS NULL'}`;
    const args=[...analyticsExcludedIds,...range,...(edition?[edition]:[])];
    const total=db.prepare('SELECT COUNT(*) n '+where).get(...args).n;
    const orders=db.prepare(`SELECT o.id,o.amount_kopeks,o.created_at,o.paid_at,o.issued_at,o.claimed_at,o.payload_json,
      m.order_id IS NOT NULL is_max,e.edition,a.visit,h.basket,h.handoff_at,h.handoffs ${where}
      ORDER BY o.created_at DESC,o.id LIMIT ? OFFSET ?`).all(...args,pageSize,pageSize*page).map(o=>{
        const values=orderAnswers(o.payload_json);
        return {...card(o,now),widget:familyWidgetReport(db,at,'live',o.id),values,store:values && JSON.parse(o.payload_json).state.store};
      });
    return {...base,orders,total};
  }
  // Aggregate only event types and timestamps here. Load answers only for the selected page.
  const summary=db.prepare(`WITH actions AS (
      SELECT visit,created_at,action FROM family_web_events WHERE mode='live' AND created_at BETWEEN ? AND ?
      UNION ALL SELECT visit,created_at,kind FROM family_quiz_steps WHERE created_at BETWEEN ? AND ?)
    SELECT v.visit,MIN(v.created_at) first,MAX(v.created_at) last,GROUP_CONCAT(DISTINCT action) actions,
      a.ad_id ad FROM actions v LEFT JOIN family_web_attribution a ON a.visit=v.visit AND a.campaign_id=?
      ${edition?'WHERE a.ad_id=?':''} GROUP BY v.visit ORDER BY last DESC,v.visit`)
    .all(...range,...range,familySearchId,...(edition?[familyEditions[edition]]:[]));
  const links=new Map(),internal=new Set();
  for(const row of db.prepare(`SELECT a.visit,o.id,o.paid_at,o.claimed_at,CASE WHEN ${visibleOrder} THEN 1 ELSE 0 END allowed
    ${joins} WHERE a.visit IS NOT NULL AND o.created_at>=? AND o.created_at<=? ORDER BY o.created_at`)
    .all(...analyticsExcludedIds,new Date(now-30*86400000).toISOString(),at)){
    if(!row.allowed){internal.add(row.visit);continue;}
    const list=links.get(row.visit)??[];
    list.push({order:key('order',row.id),paid:row.paid_at,claimed:row.claimed_at});
    links.set(row.visit,list);
  }
  // A visit crossing midnight must not appear as a non-starter on the day it began.
  const horizon=[new Date(now-30*86400000).toISOString(),at];
  const progressed=filter==='landing'?new Set(db.prepare(`SELECT visit FROM family_web_events
    WHERE mode='live' AND action IN ('quiz','calculated','checkout','waiting','redirect') AND created_at BETWEEN ? AND ?
    UNION SELECT visit FROM family_quiz_steps WHERE kind IN ('open','result','done','submit','created','change','returned','resume','pause','block','close','platform','terms_on','terms_off','breakdown','reason')
    AND created_at BETWEEN ? AND ?`).all(...horizon,...horizon).map(row=>row.visit)):null;
  const eligible=summary.filter(r=>{
    if(internal.has(r.visit))return false;
    const a=new Set(r.actions.split(',')), linked=links.get(r.visit);
    const paid=linked?.some(o=>o.paid)||a.has('paid_screen')||a.has('redirect');
    const quiz=a.has('quiz')||a.has('open')||a.has('calculated')||a.has('checkout')||a.has('result');
    const elapsed=now-Date.parse(r.last)>=1800000;
    const close=a.has('cancel')||a.has('close')||a.has('failed_return');
    const failure=errors.some(t=>a.has(t));
    const checkout=a.has('checkout')||a.has('created')||a.has('returned')||a.has('failed_return')||linked?.length;
    const result=a.has('calculated')||a.has('result');
    r.inactive=elapsed;
    r.issue=failure;
    if(filter==='landing')return a.has('view')&&!quiz&&!checkout&&!paid&&!progressed.has(r.visit);
    return ({all:true,quiz,stopped:!paid&&(quiz||checkout||failure)&&(elapsed||close||failure),
      before:quiz&&!result&&!checkout,after:result&&!checkout,checkout:!!checkout,
      errors:failure,reason:a.has('reason'),closed:close})[filter]===true;
  });
  const events=db.prepare(`SELECT action,created_at at,duration_ms ms,attempt,dropped FROM family_web_events
    WHERE mode='live' AND visit=? AND created_at BETWEEN ? AND ? ORDER BY created_at,rowid`);
  const details=db.prepare(`SELECT seq,step,kind,active_ms ms,answer,created_at at,attempt,dropped FROM family_quiz_steps
    WHERE visit=? AND created_at BETWEEN ? AND ? ORDER BY seq`);
  const visits=eligible.slice(page*pageSize,(page+1)*pageSize).map(r=>({
    key:key('visit',r.visit),first:r.first,last:r.last,inactive:r.inactive,issue:r.issue,
    edition:Object.keys(familyEditions).find(k=>familyEditions[k]===r.ad)??null,
    events:events.all(r.visit,...range),
    steps:details.all(r.visit,...range).map(({answer,...s})=>({...s,value:JSON.parse(answer)})),
    orders:links.get(r.visit)??[]
  }));
  let landing=null;
  if(filter==='landing'&&base.landingSince){
    const ids=new Set(eligible.map(v=>v.visit)),observed=new Map();
    for(const row of db.prepare(`SELECT visit,kind,answer FROM family_quiz_steps
      WHERE created_at BETWEEN ? AND ? AND kind IN ('landing','sample')`).iterate(...range)){
      if(!ids.has(row.visit))continue;
      if(!observed.has(row.visit))observed.set(row.visit,new Set());
      observed.get(row.visit).add(row.kind==='sample'?'sample':JSON.parse(row.answer));
    }
    const sets=[...observed.values()].filter(s=>[...s].some(k=>k.startsWith('seen_')));
    const count=(...keys)=>sets.filter(s=>keys.some(k=>s.has(k))).length;
    landing={measured:sets.length,comparison:count('seen_comparison'),compare:count('compare'),sample:count('sample'),
      depth25:count('depth_25'),depth50:count('depth_50'),depth75:count('depth_75'),
      details:count('products','stores','month'),faq:count('faq_0','faq_1','faq_2','faq_3','faq_4','faq_5'),
      price:count('faq_5'),bottom:count('depth_95'),errors:count('sample_error')};
  }
  return {...base,visits,total:eligible.length,landing};
}

// One owner-initiated read. Never confirm, retry, refund or change the invoice here.
export function parseFamilyStatus(xml){
  // Only the two direct Code children are authoritative. Info/PaymentMethod
  // has its own Code, and text fields can contain markup inside CDATA.
  if(typeof xml!=='string'||xml.length>65536)return null;
  const body=xml.trim().replace(/^<\?xml\s[^?]*\?>\s*/,'');
  const token=/<([A-Za-z_][\w.-]*)(?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*(\/?)>|<\/([A-Za-z_][\w.-]*)\s*>|<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/y;
  const stack=[],codes=new Map();
  for(let offset=0;offset<body.length;){
    const part=token.exec(body);
    if(!part)return null; // Reject declarations, entities and incomplete markup.
    offset=token.lastIndex;
    const [,open,empty,close,cdata,text]=part;
    const parent=stack.at(-1);
    if(open){
      if(!parent&&(open!=='OperationStateResponse'||part.index!==0))return null;
      if(stack.length>12||parent?.scalar||parent?.text)return null;
      const section=open==='Result'||open==='State';
      if(section){
        if(stack.length!==1||codes.has(open))return null;
        codes.set(open,null);
      }
      const scalar=parent?.section&&open==='Code';
      if(scalar&&(empty||codes.get(parent.name)!==null))return null;
      if(parent)parent.children=true;
      if(!empty)stack.push({name:open,section,scalar});
    }else if(close){
      if(stack.pop()?.name!==close||parent.scalar&&!parent.text)return null;
    }else if(!parent)return null;
    else if(parent.scalar){
      if(cdata!==undefined||!/^\s*\d{1,5}\s*$/.test(text))return null;
      codes.set(stack.at(-2).name,text.trim());
      parent.text=true;
    }else if(cdata!==undefined||text.trim()){
      if(parent.children||parent.section||stack.length===1)return null;
      parent.text=true;
    }
  }
  if(stack.length)return null;
  if(codes.get('Result')==='3'&&!codes.has('State'))return 'missing';
  if(codes.get('Result')!=='0')return null;
  return ({5:'started',10:'cancelled',20:'hold',50:'processing',60:'returned',80:'review',100:'success'})[codes.get('State')]??null;
}
export async function inspectFamilyPayment(db,token,now=Date.now(),transport=fetch){
  if(typeof token!=='string'||!/^[a-f0-9]{16}$/.test(token))return null;
  const {start,end}=familyPeriod('run',now);
  const row=db.prepare(`SELECT o.id,o.inv_id,o.paid_at ${joins} WHERE ${visibleOrder} AND o.created_at BETWEEN ? AND ?`)
    .all(...analyticsExcludedIds,start,end).find(o=>key('order',o.id)===token);
  if(!row)return null;
  if(row.paid_at)return {status:'success'};
  try{
    if(!config.robokassaConfigured||config.robokassaTest)return {status:null};
    const login=config.robokassaMerchantLogin;
    const signature=createHash(config.robokassaHash).update(login+':'+row.inv_id+':'+config.robokassaPassword2).digest('hex');
    const response=await transport('https://auth.robokassa.ru/Merchant/WebService/Service.asmx/OpStateExt',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(9000),
      body:new URLSearchParams({MerchantLogin:login,InvoiceID:String(row.inv_id),Signature:signature})
    });
    return {status:response.ok?parseFamilyStatus((await response.text()).trim()):null};
  }catch{return {status:null};}
}
