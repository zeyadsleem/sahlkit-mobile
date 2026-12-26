-- Invoice example (local-first sync): clients, invoices, payments,
-- reminder claims, atomic per-user invoice numbering.
-- Money is integer minor units; percentages are basis points; quantities
-- are milli-units inside lines_json. Owner isolation (user_id) is in every
-- query and every unique constraint. `overdue` is derived, never stored.
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1, tombstone INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL, claim_token TEXT
);
CREATE INDEX IF NOT EXISTS clients_user_idx ON clients(user_id, updated_at);

CREATE TABLE IF NOT EXISTS invoice_counters (
  user_id TEXT PRIMARY KEY,
  next_number INTEGER NOT NULL DEFAULT 1,
  -- opId that last allocated a number, stamped by the same atomic upsert
  -- that increments next_number; the invoice insert in the same batch
  -- derives its number as next_number - 1 for that stamp. Gapless per
  -- user because the counter only moves inside the batch that creates
  -- the invoice (a failed batch rolls both back).
  last_claim_op TEXT
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, client_id TEXT NOT NULL,
  number INTEGER NOT NULL, local_number INTEGER,
  status TEXT NOT NULL DEFAULT 'draft',
  lines_json TEXT NOT NULL, discount_bps INTEGER NOT NULL DEFAULT 0,
  tax_bps INTEGER NOT NULL DEFAULT 0,
  subtotal_minor INTEGER NOT NULL, discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0, total_minor INTEGER NOT NULL,
  paid_minor INTEGER NOT NULL DEFAULT 0,
  due_day TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'EGP',
  last_reminded_at INTEGER,
  version INTEGER NOT NULL DEFAULT 1, tombstone INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  claim_token TEXT,
  UNIQUE(user_id, number)
);
CREATE INDEX IF NOT EXISTS invoices_user_status_idx ON invoices(user_id, status, due_day);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL, method TEXT NOT NULL DEFAULT 'cash',
  idempotency_key TEXT NOT NULL,
  -- opId that created this row; the invoice money update in the same batch
  -- fires only for that op, so a replay under a different opId can never
  -- double-apply.
  created_op TEXT NOT NULL,
  day_key TEXT NOT NULL, month_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS payments_user_month_idx ON payments(user_id, month_key);

CREATE TABLE IF NOT EXISTS reminder_claims (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'whatsapp', day_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, invoice_id, channel, day_key)
);
