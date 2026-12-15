// Counts are per authenticated search and phase. No query, URL or recipe ID.
const client=['start','visible','more','error','open1','open2','open3','openOther','save1','save2','save3','saveOther'];
const phases=[...client,'prepared','catalog','empty'];
const allowed=new Set(['id','event','step','phase','flowId','durationMs','version','session','ageMs','attempts']);
const duration=n=>Number.isSafeInteger(n)&&n>=0&&n<=86400000;
export function validPickAction(row){
  return row.step==='other'&&client.includes(row.phase)&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.flowId||'')
    &&Object.keys(row).every(k=>allowed.has(k))&&(row.phase==='visible'?duration(row.durationMs):row.durationMs===undefined);
}
export function pickReport(rows,trackingSince,at,detail){
  if(!trackingSince)return null;
  const seen=new Set(),times=[];
  const report={trackingSince,...Object.fromEntries(phases.map(p=>[p,0]))};
  for(const row of rows){
    if(row.created_at<trackingSince||row.created_at>at||!row.flow_id||!row.user_id||!['pick_action','pick_response'].includes(row.event))continue;
    const {phase}=detail(row),key=row.user_id+':'+row.flow_id+':'+phase;
    if(!phases.includes(phase)||seen.has(key))continue;
    seen.add(key);report[phase]++;
    if(phase==='visible'&&duration(row.duration_ms))times.push(row.duration_ms);
  }
  report.p95=times.length?times.sort((a,b)=>a-b)[Math.ceil(times.length*.95)-1]:null;
  return report;
}
export function validPickReport(report){
  return report&&typeof report.trackingSince==='string'&&Number.isFinite(Date.parse(report.trackingSince))
    &&Object.keys(report).length===phases.length+2&&phases.every(k=>Number.isSafeInteger(report[k])&&report[k]>=0)
    &&(report.visible?duration(report.p95):report.p95===null);
}
