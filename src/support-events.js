// Server-side actions. A callback is not a Mini App view and a sent week is
// not an acknowledgement that the customer opened the paid calendar.
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';

const actions = ['open','submit','saved','repeat','error','status','week_request','week_sent','week_denied','week_error'];
const resolved = new Set(['saved','repeat','error','week_sent','week_denied','week_error']);
const iso = value => new Date(value).toISOString();
const has = (db,table) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);

export function setupSupportEvents(db, now=Date.now()) {
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS support_events_since (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), since_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS support_events (
        operation TEXT NOT NULL, action TEXT NOT NULL, channel TEXT NOT NULL,
        order_id TEXT, created_at TEXT NOT NULL, elapsed_ms INTEGER, PRIMARY KEY(operation,action));
      CREATE INDEX IF NOT EXISTS support_events_time ON support_events(created_at);
      CREATE INDEX IF NOT EXISTS support_events_order ON support_events(order_id);`);
    db.prepare('INSERT OR IGNORE INTO support_events_since VALUES(1,?)').run(iso(now));
  } catch { /* Analytics must not prevent bot startup or a request for help. */ }
}

export function supportAction(db, {senderId, orderId, requestKey}, action, started=Date.now()) {
  try {
    const channel = orderId ? 'site' : config.botPlatform;
    if (config.testContour || !actions.includes(action) || !requestKey ||
        (!orderId && (!senderId || analyticsExcludedIds.includes(String(senderId)) || String(senderId).startsWith('private-test:')))) return;
    const now=Date.now();
    const operation=createHash('sha256').update(JSON.stringify(['support',channel,orderId||String(senderId),requestKey])).digest('hex');
    // Bind site events only to an authenticated order. Exclude staff accounts
    // again when reporting, as the owner may bind the order after this action.
    db.prepare(`INSERT OR IGNORE INTO support_events(operation,action,channel,order_id,created_at,elapsed_ms)
      SELECT ?,?,?,?,?,? WHERE (? IS NULL OR (SELECT COUNT(*) FROM support_events WHERE order_id=?)<200)
        AND (?<>'repeat' OR NOT EXISTS(SELECT 1 FROM support_events WHERE operation=? AND action='saved'))`)
      .run(operation,action,channel,orderId||null,iso(now),resolved.has(action)?Math.min(86400000,Math.max(0,now-started)):null,
        orderId||null,orderId||null,action,operation);
  } catch { /* No user text, IDs, keys or event payloads in logs. */ }
}

export function supportStats(db, from=0, to=Date.now()+1) {
  try {
    if (config.testContour || !has(db,'support_events_since')) return null;
    const since=db.prepare('SELECT since_at FROM support_events_since WHERE singleton=1').get()?.since_at;
    if(!since || iso(to)<=since) return null;
    const site=has(db,'family_web_orders') && has(db,'family_web_max_orders') && config.botPlatform==='telegram';
    const channels=Object.fromEntries([config.botPlatform,...(site?['site']:[])].map(channel=>
      [channel,{...Object.fromEntries(actions.map(action=>[action,0])),avgMs:null}]));
    const joins=site?`LEFT JOIN family_web_orders o ON o.id=e.order_id
      LEFT JOIN family_web_max_orders m ON m.order_id=o.id LEFT JOIN users u ON u.id=o.user_id`:'';
    const visible=site?`OR (o.mode='live' AND o.browser_hash NOT LIKE 'bot:%' AND
      ((o.user_id IS NULL AND o.claimed_at IS NULL) OR (${analyticsUserCondition}) OR (m.owner_hash IS NOT NULL AND m.internal=0)))`:'';
    const rows=db.prepare(`SELECT e.channel,e.action,COUNT(*) n,SUM(e.elapsed_ms) elapsed,COUNT(e.elapsed_ms) measured
      FROM support_events e ${joins} WHERE e.created_at>=? AND e.created_at<? AND (e.order_id IS NULL ${visible})
      GROUP BY e.channel,e.action`).all(iso(from),iso(to),...(site?analyticsExcludedIds:[]));
    for (const [channel,data] of Object.entries(channels)) {
      let total=0, measured=0;
      for(const row of rows) if(row.channel===channel && actions.includes(row.action)){
        data[row.action]=row.n;
        total+=row.elapsed||0;
        measured+=row.measured;
      }
      if(measured) data.avgMs=Math.round(total/measured);
    }
    return {since,channels};
  } catch { return null; }
}
