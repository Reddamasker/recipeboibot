// The anonymous site and authenticated bot tables stay separate. Never expose
// the click, visit, account or order key, including to the protected dashboard.
import { familyAdsVersion } from './family-web/direct.mjs';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';

export function familyAdReport(db, at = new Date().toISOString()) {
  const started = db.prepare("SELECT value FROM product_analytics_metadata WHERE key='family_web_attribution_since'").get()?.value;
  if (!started || at < started) return null;
  const since = new Date(Math.max(Date.parse(started), Date.parse(at) - 30 * 86400000)).toISOString();
  // Aggregate each side before joining. Two valid orders in a single tab
  // should count as two payments but never multiply a quiz or calculation.
  const rows = db.prepare(`
    WITH visits AS MATERIALIZED (
      SELECT visit,campaign_id,ad_id,created_at FROM family_web_attribution
      WHERE consent_version=? AND created_at BETWEEN ? AND ?
    ), actions AS (
      SELECT e.visit, MAX(e.action='quiz') AS quiz,MAX(e.action='calculated') AS calculated,
        MAX(e.action='checkout') AS checkout,MAX(e.action='error') AS errors
      FROM visits v JOIN family_web_events e ON v.visit=e.visit
      WHERE e.mode='live' AND e.created_at BETWEEN ? AND ? GROUP BY e.visit
    ), orders AS (
      SELECT a.visit,COUNT(*) AS orders_count,
        SUM(CASE WHEN o.paid_at BETWEEN o.created_at AND ? THEN 1 ELSE 0 END) AS paid,
        SUM(CASE WHEN o.paid_at BETWEEN o.created_at AND ? AND o.claimed_at BETWEEN o.paid_at AND ? THEN 1 ELSE 0 END) AS claimed,
        SUM(CASE WHEN o.paid_at BETWEEN o.created_at AND ? THEN o.amount_kopeks ELSE 0 END) AS kopeks
      FROM visits v JOIN family_order_attribution a ON v.visit=a.visit
      JOIN family_web_orders o ON o.id=a.order_id
      LEFT JOIN family_web_max_orders m ON m.order_id=o.id
      LEFT JOIN users u ON u.id=o.user_id
      WHERE o.mode='live' AND o.created_at BETWEEN v.created_at AND ?
        AND ((o.user_id IS NULL AND o.claimed_at IS NULL) OR (${analyticsUserCondition})
          OR (m.owner_hash IS NOT NULL AND m.internal=0))
      GROUP BY a.visit
    )
    SELECT v.campaign_id AS campaign, v.ad_id AS ad, COUNT(*) AS visits,
      TOTAL(e.quiz) AS quiz, TOTAL(e.calculated) AS calculated, TOTAL(e.checkout) AS checkout,
      TOTAL(e.errors) AS errors, TOTAL(o.orders_count) AS orders, TOTAL(o.paid) AS paid,
      TOTAL(o.claimed) AS claimed,TOTAL(o.kopeks) AS kopeks
    FROM visits v LEFT JOIN actions e USING (visit) LEFT JOIN orders o USING (visit)
    GROUP BY v.campaign_id,v.ad_id ORDER BY paid DESC,visits DESC,campaign,ad LIMIT 101
  `).all(familyAdsVersion,since,at,since,at,at,at,at,at,at,...analyticsExcludedIds);
  return { since, truncated: rows.length > 100, rows: rows.slice(0,100) };
}
