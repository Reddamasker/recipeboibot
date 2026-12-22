// Workspace telemetry contains only closed enums, random operation IDs and time.
// Recipe names, ingredient text and planned dates belong to operational storage.
export const workspaceFeatures = Object.freeze(['collections', 'meal_plan', 'groceries']);
export const workspaceClientEvents = Object.freeze(['workspace_view', 'workspace_action', 'workspace_interaction']);
const plannerKinds = ['smart_plan_preview', 'smart_plan_redo', 'smart_plan_replace', 'smart_plan_add', 'smart_plan_remove'];
const recipeKinds=['family_source_mine','family_source_mix','family_source_new','family_lookup','family_market','family_market_empty'];
const estimateKinds=['family_estimate','family_checkout'];
const unifiedKinds = ['family_profile', 'family_save'];
const familyKinds = ['family_prices', 'family_setup', 'family_plan', 'family_generate', 'family_swap', 'family_groceries', 'family_check', 'family_offer', 'family_recipe', 'family_budget', 'family_instructions'];
const previewOutcomes = Object.freeze(['started', 'visible', 'cancelled', 'error']);
export const workspaceInteractionOutcomes = Object.freeze({
  ...Object.fromEntries([...plannerKinds, ...familyKinds, ...unifiedKinds, ...recipeKinds, ...estimateKinds].map(kind => [kind, previewOutcomes])),
  groceries_preview: previewOutcomes,
  groceries_share: Object.freeze(['started', 'copied', 'handed_off', 'manual_copy_shown', 'cancelled', 'error'])
});
export const workspaceActions = Object.freeze({
  collections: Object.freeze(['collections.create', 'collections.rename', 'collections.delete', 'collections.setRecipes', 'collections.saveCatalog',
    'collections.updateCard', 'collections.setPhoto', 'collections.removePhoto', 'collections.askRecipe', 'collections.archiveRecipe']),
  meal_plan: Object.freeze(['plan.add', 'plan.update', 'plan.delete', 'plan.apply']),
  groceries: Object.freeze(['groceries.addManual', 'groceries.updateManual', 'groceries.fromRecipe', 'groceries.fromPlan',
    'groceries.setChecked', 'groceries.removeItem', 'groceries.removeSource', 'groceries.clearChecked'])
});
const outcomes = ['started', 'cancelled', 'error', 'success'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const count = n => Number.isSafeInteger(n) && n >= 0;
const duration = n => count(n) && n <= 86400000;
const stepFor = feature => feature === 'collections' ? 'collection' : 'other';
const invalid = () => { throw Object.assign(new Error('Неверное событие рабочего пространства'), { status: 400 }); };
const clientFields = new Set(['id', 'event', 'step', 'flowId', 'durationMs', 'feature', 'action', 'outcome',
  'version', 'session', 'ageMs', 'attempts', 'code', 'chatRef', 'menu']);
const interactionFields = new Set(['id', 'event', 'step', 'flowId', 'durationMs', 'kind', 'outcome', 'version', 'session', 'ageMs', 'attempts', 'menu']);

export function workspaceFeature(action) {
  return workspaceFeatures.find(feature => workspaceActions[feature].includes(action)) || null;
}

export function workspaceEventFields(row) {
  if(row.chatRef!==undefined && (row.event!=='workspace_action'||row.action!=='collections.saveCatalog'
    || row.outcome!=='started'||typeof row.chatRef!=='string'||!uuid.test(row.chatRef)))return invalid();
  if (row.event === 'workspace_interaction') {
    if (Object.keys(row).some(key => !interactionFields.has(key)) || !Object.hasOwn(workspaceInteractionOutcomes, row.kind)
      || !workspaceInteractionOutcomes[row.kind].includes(row.outcome) || row.step !== 'other'
      || typeof row.flowId !== 'string' || !uuid.test(row.flowId)
      || (row.outcome === 'started' ? row.durationMs != null && !duration(row.durationMs) : !duration(row.durationMs))) return invalid();
    return { kind: row.kind, outcome: row.outcome };
  }
  if (!workspaceClientEvents.includes(row.event)) {
    if (row.feature !== undefined || row.outcome !== undefined || row.kind !== undefined) return invalid();
    return {};
  }
  if (Object.keys(row).some(key => !clientFields.has(key)) || !workspaceFeatures.includes(row.feature)
    || row.step !== stepFor(row.feature) || typeof row.flowId !== 'string' || !uuid.test(row.flowId)) return invalid();
  if (row.event === 'workspace_view') {
    if (row.action !== undefined || row.outcome !== undefined || row.code !== undefined) return invalid();
    return { feature: row.feature };
  }
  if (workspaceFeature(row.action) !== row.feature || !outcomes.includes(row.outcome)
    || (row.outcome === 'started' ? row.durationMs != null && !duration(row.durationMs) : !duration(row.durationMs))
    || row.code !== undefined && row.outcome !== 'error') return invalid();
  return { feature: row.feature, action: row.action, outcome: row.outcome, ...(row.chatRef?{chatRef:row.chatRef}:{}) };
}

// Classify a committed change only. Never copy a recipe, note or date into telemetry.
export function menuMilestone(input, response) {
  const operation=response?.operation;
  if (!operation || operation.replayed || !operation.result?.changed || !(operation.result.count>0)) return null;
  if (input.action==='plan.add' && input.kind!=='note' && input.recipeId) return 'meal';
  if (input.action==='plan.apply' && input.entries?.some(e=>e.kind!=='note' && (e.recipeId || e.catalogId))) return 'meal';
  if (input.action==='plan.update' && input.recipeId && response.plan?.some(e=>e.id===input.entryId && e.kind==='recipe' && e.recipeId===input.recipeId)) return 'meal';
  if (input.action==='groceries.fromPlan' && response.groceries?.items?.some(item=>
    item.provenance?.some(source=>source.kind==='plan' && (!input.entryIds || input.entryIds.includes(source.planEntryId))))) return 'list';
  return null;
}

export function workspaceSavedFields({ step, flowId, durationMs, detail }) {
  if (!detail || !workspaceFeatures.includes(detail.feature) || workspaceFeature(detail.action) !== detail.feature || step !== stepFor(detail.feature)
    || typeof flowId !== 'string' || !uuid.test(flowId) || !duration(durationMs)) return invalid();
  // Never copy arbitrary detail fields into analytics, even from a server caller.
  const milestone = detail.milestone==='meal' && ['plan.add','plan.apply','plan.update'].includes(detail.action) ? 'meal'
    : detail.milestone==='list' && detail.action==='groceries.fromPlan' ? 'list' : null;
  return { feature: detail.feature, action: detail.action, ...(milestone ? {milestone} : {}) };
}

const actionCounters = ['started', 'cancelled', 'errors', 'clientSucceeded', 'serverConfirmed', 'visibleConfirmed'];
const counters = ['views', 'viewers', 'actors', ...actionCounters, 'unobserved', 'unmatchedOutcomes'];
const blankAction = () => Object.fromEntries(actionCounters.map(key => [key, 0]));
function timing(values) {
  values.sort((a, b) => a - b);
  const quantile = q => values.length ? values[Math.max(0, Math.ceil(values.length * q) - 1)] : null;
  return { samples: values.length, p50: quantile(.5), p95: quantile(.95) };
}

// events are already filtered by the parent product report's account/source cohort.
export function workspaceReport(events, trackingSince, interactionsSince = null, smartPlanSince = null, familyMenuSince = null, unifiedSince = null, recipesSince = null, estimateSince = null) {
  const features = Object.fromEntries(workspaceFeatures.map(feature => [feature, {
    ...Object.fromEntries(counters.map(key => [key, 0])),
    visibleTiming: timing([]),
    actions: Object.fromEntries(workspaceActions[feature].map(action => [action, blankAction()]))
  }]));
  const views = new Map(), flows = new Map();
  for (const row of events) {
    if (!row.user_id || row.created_at < trackingSince || !uuid.test(row.flow_id || '')
      || ![...workspaceClientEvents, 'workspace_saved'].includes(row.event)) continue;
    let detail;
    try { detail = JSON.parse(row.detail_json); } catch { continue; }
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) continue;
    const feature = detail.feature;
    if (!workspaceFeatures.includes(feature) || row.step !== stepFor(feature)) continue;
    const key = JSON.stringify([row.user_id, row.flow_id, feature]);
    if (row.event === 'workspace_view') {
      if (!views.has(key)) views.set(key, { userId: row.user_id, feature });
      continue;
    }
    if (workspaceFeature(detail.action) !== feature) continue;
    const flowKey = JSON.stringify([row.user_id, row.flow_id, feature, detail.action]);
    if (!flows.has(flowKey)) flows.set(flowKey, { userId: row.user_id, feature, action: detail.action });
    const flow = flows.get(flowKey);
    const kind = row.event === 'workspace_saved' ? 'saved' : detail.outcome;
    if (kind !== 'saved' && !outcomes.includes(kind)) continue;
    if (kind !== 'started' && !duration(row.duration_ms)) continue;
    // Retransmissions and accidental duplicate client IDs do not add outcomes.
    if (!flow[kind]) flow[kind] = row;
  }
  const viewers = new Map(workspaceFeatures.map(feature => [feature, new Set()]));
  const actors = new Map(workspaceFeatures.map(feature => [feature, new Set()]));
  const visibleDurations = new Map(workspaceFeatures.map(feature => [feature, []]));
  for (const view of views.values()) {
    features[view.feature].views++;
    viewers.get(view.feature).add(view.userId);
  }
  for (const flow of flows.values()) {
    const report = features[flow.feature], action = report.actions[flow.action];
    const increment = key => { report[key]++; action[key]++; };
    if (flow.started) { increment('started'); actors.get(flow.feature).add(flow.userId); }
    if (flow.cancelled) increment('cancelled');
    if (flow.error) increment('errors');
    if (flow.success) increment('clientSucceeded');
    if (flow.saved) increment('serverConfirmed');
    // Transport/queue timing can reorder arrivals. The random operation ID and
    // same account/action, rather than receipt order, connect these observations.
    if (flow.started && flow.success && flow.saved) {
      increment('visibleConfirmed');
      visibleDurations.get(flow.feature).push(flow.success.duration_ms);
    }
    for (const outcome of ['cancelled', 'error', 'success']) {
      if (flow[outcome] && (!flow.started || outcome === 'success' && !flow.saved)) report.unmatchedOutcomes++;
    }
  }
  for (const feature of workspaceFeatures) {
    const report = features[feature];
    report.viewers = viewers.get(feature).size;
    report.actors = actors.get(feature).size;
    report.unobserved = report.serverConfirmed - report.visibleConfirmed;
    report.visibleTiming = timing(visibleDurations.get(feature));
  }
  return { trackingSince, features, interactions: interactionsSince ? workspaceInteractionReport(events, interactionsSince, smartPlanSince, familyMenuSince, unifiedSince, recipesSince, estimateSince) : null };
}

