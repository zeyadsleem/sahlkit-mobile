-- Rate limits (auth + RPC), durable in D1 — never per-isolate memory.
-- rate_limit: Better Auth database storage (storage: "database" in
-- adapters/auth.ts); the adapter owns the shape (key/count/last_request,
-- last_request in epoch ms) and prunes expired rows itself.
CREATE TABLE IF NOT EXISTS rate_limit (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  count INTEGER NOT NULL,
  last_request INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limit_last_request_idx ON rate_limit(last_request);

-- rpc_rate_limits: fixed-window counters for /rpc/* (adapters/http.ts).
-- One row per (bucket, identity, window); the increment is a single
-- atomic upsert ... RETURNING, so parallel requests cannot both slip
-- under the limit. Old windows are pruned opportunistically.
CREATE TABLE IF NOT EXISTS rpc_rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rpc_rate_limits_window_idx ON rpc_rate_limits(window_start);
