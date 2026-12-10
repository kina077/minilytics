-- The hourly cron deletes bot_hits by hour; without this the primary key (site_id first) can't serve it and each
-- delete scanned the whole table (~48K rows, 48 times a day = most of the D1 daily read cap by 12-09).
CREATE INDEX IF NOT EXISTS bot_hits_hour ON bot_hits (hour);