export function workspaceInteractionReport(events, trackingSince, smartPlanSince = null, familyMenuSince = null, unifiedSince = null, recipesSince = null, estimateSince = null) {
  const previewKinds = smartPlanSince ? ['groceries_preview', ...plannerKinds] : ['groceries_preview'];
  if (familyMenuSince) previewKinds.push(...familyKinds);
  if (unifiedSince) previewKinds.push(...unifiedKinds);
  if (recipesSince) previewKinds.push(...recipeKinds);
  if (estimateSince) previewKinds.push(...estimateKinds);
  const durations = Object.fromEntries(previewKinds.map(kind => [kind, []]));
  const kinds = {
    ...Object.fromEntries(previewKinds.map(kind => [kind, { started: 0, visible: 0, matchedVisible: 0, cancelled: 0, errors: 0, unmatchedOutcomes: 0, visibleTiming: timing([]) }])),
    groceries_share: { started: 0, copied: 0, handedOff: 0, manualCopyShown: 0, cancelled: 0, errors: 0, unmatchedOutcomes: 0 }
  }, flows = new Map();
  for (const row of events) {
    if (row.event !== 'workspace_interaction' || !row.user_id || row.created_at < trackingSince) continue;
    let detail;
    try {
      detail = workspaceEventFields({ ...JSON.parse(row.detail_json), event: row.event, step: row.step, flowId: row.flow_id, durationMs: row.duration_ms });
    } catch { continue; }
    if (!Object.hasOwn(kinds, detail.kind) || plannerKinds.includes(detail.kind) && row.created_at < smartPlanSince
      || familyKinds.includes(detail.kind) && row.created_at < familyMenuSince
      || unifiedKinds.includes(detail.kind) && row.created_at < unifiedSince
      || recipeKinds.includes(detail.kind) && row.created_at < recipesSince
      || estimateKinds.includes(detail.kind) && row.created_at < estimateSince) continue;
    const key = JSON.stringify([row.user_id, detail.kind, row.flow_id]);
    if (!flows.has(key)) flows.set(key, { kind: detail.kind });
    const flow = flows.get(key);
    if (!flow[detail.outcome]) flow[detail.outcome] = row;
  }
  const counter = { started: 'started', visible: 'visible', copied: 'copied', handed_off: 'handedOff', manual_copy_shown: 'manualCopyShown', cancelled: 'cancelled', error: 'errors' };
  for (const flow of flows.values()) {
    const report = kinds[flow.kind];
    for (const outcome of workspaceInteractionOutcomes[flow.kind]) if (flow[outcome]) {
      report[counter[outcome]]++;
      if (outcome !== 'started' && !flow.started) report.unmatchedOutcomes++;
    }
    if (flow.started && flow.visible) {
      report.matchedVisible++;durations[flow.kind].push(flow.visible.duration_ms);
    }
  }
  for (const kind of previewKinds) kinds[kind].visibleTiming = timing(durations[kind]);
  return { trackingSince, ...(smartPlanSince && { smartPlanSince }), ...(familyMenuSince && { familyMenuSince }), ...(unifiedSince && { unifiedSince }), ...(recipesSince && { recipesSince }), ...(estimateSince && { estimateSince }), kinds };
}

