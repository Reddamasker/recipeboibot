// Use the existing bounded queue and visibility predicate. A single rendered
// result can complete both a plan and a generation attempt.
(() => {
  const kinds = new Set(['prices', 'setup', 'plan', 'generate', 'swap', 'groceries', 'check', 'offer', 'recipe', 'budget', 'instructions', 'profile', 'save', 'source_mine','source_mix','source_new','lookup','market','market_empty','estimate','checkout']);
  const waiting = new Map();
  function send(flow, outcome) {
    try {
      const row = { flowId: flow.id, kind: 'family_' + flow.kind, outcome };
      if (outcome !== 'started') row.durationMs = Math.max(0, Math.min(86400000, Date.now() - flow.time));
      window.RecipeAnalytics?.event('workspace_interaction', 'other', row);
    } catch { /* The planner remains usable if analytics is unavailable. */ }
  }
  function start(kind) {
    if (!kinds.has(kind) || !globalThis.crypto?.randomUUID) return null;
    const flow = {kind, id: crypto.randomUUID(), time: Date.now(), done: false};
    send(flow, 'started');
    return flow;
  }
  function end(flow, outcome) {
    if (!flow || flow.done || !['visible', 'cancelled', 'error'].includes(outcome)) return;
    flow.done = true;
    waiting.delete(flow);
    send(flow, outcome);
  }
  function check() {
    for (const [flow, element] of waiting) {
      if (!element.isConnected || Date.now() - flow.time > 86400000) waiting.delete(flow);
      else if (window.RecipeAnalytics?.visible(element)) end(flow, 'visible');
    }
  }
  function visible(flow, element) {
    if (!flow || flow.done || !element) return;
    waiting.set(flow, element);
    requestAnimationFrame(check);
  }
  for (const event of ['scroll', 'resize', 'pageshow', 'transitionend', 'animationend', 'visibilitychange']) {
    window.addEventListener(event, check, {capture: true, passive: true});
  }
  window.FamilyMenuAnalytics = Object.freeze({start, visible, end});
})();
