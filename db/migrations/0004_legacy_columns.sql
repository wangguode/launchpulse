-- Existing D1 databases may already have these columns.
-- SQLite ADD COLUMN is not idempotent, so the Worker still applies the same ALTERs
-- inside try/catch. Fresh installs get the columns from db/schema.sql.
-- Apply these statements only when the column is missing:
--   ALTER TABLE customers_orders ADD COLUMN email_sent INTEGER NOT NULL DEFAULT 0;
--   ALTER TABLE customers_orders ADD COLUMN claimed_at TEXT NOT NULL DEFAULT '';
--   ALTER TABLE show_hn_prospects ADD COLUMN buyer_threads_json TEXT NOT NULL DEFAULT '[]';

SELECT 1;
