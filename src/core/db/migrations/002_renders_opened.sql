-- When a render's image was last opened; gc drops renders nobody opened for 30 days, and under disk pressure the least recently opened first.
ALTER TABLE renders ADD COLUMN openedAt INTEGER NOT NULL DEFAULT 0;
UPDATE renders SET openedAt = CAST(strftime('%s', 'now') AS INTEGER);
