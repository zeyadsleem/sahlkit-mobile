import type {
  Change,
  Slot,
  SyncOp,
  SyncOpResult,
} from "@sahlkit/contract";
import type { ServerDb, SqlStatement } from "../domain/ports";
import {
  applyClientUpsert,
  applyInvoiceCreate,
  applyInvoicePay,
  applyInvoiceRemind,
  applyInvoiceSend,
} from "./invoice-service";
import { claimOp, finishOp, runBatch, storedResult } from "./sync-ledger";

export { STALE_CLAIM_MS } from "./sync-ledger";

export type { ServerDb };

/**
 * Domain service: pure sync/booking logic over a minimal async SQL surface.
 * Production backs it with D1; tests back it with node:sqlite and fire
 * truly interleaved concurrent calls at it.
 *
 * Concurrency + atomicity rules enforced here (see AGENTS.md):
 * - Never read-then-write for capacity/status: the guard is inside the
 *   single UPDATE statement and side effects happen only for the winner.
 * - Every multi-write op is ONE atomic batch (D1 db.batch / SQL
 *   transaction): booking row + seat counter + change-feed entry +
 *   idempotency result commit together or not at all. Cross-statement
 *   values are derived inside SQL via claim_token guards and json_object,
 *   never by reading a result in JS and writing it back.
 * - Idempotency: the opId is claimed in applied_ops BEFORE acting; a replay
 *   returns the original result, an in-flight duplicate gets `conflict`
 *   (client requeues with capped backoff). A claim whose owner crashed
 *   before finishing (result still NULL after STALE_CLAIM_MS) is taken
 *   over safely: re-applying is guarded by the same SQL claims, so no
 *   seat is ever claimed twice.
 * - Money/booking conflicts are conditional claims — never last-write-wins.
 */

interface BookingRow {
  id: string;
  slot_id: string;
  user_id: string;
  title: string;
  status: "confirmed" | "rejected" | "cancelled";
  version: number;
  tombstone: number;
  updated_at: number;
}

/**
 * Change-feed insert, guarded by claim_token so it only records when THIS
 * op transitioned the booking. Payload is built in SQL from the row itself.
 */
function changeStatement(entityId: string, opId: string): SqlStatement {
  return {
    sql: `INSERT INTO changes (user_id, entity_id, payload_json)
          SELECT user_id, id, json_object(
            'entity', 'booking', 'entityId', id, 'slotId', slot_id,
            'title', title, 'status', status, 'version', version,
            'tombstone', json(CASE WHEN tombstone = 1 THEN 'true' ELSE 'false' END),
            'updatedAt', updated_at)
          FROM bookings WHERE id = ? AND claim_token = ?`,
    params: [entityId, opId],
  };
}

/**
 * Idempotency-result write, guarded by claim_token, deriving outcome /
 * status / version / serverSeq from the rows the same batch just wrote.
 * `outcomeSql` is a SQL expression; its params come right after entityId.
 */
function finishStatement(
  op: SyncOp,
  userId: string,
  outcomeSql: string,
  outcomeParams: readonly unknown[] = [],
): SqlStatement {
  return {
    sql: `UPDATE applied_ops SET result_json = json_object(
            'opId', ?, 'entityId', ?,
            'outcome', ${outcomeSql},
            'status', (SELECT status FROM bookings WHERE id = ? AND claim_token = ?),
            'version', (SELECT version FROM bookings WHERE id = ? AND claim_token = ?),
            'serverSeq', COALESCE(
              (SELECT MAX(seq) FROM changes WHERE entity_id = ? AND user_id = ?), 0))
          WHERE op_id = ?
            AND EXISTS (SELECT 1 FROM bookings WHERE id = ? AND claim_token = ?)`,
    params: [
      op.opId, op.entityId,
      ...outcomeParams,
      op.entityId, op.opId,
      op.entityId, op.opId,
      op.entityId, userId,
      op.opId,
      op.entityId, op.opId,
    ],
  };
}

