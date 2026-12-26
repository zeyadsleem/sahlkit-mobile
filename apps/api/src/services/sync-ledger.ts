import type { SyncOp, SyncOpResult } from "@sahlkit/contract";
import type { ServerDb, SqlStatement } from "../domain/ports";

/**
 * Shared idempotency ledger for every sync op (bookings, clients,
 * invoices, payments, reminders): the opId is claimed in applied_ops
 * BEFORE acting; a replay returns the original result; an in-flight
 * duplicate gets `conflict` (client requeues with capped backoff); a
 * claim whose owner crashed (result NULL after STALE_CLAIM_MS) is taken
 * over safely because every apply path is guarded inside SQL.
 */

/** A claimed-but-unfinished op older than this is presumed crashed. */
export const STALE_CLAIM_MS = 60_000;

export async function finishOp(
  db: ServerDb,
  opId: string,
  result: SyncOpResult,
): Promise<SyncOpResult> {
  await db.run("UPDATE applied_ops SET result_json = ? WHERE op_id = ?", [
    JSON.stringify(result),
    opId,
  ]);
  return result;
}

/** Read back the result the atomic batch stored; null if it did not apply. */
export async function storedResult(
  db: ServerDb,
  opId: string,
): Promise<SyncOpResult | null> {
  const row = await db.get<{ result_json: string | null }>(
    "SELECT result_json FROM applied_ops WHERE op_id = ?",
    [opId],
  );
  return row?.result_json
    ? (JSON.parse(row.result_json) as SyncOpResult)
    : null;
}

/**
 * Run the atomic batch. On failure the claim row is released (only while
 * still unfinished) so the client's retry starts clean instead of seeing
 * a phantom in-flight op.
 */
export async function runBatch(
  db: ServerDb,
  opId: string,
  statements: readonly SqlStatement[],
): Promise<void> {
  try {
    await db.batch(statements);
  } catch (err) {
    await db
      .run(
        "DELETE FROM applied_ops WHERE op_id = ? AND result_json IS NULL",
        [opId],
      )
      .catch(() => undefined);
    throw err;
  }
}

/** Claim the idempotency key. Returns a replay/conflict result if taken. */
export async function claimOp(
  db: ServerDb,
  userId: string,
  op: SyncOp,
  now: number,
): Promise<SyncOpResult | null> {
  const claimed = await db.run(
    `INSERT INTO applied_ops (op_id, user_id, result_json, created_at)
     VALUES (?, ?, NULL, ?) ON CONFLICT(op_id) DO NOTHING`,
    [op.opId, userId, now],
  );
  if (claimed.changes === 1) return null;
  const existing = await db.get<{
    user_id: string;
    result_json: string | null;
    created_at: number;
  }>("SELECT user_id, result_json, created_at FROM applied_ops WHERE op_id = ?", [
    op.opId,
  ]);
  if (
    existing &&
    existing.user_id === userId &&
    existing.result_json === null &&
    existing.created_at < now - STALE_CLAIM_MS
  ) {
    // Crashed owner: take the claim over. Re-applying is safe — every
    // guard (capacity, money, numbering, claim_token) is inside the SQL,
    // so a partially applied op cannot double-apply.
    const taken = await db.run(
      `UPDATE applied_ops SET created_at = ?
       WHERE op_id = ? AND user_id = ? AND result_json IS NULL AND created_at < ?`,
      [now, op.opId, userId, now - STALE_CLAIM_MS],
    );
    if (taken.changes === 1) return null;
  }
  if (!existing || existing.user_id !== userId || existing.result_json === null) {
    // In flight (or another user's key): client requeues with backoff.
    return {
      opId: op.opId,
      entityId: op.entityId,
      outcome: "conflict",
      status: "pending",
      version: op.baseVersion,
      serverSeq: 0,
    };
  }
  const original = JSON.parse(existing.result_json) as SyncOpResult;
  return { ...original, outcome: "duplicate" };
}
