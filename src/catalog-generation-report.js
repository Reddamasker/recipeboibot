const phases = ['offeredChat','clicked','started','denied','limited','failed','refused','ready','delivered','saved'];
const counters = [...phases,'emptyVisible','offered','visible','calls','unmetered','input','output'];
const count = n => Number.isSafeInteger(n) && n>=0;

export function catalogGenerationReport(events, provider, since, at, detail, coverSince) {
  if (!since) return null;
  const sets = Object.fromEntries(counters.map(k=>[k,new Set()]));
  const times=[];
  for(const row of events){
    if (!row.flow_id || row.created_at<since || row.created_at>at) continue;
    const id=row.user_id+':'+row.flow_id;
    if(row.event==='catalog_generation'){
      const {phase}=detail(row);
      if(!phases.includes(phase))continue;
      if(phase==='ready' && !sets.ready.has(id) && count(row.duration_ms))times.push(row.duration_ms);
      sets[phase].add(id);
    }
    if(row.step==='request' && row.event==='screen_view' && detail(row).results===0)sets.emptyVisible.add(id);
    if(row.step==='request' && row.event==='request_visible' && detail(row).presentation==='full')sets.visible.add(id);
  }
  // Restrict observations to offers issued by this server. Client events may arrive out of order.
  const issued = new Set(events.filter(r=>r.event==='catalog_generation' && detail(r).phase==='issued' && r.created_at>=since && r.created_at<=at).map(r=>r.user_id+':'+r.flow_id));
  sets.emptyVisible = new Set([...sets.emptyVisible].filter(k=>issued.has(k)));
  sets.offered = new Set([...sets.offeredChat,...sets.emptyVisible]);
  sets.visible = new Set([...sets.visible].filter(k=>sets.ready.has(k)));
  const report={trackingSince:since,...Object.fromEntries(counters.map(k=>[k,sets[k].size])),p95:times.sort((a,b)=>a-b)[Math.ceil(times.length*.95)-1]??null};
  if(coverSince)report.covers={trackingSince:coverSince,calls:0,failed:0,unmetered:0};
  for(const r of provider){
    if(!r.catalog_offer_id || r.created_at<since || r.created_at>at)continue;
    if(r.operation==='recipe_image'){
      if(report.covers && r.created_at>=coverSince){
        report.covers.calls++;
        if(r.status!=='ok')report.covers.failed++;
        if(!r.usage_complete)report.covers.unmetered++;
      }
      continue;
    }
    report.calls++;
    if(!r.usage_complete){report.unmetered++;continue;}
    report.input+=r.input_units;report.output+=r.output_units;
  }
  return report;
}
export function validCatalogGenerationReport(r){
  const c=r?.covers;
  if(c!==undefined && (!c || Object.keys(c).length!==4 || !Number.isFinite(Date.parse(c.trackingSince)) ||
    !count(c.calls) || !count(c.failed) || !count(c.unmetered) || c.failed>c.calls || c.unmetered>c.calls))return false;
  return !!r && Number.isFinite(Date.parse(r.trackingSince)) && Object.keys(r).length===counters.length+2+(c?1:0) &&
    counters.every(k=>count(r[k])) && (r.p95===null||count(r.p95)) && r.unmetered<=r.calls &&
    r.visible<=r.ready && r.offered>=Math.max(r.emptyVisible,r.offeredChat) && r.offered<=r.emptyVisible+r.offeredChat;
}

