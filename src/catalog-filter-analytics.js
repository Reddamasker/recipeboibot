// Private Mini App only. None of the search text or filter values enter telemetry.
const phases=['open','count','zero','error','hint','apply','accept','cancel'];
const allowed=new Set(['id','event','step','phase','flowId','durationMs','version','session','ageMs','attempts']);
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const duration=n=>Number.isSafeInteger(n)&&n>=0&&n<=86400000;
export function validFilterAction(row){
  return row.step==='other' && phases.includes(row.phase) && typeof row.flowId==='string' && uuid.test(row.flowId)
    && Object.keys(row).every(key=>allowed.has(key))
    && (['count','zero'].includes(row.phase)?duration(row.durationMs):row.durationMs===undefined);
}

export function filterReport(rows,trackingSince,at,detail){
  if(!trackingSince)return null;
  const seen=new Set(),answers=new Set(),accepted=new Set(),times=[];
  const report={trackingSince,...Object.fromEntries(phases.map(phase=>[phase,0]))};
  for(const row of rows){
    if(row.created_at<trackingSince || row.created_at>at || !row.flow_id || row.step!=='other')continue;
    if(row.event!=='filter_action'&&row.event!=='request_visible')continue;
    const flow=row.user_id+':'+row.flow_id;
    if(row.event==='request_visible'){
      if(detail(row).presentation==='selection')answers.add(flow);
      continue;
    }
    const {phase}=detail(row),key=flow+':'+phase;
    if(!phases.includes(phase)||seen.has(key))continue;
    seen.add(key);report[phase]++;
    if(phase==='accept')accepted.add(flow);
    if((phase==='count'||phase==='zero')&&duration(row.duration_ms))times.push(row.duration_ms);
  }
  report.recovered=[...accepted].filter(key=>answers.has(key)).length;
  report.p95=times.length?times.sort((a,b)=>a-b)[Math.ceil(times.length*.95)-1]:null;
  return report;
}

export function validFilterReport(report){
  const counts=[...phases,'recovered'];
  return report && typeof report.trackingSince==='string' && Number.isFinite(Date.parse(report.trackingSince))
    && Object.keys(report).length===counts.length+2
    && counts.every(k=>Number.isSafeInteger(report[k])&&report[k]>=0)
    && report.recovered<=report.accept && (report.count+report.zero?duration(report.p95):report.p95===null);
}
