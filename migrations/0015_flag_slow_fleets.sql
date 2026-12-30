-- Flag the past visits of slow proxy fleets with the third rule of flagBotBursts (src/worker/bots.ts), in fixed 3-hour slots.
-- Like the cron, it leaves out the last 10 minutes: those visits may still send their first ping.
-- On 2026-12-30 this matched only the /login fleet that started that morning (older matches were already flagged).
UPDATE sessions SET bot = 1
WHERE bot = 0 AND started_at < (unixepoch() - 600) * 1000 AND pageviews <= 1 AND duration = 0 AND goals = 0 AND referrer IS NULL AND utm_source IS NULL AND ref IS NULL
  AND (site_id, COALESCE(entry_page, ''), COALESCE(os, ''), COALESCE(browser, ''), started_at / 10800000) IN (
    SELECT site_id, COALESCE(entry_page, ''), COALESCE(os, ''), COALESCE(browser, ''), started_at / 10800000
    FROM sessions WHERE pageviews <= 1 AND duration = 0 AND goals = 0 AND referrer IS NULL AND utm_source IS NULL AND ref IS NULL
    GROUP BY 1, 2, 3, 4, 5 HAVING COUNT(*) >= 10 AND COUNT(DISTINCT country) >= 4
  );
