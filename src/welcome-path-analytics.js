import { welcomeGoals } from './collection-onboarding.js';

const goals = welcomeGoals.map(goal => goal.entry);
const phases = ['chat', 'switch', 'shown', 'result', 'error', 'cancelled'];

export function validWelcomeEvent(row) {
  return row.step === 'other' && goals.includes(row.goal) && phases.includes(row.phase)
    && !(row.goal === 'social' && row.phase === 'result') && /^[\w-]{16,80}$/.test(row.flowId || '');
}

export function welcomePathReport(events, imports, users, since, at, detail) {
  const visits = new Map();
  for (const row of events) {
    if (row.event !== 'welcome_path' || row.created_at < since || row.created_at > at) continue;
    const {goal, phase} = detail(row);
    const key = row.user_id + ':' + row.flow_id;
    const visit = visits.get(key) || {user:row.user_id, goal, phases:new Set()};
    if (visit.goal !== goal || !goals.includes(goal)) continue;
    visit.phases.add(phase);
    if ((phase === 'chat' || phase === 'switch') && !visit.start) visit.start = row.created_at;
    if (phase === 'shown' && !visit.shown) {
      visit.shown = row.created_at;
      visit.duration = row.duration_ms;
    }
    visits.set(key, visit);
  }
  const byUser = new Map();
  for (const visit of visits.values()) {
    if (!visit.start) continue;
    if (!byUser.has(visit.user)) byUser.set(visit.user, []);
    byUser.get(visit.user).push(visit);
  }
  const imported = new Map();
  for (const row of imports) {
    if (!byUser.has(row.user_id)) continue;
    if (!imported.has(row.user_id)) imported.set(row.user_id, []);
    imported.get(row.user_id).push(row);
  }
  for (const [user, list] of byUser) {
    list.sort((a,b) => a.start.localeCompare(b.start));
    const saves = imported.get(user) || [];
    let index = 0;
    for (const [i, visit] of list.entries()) {
      if (visit.goal !== 'social' || !visit.shown) continue;
      while (index < saves.length && saves[index].started < visit.shown) index++;
      const end = Math.min(Date.parse(at), Date.parse(visit.shown) + 86400000);
      for (let j = index; j < saves.length && Date.parse(saves[j].started) <= end; j++) {
        const save = saves[j];
        if (list[i+1] && save.started >= list[i+1].start) break;
        if (Date.parse(save.saved) <= end && (!list[i+1] || save.saved < list[i+1].start)) {
          visit.phases.add('result');
          break;
        }
      }
    }
  }
  const report = {trackingSince:since};
  for (const goal of goals) {
    const list = [...visits.values()].filter(v => v.start && v.goal === goal);
    const count = (phase, onlyNew) => new Set(list.filter(v => v.phases.has(phase) && (!onlyNew || users.get(v.user)?.created_at >= since)).map(v => v.user)).size;
    const durations = list.map(v => v.duration).filter(Number.isSafeInteger).sort((a,b) => a-b);
    report[goal] = Object.fromEntries([...phases.map(p => [p,count(p,false)]), ...['chat','shown','result'].map(p => ['new_'+p,count(p,true)])]);
    report[goal].p95 = durations.length ? durations[Math.ceil(durations.length * .95)-1] : null;
  }
  return report;
}

export function validWelcomePaths(report) {
  return Number.isFinite(Date.parse(report?.trackingSince)) && goals.every(goal => {
    const row = report[goal];
    return row && [...phases,'new_chat','new_shown','new_result'].every(p => Number.isSafeInteger(row[p]) && row[p] >= 0)
      && ['chat','shown','result'].every(p => row['new_'+p] <= row[p])
      && (row.p95 === null || Number.isSafeInteger(row.p95) && row.p95 >= 0 && row.p95 <= 86400000);
  });
}
