-- Relief / Plan D Creem $19 DIY kit orders. Runtime checkout still uses CREATE TABLE IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS d_orders (
  order_id TEXT PRIMARY KEY,
  checkout_id TEXT NOT NULL,
  customer_email TEXT NOT NULL DEFAULT '',
  state_code TEXT NOT NULL DEFAULT 'CA',
  amount_usd INTEGER NOT NULL DEFAULT 19,
  status TEXT NOT NULL DEFAULT 'paid',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
