import { db } from './db.js';
import { config } from './config.js';
import { analyticsExcludedIds, analyticsUserCondition } from './analytics-exclusions.js';

// Keep in sync with deploy/metrika-starts/starts.py. Attribution is immutable
// and comes from signed initData. A failed boot or a reserved link alone is
// not a successful entry. A later chat can be a visit but never another first.
export function productEntryReader() {
  const boot = `SELECT MIN(e.created_at) FROM product_events e WHERE e.user_id=u.id
    AND e.event='operation_finished' AND e.step='boot'
    AND json_extract(e.detail_json,'$.status') BETWEEN 200 AND 299`;
  const query = db.prepare(`WITH chats AS (
      SELECT user_id,started_at,is_returning FROM tagged_bot_starts
        WHERE click_token=:token AND campaign=:campaign AND started_at BETWEEN :at AND :now
      UNION SELECT user_id,started_at,is_returning FROM acquisition_starts
        WHERE click_token=:token AND campaign=:campaign AND started_at BETWEEN :at AND :now
    ), entries AS (
      SELECT c.user_id,c.started_at,
        c.is_returning=0 AND COALESCE((${boot}),c.started_at)>=c.started_at AS is_first
      FROM chats c JOIN users u ON u.id=c.user_id
      UNION ALL
      SELECT a.user_id,(${boot}) AS started_at,1 AS is_first
      FROM user_ad_attributions a JOIN users u ON u.id=a.user_id
      WHERE a.click_token=:token AND a.campaign=:campaign AND a.platform=:platform
        AND a.entry_kind='app_entry' AND u.created_at BETWEEN :at AND a.bound_at
        AND (${boot}) BETWEEN a.bound_at AND :now
        AND NOT EXISTS (SELECT 1 FROM acquisition_starts s WHERE s.user_id=u.id AND s.started_at<=(${boot}))
    )
    SELECT f.*, CASE WHEN ${analyticsUserCondition} THEN 0 ELSE 1 END AS internal
    FROM entries f JOIN users u ON u.id=f.user_id ORDER BY f.started_at,f.user_id`);
  return ({token,campaign,at},now) => query.all({token,campaign,at,now,platform:config.botPlatform},...analyticsExcludedIds);
}
