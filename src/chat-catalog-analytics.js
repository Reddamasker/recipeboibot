// Server phases are recorded only by the private chat transport. Mini App
// observations reuse screen_view and the existing confirmed workspace write.
const phases=['search','matched','missing','choice','find','add','cancel','help','error'];
const counters=[...phases,'opened','saved','emptyVisible','eligible','recovered','launchErrors'];
const windowMs=10*60*1000;
const key=(row,id=row.flow_id)=>row.user_id+':'+id;

export function chatCatalogReport(events,trackingSince,at,detail) {
  if(!trackingSince)return null;
  const report={trackingSince,...Object.fromEntries(counters.map(k=>[k,0])),p95:null};
  const seen=new Set(),answers=new Map(),times=[];
  for(const row of events){
    if(row.event!=='chat_catalog'||!row.flow_id||row.created_at<trackingSince||row.created_at>at)continue;
    const {phase}=detail(row),id=key(row),unique=id+':'+phase;
    if(!phases.includes(phase)||seen.has(unique))continue;
    seen.add(unique);report[phase]++;
    if(phase==='matched'||phase==='missing'){
      answers.set(id,{missing:phase==='missing',sent:Date.parse(row.created_at)});
      if(Number.isSafeInteger(row.duration_ms)&&row.duration_ms>=0)times.push(row.duration_ms);
    }
  }
  if(!answers.size)return report;
  report.p95=times.length?times.sort((a,b)=>a-b)[Math.ceil(times.length*.95)-1]:null;
  const firstEmpty=new Map(),saves=new Map(),written=new Set(),opened=new Set(),failed=new Set(),empty=new Set();
  for(const row of events){
    if(!row.flow_id||row.created_at<trackingSince||row.created_at>at)continue;
    const id=key(row);
    if(row.event==='workspace_saved'&&detail(row).action==='collections.saveCatalog')written.add(id);
    if(row.event==='workspace_action'){
      const d=detail(row);
      if(d.action==='collections.saveCatalog'&&d.outcome==='started'&&d.chatRef&&answers.has(key(row,d.chatRef)))saves.set(id,key(row,d.chatRef));
    }
    const answer=answers.get(id);
    if(!answer)continue;
    if(row.event==='client_error')failed.add(id);
    if(row.event!=='screen_view')continue;
    const when=Date.parse(row.created_at);
    if(when<answer.sent)continue;
    if(row.step==='recipe'){
      opened.add(id);
      const first=firstEmpty.get(row.user_id);
      if(first?.id===id && when-first.when<=windowMs)first.recovered=true;
    }else if(answer.missing&&row.step==='other'&&detail(row).results===0){
      empty.add(id);
      if(!firstEmpty.has(row.user_id))firstEmpty.set(row.user_id,{id,when});
    }
  }
  for(const first of firstEmpty.values())if(first.when+windowMs<=Date.parse(at)){
    report.eligible++;
    if(first.recovered)report.recovered++;
  }
  report.opened=opened.size;report.emptyVisible=empty.size;report.launchErrors=failed.size;
  report.saved=new Set([...saves].filter(([operation])=>written.has(operation)).map(([,id])=>id)).size;
  return report;
}

export function validChatCatalogReport(r){
  return r && typeof r.trackingSince==='string' && Number.isFinite(Date.parse(r.trackingSince))
    && Object.keys(r).length===counters.length+2 && Object.hasOwn(r,'p95')
    && counters.every(k=>Number.isSafeInteger(r[k])&&r[k]>=0)
    && r.opened<=r.matched+r.missing && r.saved<=r.matched+r.missing && r.emptyVisible<=r.missing
    && r.recovered<=r.eligible && r.eligible<=r.emptyVisible && r.launchErrors<=r.matched+r.missing
    && (r.p95===null||Number.isSafeInteger(r.p95)&&r.p95>=0);
}