async function applyCreate(
  db: ServerDb,
  userId: string,
  op: SyncOp,
  now: number,
): Promise<SyncOpResult> {
  const slotId = op.payload.slotId ?? "";
  const title = op.payload.title ?? "";

  // ONE atomic batch (a transaction: statements never interleave with
  // another batch, so the stamp derivation below is exact):
  // 1) capacity claim: increment + stamp last_claim_op in ONE statement,
  //    guarded by taken < capacity AND the entity not existing yet, so a
  //    duplicate entity can never leak a seat;
  // 2) booking insert deriving confirmed/rejected from the stamp;
  // 3) change-feed entry (only if this op inserted the row);
  // 4) idempotency result (same guard).
  await runBatch(db, op.opId, [
    {
      sql: `UPDATE slots SET taken = taken + 1, last_claim_op = ?
            WHERE id = ? AND taken < capacity
              AND NOT EXISTS (SELECT 1 FROM bookings WHERE id = ?)`,
      params: [op.opId, slotId, op.entityId],
    },
    {
      sql: `INSERT INTO bookings
              (id, slot_id, user_id, title, status, version, tombstone, updated_at, claim_token)
            SELECT ?, ?, ?, ?,
                   CASE WHEN EXISTS (
                     SELECT 1 FROM slots WHERE id = ? AND last_claim_op = ?)
                        THEN 'confirmed' ELSE 'rejected' END,
                   1, 0, ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM bookings WHERE id = ?)`,
      params: [
        op.entityId, slotId, userId, title,
        slotId, op.opId,
        now, op.opId,
        op.entityId,
      ],
    },
    changeStatement(op.entityId, op.opId),
    finishStatement(
      op,
      userId,
      `CASE WHEN (SELECT status FROM bookings WHERE id = ? AND claim_token = ?) = 'confirmed'
            THEN 'applied' ELSE 'rejected' END`,
      [op.entityId, op.opId],
    ),
  ]);

  const stored = await storedResult(db, op.opId);
  if (stored) return stored;

  // Entity id already existed under a different op (claim_token differs):
  // no seat was taken (guard above); report the existing state.
  const existing = await db.get<BookingRow>(
    "SELECT * FROM bookings WHERE id = ? AND user_id = ?",
    [op.entityId, userId],
  );
  return finishOp(db, op.opId, {
    opId: op.opId,
    entityId: op.entityId,
    outcome: "conflict",
    status: existing?.status ?? "rejected",
    version: existing?.version ?? 0,
    serverSeq: 0,
  });
}

async function applyCancel(
  db: ServerDb,
  userId: string,
  op: SyncOp,
  now: number,
): Promise<SyncOpResult> {
  // ONE atomic batch. Conditional transition: only the request that flips
  // confirmed->cancelled (stamping claim_token) frees the seat, records
  // the change, and stores the result. version >= baseVersion also accepts
  // a cancel queued before the create confirmation reached the client
  // (baseVersion 0); versions only increase and status never returns to
  // confirmed, so no ABA.
  await runBatch(db, op.opId, [
    {
      sql: `UPDATE bookings
            SET status = 'cancelled', tombstone = 1, version = version + 1,
                updated_at = ?, claim_token = ?
            WHERE id = ? AND user_id = ? AND status = 'confirmed' AND version >= ?`,
      params: [now, op.opId, op.entityId, userId, op.baseVersion],
    },
    {
      sql: `UPDATE slots SET taken = taken - 1
            WHERE taken > 0 AND id = (
              SELECT slot_id FROM bookings WHERE id = ? AND claim_token = ?)`,
      params: [op.entityId, op.opId],
    },
    changeStatement(op.entityId, op.opId),
    finishStatement(op, userId, `'applied'`),
  ]);

  const stored = await storedResult(db, op.opId);
  if (stored) return stored;

  const existing = await db.get<BookingRow>(
    "SELECT * FROM bookings WHERE id = ? AND user_id = ?",
    [op.entityId, userId],
  );
  if (!existing) {
    // Unknown or another user's booking: fail closed, reveal nothing.
    return finishOp(db, op.opId, {
      opId: op.opId,
      entityId: op.entityId,
      outcome: "rejected",
      status: "cancelled",
      version: op.baseVersion,
      serverSeq: 0,
    });
  }
  // Already cancelled/rejected: cancelling again is a no-op success, and
  // crucially the seat is NOT freed a second time.
  return finishOp(db, op.opId, {
    opId: op.opId,
    entityId: op.entityId,
    outcome: "applied",
    status: existing.status,
    version: existing.version,
    serverSeq: 0,
  });
}

