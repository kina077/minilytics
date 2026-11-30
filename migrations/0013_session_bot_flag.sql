-- Visits from bot bursts (a proxy fleet with a normal Chrome user agent) are flagged so "Exclude bots" can hide them.
ALTER TABLE sessions ADD COLUMN bot INTEGER NOT NULL DEFAULT 0;

-- Flag past bursts with the same rule the hourly cron uses (flagBotBursts in src/worker/bots.ts).
UPDATE sessions SET bot = 1
WHERE pageviews <= 1 AND duration = 0 AND goals = 0
  AND (site_id, COALESCE(entry_page, ''), COALESCE(os, ''), COALESCE(browser, ''), started_at / 1800000) IN (
    SELECT site_id, COALESCE(entry_page, ''), COALESCE(os, ''), COALESCE(browser, ''), started_at / 1800000
    FROM sessions WHERE pageviews <= 1 AND duration = 0 AND goals = 0
    GROUP BY 1, 2, 3, 4, 5 HAVING COUNT(*) >= 10
  );