const exact = (object, keys) => object && typeof object === 'object' && !Array.isArray(object)
  && Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));
export function validWorkspaceInteractions(value) {
  const validDate = date => typeof date === 'string' && date.length <= 40 && Number.isFinite(Date.parse(date));
  const hasPlanner = Object.hasOwn(value || {}, 'smartPlanSince');
  const hasFamily = Object.hasOwn(value || {}, 'familyMenuSince');
  const fields = ['trackingSince', 'kinds'];
  if (hasPlanner) fields.push('smartPlanSince');
  if (hasFamily) fields.push('familyMenuSince');
  const unified=Object.hasOwn(value||{},'unifiedSince');
  const recipes=Object.hasOwn(value||{},'recipesSince');
  const estimate=Object.hasOwn(value||{},'estimateSince');
  if (estimate) { if(!recipes||!validDate(value.estimateSince))return false; fields.push('estimateSince'); }
  if (recipes) { if(!unified||!validDate(value.recipesSince))return false; fields.push('recipesSince'); }
  if (unified) { if(!hasFamily||!validDate(value.unifiedSince))return false; fields.push('unifiedSince'); }
  if (!exact(value, fields) || !validDate(value.trackingSince)
    || hasPlanner && !validDate(value.smartPlanSince) || hasFamily && !validDate(value.familyMenuSince)) return false;
  const previewKinds = hasPlanner ? ['groceries_preview', ...plannerKinds] : ['groceries_preview'];
  if (hasFamily) previewKinds.push(...familyKinds);
  if (unified) previewKinds.push(...unifiedKinds);
  if (recipes) previewKinds.push(...recipeKinds);
  if (estimate) previewKinds.push(...estimateKinds);
  if (!exact(value.kinds, [...previewKinds, 'groceries_share'])) return false;
  const s = value.kinds.groceries_share;
  const previewCounters = ['started', 'visible', 'matchedVisible', 'cancelled', 'errors', 'unmatchedOutcomes'];
  const shareCounters = ['started', 'copied', 'handedOff', 'manualCopyShown', 'cancelled', 'errors', 'unmatchedOutcomes'];
  if (!exact(s, shareCounters) || !shareCounters.every(key => count(s[key]))
    || s.unmatchedOutcomes > s.copied + s.handedOff + s.manualCopyShown + s.cancelled + s.errors) return false;
  return previewKinds.every(kind => {
    const p = value.kinds[kind];
    if (!exact(p, [...previewCounters, 'visibleTiming']) || !previewCounters.every(key => count(p[key]))
      || p.matchedVisible > Math.min(p.started, p.visible) || p.unmatchedOutcomes > p.visible + p.cancelled + p.errors) return false;
    const t = p.visibleTiming;
    return exact(t, ['samples', 'p50', 'p95']) && t.samples === p.matchedVisible
      && (t.samples === 0 ? t.p50 === null && t.p95 === null : duration(t.p50) && duration(t.p95) && t.p50 <= t.p95);
  });
}
export function validWorkspaceReport(value) {
  if (!(exact(value, ['trackingSince', 'features']) || exact(value, ['trackingSince', 'features', 'interactions'])) || typeof value.trackingSince !== 'string'
    || !Number.isFinite(Date.parse(value.trackingSince)) || value.trackingSince.length > 40
    || !exact(value.features, workspaceFeatures) || value.interactions != null && !validWorkspaceInteractions(value.interactions)) return false;
  for (const feature of workspaceFeatures) {
    const r = value.features[feature];
    if (!exact(r, [...counters, 'visibleTiming', 'actions']) || !counters.every(key => count(r[key]))
      || r.viewers > r.views || r.actors > r.started
      || r.visibleConfirmed > Math.min(r.started, r.clientSucceeded, r.serverConfirmed)
      || r.unobserved !== r.serverConfirmed - r.visibleConfirmed
      || r.unmatchedOutcomes > r.cancelled + r.errors + r.clientSucceeded
      // Accept exact previous schemas; unavailable actions stay absent rather
      // than turning an older contour's missing data into fabricated zeros.
      || !(exact(r.actions, workspaceActions[feature]) || feature === 'collections'
        && [4, 5, 9].some(count => exact(r.actions, workspaceActions.collections.slice(0, count))))) return false;
    for (const action of Object.values(r.actions)) {
      if (!exact(action, actionCounters) || !actionCounters.every(key => count(action[key]))
        || action.visibleConfirmed > Math.min(action.started, action.clientSucceeded, action.serverConfirmed)) return false;
    }
    if (!actionCounters.every(key => Object.values(r.actions).reduce((n, action) => n + action[key], 0) === r[key])) return false;
    const t = r.visibleTiming;
    if (!exact(t, ['samples', 'p50', 'p95']) || t.samples !== r.visibleConfirmed
      || (t.samples === 0 ? t.p50 !== null || t.p95 !== null : !duration(t.p50) || !duration(t.p95) || t.p50 > t.p95)) return false;
  }
  return true;
}