async function applyOp(
  db: ServerDb,
  userId: string,
  op: SyncOp,
  now: number,
): Promise<SyncOpResult> {
  switch (op.type) {
    case "booking.create":
      return applyCreate(db, userId, op, now);
    case "booking.cancel":
      return applyCancel(db, userId, op, now);
    case "client.upsert":
      return applyClientUpsert(db, userId, op, now);
    case "invoice.create":
      return applyInvoiceCreate(db, userId, op, now);
    case "invoice.send":
      return applyInvoiceSend(db, userId, op, now);
    case "invoice.pay":
      return applyInvoicePay(db, userId, op, now);
    case "invoice.remind":
      return applyInvoiceRemind(db, userId, op, now);
  }
}

export async function pushOps(
  db: ServerDb,
  userId: string,
  ops: readonly SyncOp[],
  now = Date.now(),
): Promise<SyncOpResult[]> {
  const results: SyncOpResult[] = [];
  for (const op of ops) {
    const replay = await claimOp(db, userId, op, now);
    if (replay) {
      results.push(replay);
      continue;
    }
    results.push(await applyOp(db, userId, op, now));
  }
  return results;
}

export async function pullChanges(
  db: ServerDb,
  userId: string,
  sinceSeq: number,
): Promise<{ changes: Change[]; latestSeq: number }> {
  const rows = await db.all<{ seq: number; payload_json: string }>(
    `SELECT seq, payload_json FROM changes
     WHERE user_id = ? AND seq > ? ORDER BY seq ASC LIMIT 500`,
    [userId, sinceSeq],
  );
  const changes = rows.map((r) => ({
    ...(JSON.parse(r.payload_json) as Omit<Change, "serverSeq">),
    serverSeq: r.seq,
  }));
  return {
    changes,
    latestSeq: changes.length > 0 ? changes[changes.length - 1]!.serverSeq : sinceSeq,
  };
}

export async function listSlots(db: ServerDb): Promise<Slot[]> {
  const rows = await db.all<{
    id: string;
    title: string;
    starts_at: number;
    capacity: number;
    taken: number;
  }>("SELECT * FROM slots ORDER BY starts_at ASC LIMIT 500");
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    startsAt: r.starts_at,
    capacity: r.capacity,
    taken: r.taken,
  }));
}

export async function createSlot(
  db: ServerDb,
  input: { id: string; title: string; startsAt: number; capacity: number },
): Promise<Slot> {
  await db.run(
    "INSERT INTO slots (id, title, starts_at, capacity, taken) VALUES (?, ?, ?, ?, 0)",
    [input.id, input.title, input.startsAt, input.capacity],
  );
  return { ...input, taken: 0 };
}

export async function registerPushToken(
  db: ServerDb,
  userId: string,
  token: string,
  platform: string,
  now = Date.now(),
): Promise<void> {
  await db.run(
    `INSERT INTO push_tokens (token, user_id, platform, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id,
       platform = excluded.platform, updated_at = excluded.updated_at`,
    [token, userId, platform, now],
  );
}

/** Sign-out cleanup: remove only the caller's own token row. */
export async function unregisterPushToken(
  db: ServerDb,
  userId: string,
  token: string,
): Promise<void> {
  await db.run("DELETE FROM push_tokens WHERE token = ? AND user_id = ?", [
    token,
    userId,
  ]);
}
