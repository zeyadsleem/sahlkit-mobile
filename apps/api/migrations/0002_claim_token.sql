-- claim_token: the opId that last transitioned a booking. Lets the atomic
-- D1 batch (booking + change feed + idempotency result) prove inside SQL
-- that THIS op flipped the row before recording side effects.
ALTER TABLE bookings ADD COLUMN claim_token TEXT;
-- last_claim_op: the opId that last claimed a seat on this slot, stamped
-- by the same UPDATE that increments taken. The booking insert in the
-- same atomic batch derives confirmed/rejected from this stamp (SQLite
-- has no data-modifying CTEs, and batch statements cannot see results).
ALTER TABLE slots ADD COLUMN last_claim_op TEXT;
