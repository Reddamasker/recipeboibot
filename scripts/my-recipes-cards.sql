-- Read-only. Count visits once per row, including when several recipes were chosen.
-- Optional :campaign, :since and :until (UTC ISO, exclusive upper bound).
-- Only compare complete 24-hour windows. Confirmations are receipts on the origin.
WITH visits AS (
  SELECT l.id, j.session_id, l.opened_at,
         strftime('%Y-%m-%dT%H:%M:%fZ', l.opened_at, '+1 day') AS deadline
  FROM landing_visits AS l JOIN catalog_journey_visits AS j ON j.flow_id = l.id
  WHERE j.internal = 0 AND j.local_origin = 1
    AND (:campaign IS NULL OR l.campaign = :campaign)
    AND (:since IS NULL OR l.opened_at >= :since)
    AND (:until IS NULL OR l.opened_at < :until)
    AND l.opened_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')
), stages AS (
  SELECT v.id, json_extract(e.detail_json,'$.platform') AS platform, e.event, e.duration_ms
  FROM visits AS v JOIN product_events AS e ON e.flow_id = v.id AND e.subject = 'v:' || v.session_id
  WHERE e.step = 'catalog' AND e.created_at < v.deadline AND e.event IN (
    'catalog_save_intent', 'catalog_platform_selected', 'catalog_handoff_ready', 'catalog_handoff_error')
  UNION ALL
  SELECT v.id, o.platform, o.event, o.duration_ms
  FROM visits AS v JOIN catalog_journey_outcomes AS o ON o.flow_id = v.id
  WHERE o.created_at < v.deadline
), channels(name) AS (VALUES ('all'), ('telegram'), ('max'))
SELECT c.name AS platform,
  CASE WHEN c.name = 'all' THEN count(DISTINCT id) FILTER (WHERE event = 'catalog_save_intent') END AS card_opened,
  count(DISTINCT id) FILTER (WHERE event = 'catalog_platform_selected') AS selected,
  count(DISTINCT id) FILTER (WHERE event = 'catalog_handoff_ready') AS link_ready,
  count(DISTINCT id) FILTER (WHERE event = 'catalog_handoff_error') AS link_error,
  round(avg(duration_ms) FILTER (WHERE event = 'catalog_handoff_ready')) AS mean_link_ms,
  count(DISTINCT id) FILTER (WHERE event = 'catalog_bot_started') AS starts_confirmed,
  count(DISTINCT id) FILTER (WHERE event = 'catalog_recipe_saved') AS saves_confirmed,
  count(DISTINCT id) FILTER (WHERE event = 'catalog_save_failed') AS failures_confirmed
FROM channels AS c JOIN stages AS s ON c.name = 'all' OR c.name = s.platform
GROUP BY c.name;
