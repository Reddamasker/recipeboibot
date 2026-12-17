// Private chat delivery and visible Mini App results have different denominators.
// Do not derive observations from GETs, missing beacons or anonymous web traffic.
const day=86400000;
const counts=['started','answered','empty','offered','opened','errors','followups','alternativeOpened'];
const make=()=>({...Object.fromEntries(counts.map(k=>[k,0])),p95:null});
export function searchReport(events,trackingSince,at,detail,outcomes){
  if(!trackingSince)return null;
  const report={trackingSince,chat:make(),app:make(),mature:0,firstSaved:0,trial:0};
  const flows=new Map(), first=new Map(), times={chat:[],app:[]};
  const key=(r,ref=r.flow_id)=>r.user_id+':'+ref;
  const rows=events.filter(r=>r.user_id&&r.created_at>=trackingSince&&r.created_at<=at);
  for(const r of rows){
    if(!r.flow_id||r.step!=='other'||!['chat_catalog','step_submit'].includes(r.event))continue;
    const d=detail(r),chat=r.event==='chat_catalog';
    if(chat?d.phase!=='search':!['query','alternative'].includes(d.search))continue;
    const id=key(r);
    if(flows.has(id))continue;
    flows.set(id,{channel:chat?'chat':'app',start:r.created_at,follow:chat?d.refined:d.search==='alternative',offer:chat&&d.alternative});
    const stamp=Date.parse(r.created_at);
    if(!first.has(r.user_id)||first.get(r.user_id)>stamp)first.set(r.user_id,stamp);
  }
  for(const r of rows){
    if(!['screen_view','request_visible','chat_catalog','client_error'].includes(r.event))continue;
    const d=detail(r);
    for(const ref of new Set([r.flow_id,d.searchRef])){
      if(!ref)continue;
      const f=flows.get(key(r,ref));
      if(!f||r.created_at<f.start)continue;
      if(r.event==='screen_view'&&r.step==='recipe'){f.opened=true;continue;}
      if(r.event==='client_error'){f.error=true;continue;}
      if(f.channel==='chat'){
        if(r.event!=='chat_catalog')continue;
        if(d.phase==='error')f.error=true;
        if(!['matched','missing'].includes(d.phase))continue;
        f.empty=d.phase==='missing';
      }else{
        const empty=r.event==='screen_view'&&r.step==='other'&&d.results===0;
        if(!empty && !(r.event==='request_visible'&&r.step==='other'&&d.presentation==='selection'))continue;
        f.empty=empty;
        f.offer=d.search==='offered';
      }
      f.answered=true;
      f.wait ??= r.duration_ms ?? Math.max(0,Date.parse(r.created_at)-Date.parse(f.start));
    }
  }
  for(const f of flows.values()){
    const s=report[f.channel];
    s.started++;
    if(f.follow)s.followups++;
    if(f.error)s.errors++;
    if(f.opened)s.opened++;
    if(f.answered){
      s.answered++;
      if(f.empty)s.empty++;
      if(f.empty&&f.offer)s.offered++;
      times[f.channel].push(f.wait);
    }
    if(f.opened&&(f.channel==='chat'?f.empty&&f.offer:f.follow))s.alternativeOpened++;
  }
  for(const [channel,ms] of Object.entries(times)){
    if(ms.length)report[channel].p95=ms.sort((a,b)=>a-b)[Math.ceil(ms.length*.95)-1];
  }
  for(const [uid,start] of first){
    if(start+day>Date.parse(at))continue;
    report.mature++;
    const {saved,trial}=outcomes(uid);
    const inside=ts=>ts && start<=Date.parse(ts)&&Date.parse(ts)<start+day;
    if(inside(saved))report.firstSaved++;
    if(inside(trial))report.trial++;
  }
  return report;
}

export function validSearchReport(value){
  if(!value||Object.keys(value).length!==6||typeof value.trackingSince!=='string'||!Number.isFinite(Date.parse(value.trackingSince)))return false;
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  for(const s of [value.chat,value.app]){
    if(!s||Object.keys(s).length!==counts.length+1||!counts.every(k=>count(s[k])&&s[k]<=s.started)
      ||s.empty>s.answered||s.offered>s.empty||s.alternativeOpened>s.opened
      ||(s.answered?!count(s.p95):s.p95!==null))return false;
  }
  return [value.mature,value.firstSaved,value.trial].every(count)&&value.firstSaved<=value.mature&&value.trial<=value.mature
    &&value.mature<=value.chat.started+value.app.started;
}
