-- Idempotent runtime ops tables used by LaunchPulse, StatementFlow outbox sharing, and DFY fulfillment.
-- Safe to re-run: CREATE TABLE IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS email_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_label TEXT NOT NULL DEFAULT 'StatementFlow',
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS dfy_fulfillment_jobs (
  order_id TEXT PRIMARY KEY,
  customer_email TEXT NOT NULL,
  target_url TEXT NOT NULL DEFAULT '',
  slug TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued_wave1',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS show_hn_prospects (
  domain TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL,
  hn_url TEXT NOT NULL DEFAULT '',
  hn_author TEXT NOT NULL DEFAULT '',
  founder_email TEXT NOT NULL DEFAULT '',
  aeo_score INTEGER NOT NULL DEFAULT 60,
  has_llms_txt INTEGER NOT NULL DEFAULT 0,
  leaks_summary TEXT NOT NULL DEFAULT '',
  audit_url TEXT NOT NULL DEFAULT '',
  outreach_status TEXT NOT NULL DEFAULT 'queued',
  discovered_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS checkout_intents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  work_email TEXT NOT NULL,
  target_url TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT 'blitz',
  country TEXT NOT NULL DEFAULT 'XX',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS creem_sku_overrides (
  app_key TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  product_id TEXT NOT NULL,
  price_usd INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (app_key, plan_key)
);
