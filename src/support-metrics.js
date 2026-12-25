// Operator-only cohort by the date of the first request. No identifiers leave
// the database. A subsequent clarification is not counted as a second ticket.
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';
import { siteRecipient } from './support-desk.js';
import { config } from './config.js';

const has = (db,name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
export function supportResponseReport(db,{ from=0,to=Date.now()+1 }={}) {
  if (config.testContour || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to<=from) return null;
  const since=db.prepare('SELECT started_at FROM support_control WHERE id=1').get()?.started_at;
  if (!since || to<=since) return null;
  const start=Math.max(since,from);
  const fields=`COUNT(*) cases,
    COUNT(c.first_sent_at) answered, ROUND(AVG(c.first_sent_at-c.created_at)) firstReplyAvgMs,
    COUNT(*) FILTER(WHERE c.turn>1) withFollowUp, COUNT(c.confirmed_at) customerConfirmed`;
  const report={since:new Date(since).toISOString(),from:new Date(start).toISOString(),to:new Date(to).toISOString()};
  report[config.botPlatform]=db.prepare(`SELECT ${fields} FROM support_cases c JOIN users u ON u.id=c.user_id
    WHERE c.platform=? AND c.created_at>=? AND c.created_at<? AND ${analyticsUserCondition}`)
    .get(config.botPlatform,start,to,...analyticsExcludedIds);
  if(config.botPlatform==='telegram') {
    // Include both pre- and post-payment cases. Staff, simulated and
    // unclassified accounts stay out of the web sample.
    report.site=null;
    if(has(db,'family_web_orders') && has(db,'family_web_max_orders')) {
      db.function('support_site_key',{deterministic:true},siteRecipient);
      report.site=db.prepare(`SELECT ${fields} FROM support_cases c
        JOIN family_web_orders o ON support_site_key(o.id)=c.recipient LEFT JOIN users u ON o.user_id=u.id
        LEFT JOIN family_web_max_orders m ON m.order_id=o.id
        WHERE c.platform='site' AND c.created_at>=? AND c.created_at<? AND o.mode='live'
        AND o.browser_hash NOT LIKE 'bot:%' AND CASE WHEN m.order_id IS NOT NULL THEN m.internal=0
        WHEN o.user_id IS NULL THEN o.claimed_at IS NULL ELSE (${analyticsUserCondition}) END`)
        .get(start,to,...analyticsExcludedIds);
    }
  }
  return report;
}
