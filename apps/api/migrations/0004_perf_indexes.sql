-- Performance indexes (speed-engineer gate, docs/performance.md):
-- SQLite does not index foreign keys automatically, and the owner
-- column (user_id) must lead an index on every app table.
CREATE INDEX IF NOT EXISTS session_user_idx ON session(user_id);
CREATE INDEX IF NOT EXISTS account_user_idx ON account(user_id);
CREATE INDEX IF NOT EXISTS applied_ops_user_idx ON applied_ops(user_id, created_at);
CREATE INDEX IF NOT EXISTS push_tokens_user_idx ON push_tokens(user_id);
CREATE INDEX IF NOT EXISTS bookings_slot_idx ON bookings(slot_id, status);
CREATE INDEX IF NOT EXISTS invoices_client_idx ON invoices(user_id, client_id);
CREATE INDEX IF NOT EXISTS payments_invoice_idx ON payments(user_id, invoice_id, created_at);
