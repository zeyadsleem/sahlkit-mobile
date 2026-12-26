-- SahlKit Mobile initial schema (Better Auth + booking example + sync).
CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0, image TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  ip_address TEXT, user_agent TEXT,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  access_token TEXT, refresh_token TEXT, id_token TEXT,
  access_token_expires_at INTEGER, refresh_token_expires_at INTEGER,
  scope TEXT, password TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS verification (
  id TEXT PRIMARY KEY, identifier TEXT NOT NULL, value TEXT NOT NULL,
  expires_at INTEGER NOT NULL, created_at INTEGER, updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS slots (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, starts_at INTEGER NOT NULL,
  capacity INTEGER NOT NULL, taken INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY, slot_id TEXT NOT NULL, user_id TEXT NOT NULL,
  title TEXT NOT NULL, status TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, tombstone INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bookings_user_idx ON bookings(user_id, status);
CREATE TABLE IF NOT EXISTS applied_ops (
  op_id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  result_json TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL,
  entity_id TEXT NOT NULL, payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS changes_user_seq_idx ON changes(user_id, seq);
CREATE TABLE IF NOT EXISTS push_tokens (
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  platform TEXT NOT NULL, updated_at INTEGER NOT NULL
);

-- Demo seed (declared demo data — delete before production use).
INSERT OR IGNORE INTO slots (id, title, starts_at, capacity, taken) VALUES
  ('slot_demo_morning', 'حصة صباحية — Demo morning session', 1893456000000, 2, 0),
  ('slot_demo_evening', 'حصة مسائية — Demo evening session', 1893484800000, 10, 0);
