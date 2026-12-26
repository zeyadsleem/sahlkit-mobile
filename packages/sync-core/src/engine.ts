import type { Change, Slot, SyncOp, SyncOpResult } from "@sahlkit/contract";
import { normalizeArabicSearch } from "@sahlkit/core";
import { createInboxLocal } from "./inbox";
import { createInvoicesLocal } from "./invoices";
import { INVOICE_DDL, LOCAL_DDL } from "./schema";

/**
 * Minimal synchronous SQL surface. On device it is backed by expo-sqlite's
 * sync API; in tests by node:sqlite. All guards live inside single SQL
 * statements — never read-then-write for a scarce resource or invariant.
 */
export interface SqlDb {
  run(sql: string, params?: readonly unknown[]): { changes: number };
  get<T>(sql: string, params?: readonly unknown[]): T | undefined;
  all<T>(sql: string, params?: readonly unknown[]): T[];
  transaction<T>(fn: () => T): T;
}

export interface LocalBooking {
  id: string;
  /** Account that owns this row on this device (user id or "local"). */
  ownerId: string;
  slotId: string;
  title: string;
  status: "pending" | "confirmed" | "rejected" | "cancelled";
  version: number;
  tombstone: boolean;
  serverSeq: number;
  updatedAt: number;
}

/**
 * Attempts after which backoff stops growing (it does NOT kill the op).
 * Transient failures — offline, server down, 5xx, conflict-in-flight —
 * never move an op to a terminal state: it stays pending with capped
 * backoff, surfaces its last error in the UI, and can be retried manually
 * at any time (retryOutbox) or discarded explicitly (discardFailed).
 * The old behaviour (dead after 5 attempts, silently) lost user writes.
 */
export const BACKOFF_CAP_ATTEMPTS = 8;

/**
 * Account-wipe retention contract (explicit, not incidental):
 * unsynced outbox ops are NEVER deleted by an account wipe. They stay in
 * the previous owner's namespace (`owner_id`), stamped with
 * `retained_at`/`retain_until` = wipe time + OUTBOX_RETENTION_MS,
 * invisible + unclaimable by every other owner, and restored (stamps
 * cleared) when the same owner signs back in before the deadline. Only
 * `purgeExpiredRetainedOutbox` after the deadline — or a server verdict /
 * explicit user discard — removes an unsynced op. Entity rows referenced
 * by retained ops (and the invoice counter, so local numbering cannot
 * collide on return) are retained with them; everything else of the
 * previous owner (synced rows, inbox, prefs, pull cursor) is wiped.
 */
export const OUTBOX_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Local SQLite schema version (PRAGMA user_version). Forward-only:
 *  a database written by a NEWER app version is refused loudly instead
 *  of being silently misread by an older build (docs/RELEASE.md). */
export const LOCAL_SCHEMA_VERSION = 3;

/** Bounded exponential backoff with jitter, capped at 5 minutes. */
export function backoffMs(attempt: number, jitter = Math.random()): number {
  const capped = Math.min(Math.max(0, attempt - 1), BACKOFF_CAP_ATTEMPTS);
  const base = Math.min(300_000, 1_000 * 2 ** capped);
  return Math.round(base * (0.5 + jitter / 2));
}

let counter = 0;
/** Client-generated unique id (idempotency keys, entity ids). Not a secret. */
export function newId(prefix: string): string {
  counter = (counter + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

interface BookingRow {
  id: string;
  owner_id: string;
  slot_id: string;
  title: string;
  status: LocalBooking["status"];
  version: number;
  tombstone: number;
  server_seq: number;
  updated_at: number;
}

interface OutboxRow {
  op_id: string;
  type: SyncOp["type"];
  entity_id: string;
  base_version: number;
  payload_json: string;
  created_at: number;
}

const toBooking = (r: BookingRow): LocalBooking => ({
  id: r.id,
  ownerId: r.owner_id,
  slotId: r.slot_id,
  title: r.title,
  status: r.status,
  version: r.version,
  tombstone: r.tombstone === 1,
  serverSeq: r.server_seq,
  updatedAt: r.updated_at,
});

export function createLocalStore(db: SqlDb) {
  // Account isolation: exactly one owner is active at a time. Every read,
  // claim and write is scoped to it; other owners' rows are invisible and
  // are wiped on sign-out / account switch, except unsynced outbox ops
  // which are retained in-namespace (see OUTBOX_RETENTION_MS).
  let ownerId = "local";
  const seqKey = () => `last_server_seq:${ownerId}`;

  /** Requeue one op after a transient failure. Never terminal. */
  function requeue(opId: string, now: number, error?: string): void {
    const row = db.get<{ attempts: number }>(
      "SELECT attempts FROM outbox WHERE op_id = ?",
      [opId],
    );
    if (!row) return;
    const attempts = row.attempts + 1;
    db.run(
      `UPDATE outbox SET status = 'pending', attempts = ?,
         next_attempt_at = ?, lease_until = 0, last_error = ?
       WHERE op_id = ?`,
      [attempts, now + backoffMs(attempts), error?.slice(0, 300) ?? null, opId],
    );
  }

  const inbox = createInboxLocal(db, () => ownerId);
  const invoicesLocal = createInvoicesLocal(db, () => ownerId, inbox);

  /**
   * Money invariant, recomputed in ONE statement after every verdict,
   * pull, discard or purge that touches payments:
   *   paid_minor = server_paid_minor + SUM(pending local payments)
   * server_paid_minor is the server-accepted total (including payments
   * accepted from other devices, which have no local row); accepted
   * local rows are already inside it and are never added again;
   * rejected rows are retained for audit and counted nowhere. Status
   * follows the recomputed total both ways: an optimistic 'paid' whose
   * payment is rejected falls back to 'sent' with the true remaining.
   */
  function recomputeInvoicePaid(invoiceId: string, now?: number): void {
    db.run(
      `UPDATE invoices
       SET paid_minor = server_paid_minor + (
             SELECT COALESCE(SUM(amount_minor), 0) FROM payments
             WHERE owner_id = invoices.owner_id
               AND invoice_id = invoices.id AND status = 'pending'),
           status = CASE
             WHEN status IN ('sent', 'paid') AND total_minor > 0
               AND server_paid_minor + (
                 SELECT COALESCE(SUM(amount_minor), 0) FROM payments
                 WHERE owner_id = invoices.owner_id
                   AND invoice_id = invoices.id AND status = 'pending')
                 >= total_minor
               THEN 'paid'
             WHEN status = 'paid' THEN 'sent'
             ELSE status END,
           updated_at = COALESCE(?, updated_at)
       WHERE id = ? AND owner_id = ?`,
      [now ?? null, invoiceId, ownerId],
    );
  }

  return {
    ...inbox,
    ...invoicesLocal,
    init(): void {
      db.run(LOCAL_DDL);
      db.run(INVOICE_DDL);
      // Guarded migration for databases created before owner isolation /
      // last_error existed (CREATE TABLE IF NOT EXISTS cannot add columns).
      const added = new Set<string>();
      for (const [table, column, ddl] of [
        ["bookings", "owner_id", "ALTER TABLE bookings ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'"],
        ["outbox", "owner_id", "ALTER TABLE outbox ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'"],
        ["outbox", "last_error", "ALTER TABLE outbox ADD COLUMN last_error TEXT"],
        ["outbox", "retained_at", "ALTER TABLE outbox ADD COLUMN retained_at INTEGER"],
        ["outbox", "retain_until", "ALTER TABLE outbox ADD COLUMN retain_until INTEGER"],
        // v3: payment verdicts (pending/accepted/rejected) + the
        // server-accepted paid baseline they reconcile against.
        ["invoices", "server_paid_minor", "ALTER TABLE invoices ADD COLUMN server_paid_minor INTEGER NOT NULL DEFAULT 0"],
        ["payments", "status", "ALTER TABLE payments ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'"],
      ] as const) {
        const cols = db.all<{ name: string }>(`PRAGMA table_info(${table})`);
        if (!cols.some((c) => c.name === column)) {
          db.run(ddl);
          added.add(`${table}.${column}`);
        }
      }
      if (added.has("payments.status") || added.has("invoices.server_paid_minor")) {
        // Backfill once, preserving the displayed paid_minor exactly:
        // a legacy payment whose outbox op is gone was verdicted
        // (accepted); one still queued is pending. server_paid_minor
        // then takes whatever paid_minor the pending rows do not explain.
        db.transaction(() => {
          if (added.has("payments.status")) {
            db.run(
              `UPDATE payments SET status = 'accepted'
               WHERE NOT EXISTS (
                 SELECT 1 FROM outbox
                 WHERE outbox.op_id = payments.idempotency_key
                   AND outbox.owner_id = payments.owner_id)`,
            );
          }
          if (added.has("invoices.server_paid_minor")) {
            db.run(
              `UPDATE invoices SET server_paid_minor = MAX(0, paid_minor - (
                 SELECT COALESCE(SUM(amount_minor), 0) FROM payments
                 WHERE payments.owner_id = invoices.owner_id
                   AND payments.invoice_id = invoices.id
                   AND payments.status = 'pending'))`,
            );
          }
        });
      }
      db.run(
        "CREATE INDEX IF NOT EXISTS outbox_due_idx ON outbox(owner_id, status, next_attempt_at, created_at)",
      );
      db.run(
        "CREATE INDEX IF NOT EXISTS outbox_retained_idx ON outbox(owner_id, retain_until)",
      );
      db.run(
        "CREATE INDEX IF NOT EXISTS bookings_owner_idx ON bookings(owner_id, tombstone, updated_at)",
      );
      // After the status migration above (see schema.ts note).
      db.run(
        "CREATE INDEX IF NOT EXISTS payments_owner_invoice_status_idx ON payments(owner_id, invoice_id, status)",
      );
      db.run(
        "CREATE INDEX IF NOT EXISTS payments_owner_month_status_idx ON payments(owner_id, month_key, status)",
      );
      const ver = db.get<{ user_version: number }>("PRAGMA user_version");
      const found = ver?.user_version ?? 0;
      if (found > LOCAL_SCHEMA_VERSION) {
        throw new Error(
          `local database schema v${found} is newer than this app supports ` +
            `(v${LOCAL_SCHEMA_VERSION}); update the app — downgrade is not supported`,
        );
      }
      if (found < LOCAL_SCHEMA_VERSION) {
        db.run(`PRAGMA user_version = ${LOCAL_SCHEMA_VERSION}`);
      }
    },

    setOwner(next: string): void {
      ownerId = next || "local";
    },
    getOwner(): string {
      return ownerId;
    },

    /**
     * Wipe one owner's local data on sign-out / account switch, WITHOUT
     * losing unsynced writes (retention contract above): unsynced outbox
     * ops + the entity rows they reference + the invoice counter stay in
     * that owner's namespace, stamped retained until now +
     * OUTBOX_RETENTION_MS, invisible to the next owner. Synced rows,
     * inbox, prefs and the pull cursor are deleted (the cursor reset
     * makes the returning owner re-pull server truth; version guards
     * keep retained pending rows from regressing). Slots are a public
     * catalog and stay. Returns what was retained, for UI/metrics.
     */
    wipeOwnerData(
      owner: string,
      now: number = Date.now(),
    ): { retainedOps: number; retainUntil: number | null } {
      return db.transaction(() => {
        const retainUntil = now + OUTBOX_RETENTION_MS;
        // In-flight ops return to pending: the session that was sending
        // them is gone; the server ledger dedupes by opId on resend.
        db.run(
          `UPDATE outbox
           SET retained_at = ?, retain_until = ?,
               status = CASE WHEN status = 'sending' THEN 'pending' ELSE status END,
               lease_until = 0
           WHERE owner_id = ?`,
          [now, retainUntil, owner],
        );
        const retained =
          db.get<{ n: number }>(
            "SELECT COUNT(*) AS n FROM outbox WHERE owner_id = ?",
            [owner],
          )?.n ?? 0;
        // Delete synced entity rows; keep rows a retained op references.
        db.run(
          `DELETE FROM bookings WHERE owner_id = ?
           AND id NOT IN (SELECT entity_id FROM outbox WHERE owner_id = ?)`,
          [owner, owner],
        );
        db.run(
          `DELETE FROM invoices WHERE owner_id = ?
           AND id NOT IN (SELECT entity_id FROM outbox WHERE owner_id = ?)`,
          [owner, owner],
        );
        db.run(
          `DELETE FROM payments WHERE owner_id = ?
           AND invoice_id NOT IN (SELECT id FROM invoices WHERE owner_id = ?)`,
          [owner, owner],
        );
        db.run(
          `DELETE FROM clients WHERE owner_id = ?
           AND id NOT IN (SELECT entity_id FROM outbox WHERE owner_id = ?)
           AND id NOT IN (SELECT client_id FROM invoices WHERE owner_id = ?)`,
          [owner, owner, owner],
        );
        db.run("DELETE FROM reminder_claims WHERE owner_id = ?", [owner]);
        db.run("DELETE FROM notifications WHERE owner_id = ?", [owner]);
        db.run("DELETE FROM notification_prefs WHERE owner_id = ?", [owner]);
        // Counter survives only with retained ops: a returning owner must
        // not re-allocate a local invoice number a retained invoice holds.
        if (retained === 0) {
          db.run("DELETE FROM counters WHERE owner_id = ?", [owner]);
        }
        db.run("DELETE FROM sync_state WHERE key = ?", [
          `last_server_seq:${owner}`,
        ]);
        return {
          retainedOps: retained,
          retainUntil: retained > 0 ? retainUntil : null,
        };
      });
    },

    /**
     * Same owner signed back in: purge anything past its retention
     * deadline first, then clear the retained stamps so the ops are
     * claimable again. Returns ops restored.
     */
    restoreOwnerOutbox(owner: string, now: number = Date.now()): number {
      return db.transaction(() => {
        db.run(
          "DELETE FROM outbox WHERE owner_id = ? AND retain_until IS NOT NULL AND retain_until < ?",
          [owner, now],
        );
        const res = db.run(
          `UPDATE outbox SET retained_at = NULL, retain_until = NULL
           WHERE owner_id = ? AND retained_at IS NOT NULL`,
          [owner],
        );
        return res.changes;
      });
    },

    /**
     * Retention deadline enforcement (call on app start + account
     * switch): expired retained ops are deleted, and a non-active owner
     * left with no ops loses their retained entity rows + counter too —
     * the namespace does not linger forever on a shared device.
     * Returns ops purged.
     */
    purgeExpiredRetainedOutbox(now: number = Date.now()): number {
      return db.transaction(() => {
        const owners = db.all<{ owner_id: string }>(
          `SELECT DISTINCT owner_id FROM outbox
           WHERE retain_until IS NOT NULL AND retain_until < ?`,
          [now],
        );
        let purged = 0;
        for (const { owner_id: owner } of owners) {
          // Expired payment ops are abandoned writes: mark their
          // payments rejected (retained, uncounted) before deleting the
          // ops, or the optimistic amount would count forever. For a
          // non-active owner the rows are deleted below anyway; for the
          // active owner the recompute restores the accepted balance.
          const expiredPays = db.all<{ entity_id: string }>(
            `SELECT entity_id FROM outbox
             WHERE owner_id = ? AND type = 'invoice.pay'
               AND retain_until IS NOT NULL AND retain_until < ?`,
            [owner, now],
          );
          db.run(
            `UPDATE payments SET status = 'rejected'
             WHERE owner_id = ? AND status = 'pending'
               AND idempotency_key IN (
                 SELECT op_id FROM outbox
                 WHERE owner_id = ? AND type = 'invoice.pay'
                   AND retain_until IS NOT NULL AND retain_until < ?)`,
            [owner, owner, now],
          );
          purged += db.run(
            "DELETE FROM outbox WHERE owner_id = ? AND retain_until IS NOT NULL AND retain_until < ?",
            [owner, now],
          ).changes;
          if (owner === ownerId) {
            for (const { entity_id } of expiredPays) {
              recomputeInvoicePaid(entity_id, now);
            }
          }
          if (owner === ownerId) continue;
          const left =
            db.get<{ n: number }>(
              "SELECT COUNT(*) AS n FROM outbox WHERE owner_id = ?",
              [owner],
            )?.n ?? 0;
          if (left > 0) continue;
          for (const table of [
            "bookings", "payments", "invoices", "clients",
            "reminder_claims", "notifications", "notification_prefs",
            "counters",
          ]) {
            db.run(`DELETE FROM ${table} WHERE owner_id = ?`, [owner]);
          }
          db.run("DELETE FROM sync_state WHERE key = ?", [
            `last_server_seq:${owner}`,
          ]);
        }
        return purged;
      });
    },

    seedSlots(slots: readonly Slot[]): void {
      db.transaction(() => {
        for (const s of slots) {
          db.run(
            `INSERT INTO slots (id, title, starts_at, capacity, taken)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET title=excluded.title,
               starts_at=excluded.starts_at, capacity=excluded.capacity,
               taken=excluded.taken`,
            [s.id, s.title, s.startsAt, s.capacity, s.taken],
          );
        }
      });
    },

    listSlots(): Slot[] {
      return db
        .all<{ id: string; title: string; starts_at: number; capacity: number; taken: number }>(
          "SELECT * FROM slots ORDER BY starts_at ASC LIMIT 500",
        )
        .map((r) => ({
          id: r.id,
          title: r.title,
          startsAt: r.starts_at,
          capacity: r.capacity,
          taken: r.taken,
        }));
    },

    listBookings(): LocalBooking[] {
      return db
        .all<BookingRow>(
          "SELECT * FROM bookings WHERE owner_id = ? AND tombstone = 0 ORDER BY updated_at DESC LIMIT 500",
          [ownerId],
        )
        .map(toBooking);
    },

    /**
     * Local write = entity row + outbox op in ONE transaction.
     * The UI shows "pending"; success is only declared after the server
     * confirms via applyPushResults.
     */
    createBooking(input: {
      id: string;
      opId: string;
      slotId: string;
      title: string;
      now: number;
    }): LocalBooking {
      return db.transaction(() => {
        db.run(
          `INSERT INTO bookings (id, owner_id, slot_id, title, status, version, tombstone, server_seq, updated_at)
           VALUES (?, ?, ?, ?, 'pending', 0, 0, 0, ?)`,
          [input.id, ownerId, input.slotId, input.title, input.now],
        );
        db.run(
          `INSERT INTO outbox (op_id, owner_id, type, entity_id, base_version, payload_json, created_at)
           VALUES (?, ?, 'booking.create', ?, 0, ?, ?)`,
          [
            input.opId,
            ownerId,
            input.id,
            JSON.stringify({ slotId: input.slotId, title: input.title }),
            input.now,
          ],
        );
        const row = db.get<BookingRow>(
          "SELECT * FROM bookings WHERE id = ? AND owner_id = ?",
          [input.id, ownerId],
        );
        if (!row) throw new Error("booking insert failed");
        return toBooking(row);
      });
    },

    /**
     * Conditional cancel. If the create op never left the device, both rows
     * vanish atomically. Otherwise a cancel op is queued with the version it
     * was based on; the server re-checks that version inside its claim.
     * Returns false when the booking is not in a cancellable state.
     */
    cancelBooking(input: { id: string; opId: string; now: number }): boolean {
      return db.transaction(() => {
        const row = db.get<BookingRow>("SELECT * FROM bookings WHERE id = ?", [
          input.id,
        ]);
        if (!row || row.tombstone === 1) return false;
        if (row.status === "cancelled" || row.status === "rejected") return false;

        if (row.status === "pending") {
          const removed = db.run(
            "DELETE FROM outbox WHERE entity_id = ? AND owner_id = ? AND type = 'booking.create' AND status = 'pending'",
            [input.id, ownerId],
          );
          if (removed.changes === 1) {
            db.run(
              "DELETE FROM bookings WHERE id = ? AND owner_id = ? AND status = 'pending'",
              [input.id, ownerId],
            );
            return true;
          }
          // Create is in flight: fall through and queue a cancel behind it.
        }

        const updated = db.run(
          `UPDATE bookings SET status = 'cancelled', tombstone = 1, updated_at = ?
           WHERE id = ? AND owner_id = ? AND version = ? AND status IN ('pending', 'confirmed')`,
          [input.now, input.id, ownerId, row.version],
        );
        if (updated.changes !== 1) return false;
        db.run(
          `INSERT INTO outbox (op_id, owner_id, type, entity_id, base_version, payload_json, created_at)
           VALUES (?, ?, 'booking.cancel', ?, ?, '{}', ?)`,
          [input.opId, ownerId, input.id, row.version, input.now],
        );
        return true;
      });
    },

    /**
     * Atomic outbox claim with lease: one UPDATE grabs due pending ops and
     * expired-lease sending ops (crash recovery), so two sync runners can
     * never send the same op.
     */
    claimOutbox(input: {
      now: number;
      leaseMs: number;
      limit: number;
      owner: string;
    }): SyncOp[] {
      const rows = db.all<OutboxRow>(
        `UPDATE outbox
         SET status = 'sending', lease_until = ?, claim_owner = ?
         WHERE op_id IN (
           SELECT op_id FROM outbox
           WHERE owner_id = ? AND retained_at IS NULL
             AND ((status = 'pending' AND next_attempt_at <= ?)
              OR (status = 'sending' AND lease_until < ?))
           ORDER BY created_at ASC LIMIT ?
         )
         RETURNING op_id, type, entity_id, base_version, payload_json, created_at`,
        [
          input.now + input.leaseMs,
          input.owner,
          ownerId,
          input.now,
          input.now,
          input.limit,
        ],
      );
      return rows.map((r) => ({
        opId: r.op_id,
        type: r.type,
        entityId: r.entity_id,
        baseVersion: r.base_version,
        payload: JSON.parse(r.payload_json) as SyncOp["payload"],
        createdAt: r.created_at,
      }));
    },

    /**
     * Apply server verdicts. A rejected claim is final — never retried.
     * A conflict (stale baseVersion / op still in flight server-side) is
     * requeued with bounded backoff instead of being dropped.
     */
    applyPushResults(results: readonly SyncOpResult[], now: number): void {
      db.transaction(() => {
        for (const r of results) {
          if (r.outcome === "conflict") {
            // In-flight duplicate / stale base: requeue with capped
            // backoff. NEVER terminal — a later round resolves it via
            // the server's idempotency ledger (duplicate outcome).
            requeue(r.opId, now, "conflict: server still processing");
            continue;
          }
          const opRow = db.get<{ type: SyncOp["type"] }>(
            "SELECT type FROM outbox WHERE op_id = ?",
            [r.opId],
          );
          db.run("DELETE FROM outbox WHERE op_id = ?", [r.opId]);
          // A payment verdict is keyed by opId = idempotency_key. Look
          // the row up even when the outbox op is already gone (replayed
          // result delivery) so reconciliation is idempotent.
          const payment = db.get<{
            id: string;
            invoice_id: string;
            amount_minor: number;
            status: string;
          }>(
            `SELECT id, invoice_id, amount_minor, status FROM payments
             WHERE owner_id = ? AND idempotency_key = ?`,
            [ownerId, r.opId],
          );
          if (opRow?.type.startsWith("invoice.") || payment) {
            const invoiceId = payment?.invoice_id ?? r.entityId;
            let acceptedAmount = 0;
            if (payment && r.outcome === "rejected") {
              // Multi-device overpay: another device's payment was
              // accepted first. Mark (never delete) the local payment;
              // the recompute below removes it from every total, so the
              // balance shown is the server-accepted truth, not the
              // optimistic local sum. Conditional transition: a payment
              // already accepted can never be flipped by a stale result.
              const marked = db.run(
                `UPDATE payments SET status = 'rejected'
                 WHERE id = ? AND owner_id = ? AND status = 'pending'`,
                [payment.id, ownerId],
              );
              if (marked.changes === 1) {
                inbox.notify({
                  id: `ntf_${payment.id}_rejected`,
                  dedupeKey: `payment-rejected:${payment.id}`,
                  category: "payment",
                  title: "دفعة اترفضت ومش محسوبة",
                  body:
                    "الخادم رفض الدفعة (غالبًا اتسجلت دفعة من جهاز تاني الأول)، " +
                    "والمتبقي اتحسب من المقبول فقط.",
                  now,
                });
              }
            } else if (
              payment &&
              (r.outcome === "applied" || r.outcome === "duplicate")
            ) {
              const marked = db.run(
                `UPDATE payments SET status = 'accepted'
                 WHERE id = ? AND owner_id = ? AND status IN ('pending', 'rejected')`,
                [payment.id, ownerId],
              );
              if (marked.changes === 1) acceptedAmount = payment.amount_minor;
            }
            // Server verdict for an invoice op: fill in the final number
            // and the server-accepted paid baseline. The baseline only
            // moves at the verdict's version (a stale result cannot
            // regress a newer pull), and paid_minor is then RECOMPUTED
            // as accepted + still-pending — never MAX(), which kept a
            // rejected optimistic payment counted forever.
            db.run(
              `UPDATE invoices
               SET status = CASE
                     -- Status only advances here (draft -> sent); the
                     -- paid/sent money state is recomputed below, both
                     -- ways, from the accepted total.
                     WHEN status = 'draft' AND ? IN ('sent', 'paid') THEN 'sent'
                     ELSE status END,
                   server_number = COALESCE(?, server_number),
                   server_paid_minor = CASE
                     WHEN ? IS NOT NULL AND ? >= version THEN ?
                     WHEN ? > 0 THEN server_paid_minor + ?
                     ELSE server_paid_minor END,
                   version = MAX(version, ?),
                   server_seq = MAX(server_seq, ?),
                   updated_at = ?
               WHERE id = ? AND owner_id = ?`,
              [
                r.status,
                r.invoiceNumber ?? null,
                r.paidMinor ?? null, r.version, r.paidMinor ?? null,
                // Fallback only when the verdict carries no paidMinor:
                // a newly accepted payment joins the accepted baseline.
                r.paidMinor == null ? acceptedAmount : 0,
                r.paidMinor == null ? acceptedAmount : 0,
                r.version, r.serverSeq, now,
                invoiceId, ownerId,
              ],
            );
            recomputeInvoicePaid(invoiceId, now);
            continue;
          }
          if (opRow?.type === "client.upsert") {
            db.run(
              `UPDATE clients SET version = MAX(version, ?),
                 server_seq = MAX(server_seq, ?), updated_at = ?
               WHERE id = ? AND owner_id = ?`,
              [r.version, r.serverSeq, now, r.entityId, ownerId],
            );
            continue;
          }
          // Version guard: a stale/duplicate result never regresses the row.
          db.run(
            `UPDATE bookings
             SET status = ?, version = ?, server_seq = ?, updated_at = ?
             WHERE id = ? AND owner_id = ? AND version <= ?`,
            [r.status, r.version, r.serverSeq, now, r.entityId, ownerId, r.version],
          );
        }
      });
    },

    /**
     * Transport failure (offline, 5xx, timeout): requeue with capped
     * backoff and record the error for the UI. Ops are NEVER dropped or
     * terminally failed by transient errors — see retryOutbox/discardFailed
     * for the only two exits, both explicit user actions.
     */
    releaseFailed(
      opIds: readonly string[],
      now: number,
      error?: string,
    ): void {
      db.transaction(() => {
        for (const opId of opIds) requeue(opId, now, error);
      });
    },

    /**
     * Manual retry (UI button / network returned): make every pending op
     * due immediately, reset attempt counters, and revive any legacy
     * 'failed' rows written by older versions. Returns ops revived.
     */
    retryOutbox(now: number): number {
      const res = db.run(
        `UPDATE outbox
         SET status = 'pending', attempts = 0, next_attempt_at = ?,
             lease_until = 0, last_error = NULL
         WHERE owner_id = ? AND retained_at IS NULL
           AND status IN ('pending', 'failed')`,
        [now, ownerId],
      );
      return res.changes;
    },

    /**
     * Explicit user discard of stuck ops (legacy 'failed' rows, or ops the
     * user no longer wants). Their bookings are tombstoned locally in the
     * same transaction so the UI never shows a forever-pending row.
     * Returns ops discarded. This is the ONLY way an op leaves unsent.
     */
    discardFailed(): number {
      return db.transaction(() => {
        const rows = db.all<{ op_id: string; entity_id: string; type: string }>(
          "SELECT op_id, entity_id, type FROM outbox WHERE owner_id = ? AND retained_at IS NULL AND status = 'failed'",
          [ownerId],
        );
        for (const r of rows) {
          db.run("DELETE FROM outbox WHERE op_id = ?", [r.op_id]);
          db.run(
            `UPDATE bookings SET status = 'cancelled', tombstone = 1
             WHERE id = ? AND owner_id = ? AND status = 'pending'`,
            [r.entity_id, ownerId],
          );
          if (r.type === "invoice.pay") {
            // Discarding the op abandons the payment: mark it rejected
            // (retained, uncounted) and recompute, or its optimistic
            // amount would stay in paid_minor forever with no verdict.
            db.run(
              `UPDATE payments SET status = 'rejected'
               WHERE owner_id = ? AND idempotency_key = ? AND status = 'pending'`,
              [ownerId, r.op_id],
            );
            recomputeInvoicePaid(r.entity_id);
          }
        }
        return rows.length;
      });
    },

    /**
     * Apply pulled changes. The version guard is inside the upsert, so an
     * out-of-order/stale pull can never overwrite newer local state.
     * Tombstones are kept (filtered from lists) so deletes propagate.
     */
    applyPull(changes: readonly Change[]): void {
      db.transaction(() => {
        let lastSeq = this.getLastSeq();
        for (const c of changes) {
          if (c.entity === "client") {
            db.run(
              `INSERT INTO clients
                 (id, owner_id, name, phone, search_key, version, tombstone, server_seq, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 name = excluded.name, phone = excluded.phone,
                 search_key = excluded.search_key, version = excluded.version,
                 tombstone = excluded.tombstone, server_seq = excluded.server_seq,
                 updated_at = excluded.updated_at
               WHERE excluded.version > clients.version
                 AND clients.owner_id = excluded.owner_id`,
              [
                c.entityId, ownerId, c.clientName ?? "", c.clientPhone ?? "",
                normalizeArabicSearch(`${c.clientName ?? ""} ${c.clientPhone ?? ""}`),
                c.version, c.tombstone ? 1 : 0, c.serverSeq, c.updatedAt,
              ],
            );
            if (c.serverSeq > lastSeq) lastSeq = c.serverSeq;
            continue;
          }
          if (c.entity === "invoice") {
            // Version-guarded upsert. Local-only fields (local_number,
            // search_key) survive. The pulled paidMinor is the
            // server-accepted baseline (other devices included); the
            // displayed paid_minor is recomputed as baseline + pending
            // local payments — a rejected local payment stays excluded
            // and a pending one is neither lost nor double-counted.
            db.run(
              `INSERT INTO invoices
                 (id, owner_id, client_id, local_number, server_number, status,
                  lines_json, discount_bps, tax_bps, subtotal_minor,
                  discount_minor, tax_minor, total_minor, paid_minor,
                  server_paid_minor, due_day,
                  currency, search_key, version, tombstone, server_seq,
                  created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 client_id = excluded.client_id,
                 server_number = COALESCE(excluded.server_number, invoices.server_number),
                 status = excluded.status,
                 lines_json = excluded.lines_json,
                 discount_bps = excluded.discount_bps,
                 tax_bps = excluded.tax_bps,
                 subtotal_minor = excluded.subtotal_minor,
                 discount_minor = excluded.discount_minor,
                 tax_minor = excluded.tax_minor,
                 total_minor = excluded.total_minor,
                 server_paid_minor = excluded.server_paid_minor,
                 due_day = excluded.due_day, currency = excluded.currency,
                 version = excluded.version, tombstone = excluded.tombstone,
                 server_seq = excluded.server_seq,
                 updated_at = excluded.updated_at
               WHERE excluded.version > invoices.version
                 AND invoices.owner_id = excluded.owner_id`,
              [
                c.entityId, ownerId, c.clientId ?? "",
                c.invoiceNumber ?? 0, c.invoiceNumber ?? null,
                c.status, JSON.stringify(c.lines ?? []),
                c.discountBps ?? 0, c.taxBps ?? 0,
                c.subtotalMinor ?? 0, c.discountMinor ?? 0, c.taxMinor ?? 0,
                c.totalMinor ?? 0, c.paidMinor ?? 0, c.paidMinor ?? 0,
                c.dueDay ?? "1970-01-01", c.currency ?? "EGP",
                normalizeArabicSearch(
                  `${c.clientName ?? ""} ${c.clientPhone ?? ""} ${c.invoiceNumber ?? ""} ` +
                    (c.lines ?? []).map((l) => l.description).join(" "),
                ),
                c.version, c.tombstone ? 1 : 0, c.serverSeq,
                c.updatedAt, c.updatedAt,
              ],
            );
            // Even when the version guard skipped the upsert, recompute
            // is invariant-preserving (baseline + pending) and heals a
            // paid_minor written by an older build.
            recomputeInvoicePaid(c.entityId);
            if (c.serverSeq > lastSeq) lastSeq = c.serverSeq;
            continue;
          }
          db.run(
            `INSERT INTO bookings (id, owner_id, slot_id, title, status, version, tombstone, server_seq, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               slot_id = excluded.slot_id, title = excluded.title,
               status = excluded.status, version = excluded.version,
               tombstone = excluded.tombstone, server_seq = excluded.server_seq,
               updated_at = excluded.updated_at
             WHERE excluded.version > bookings.version
               AND bookings.owner_id = excluded.owner_id`,
            [
              c.entityId,
              ownerId,
              c.slotId ?? "",
              c.title ?? "",
              c.status,
              c.version,
              c.tombstone ? 1 : 0,
              c.serverSeq,
              c.updatedAt,
            ],
          );
          if (c.serverSeq > lastSeq) lastSeq = c.serverSeq;
        }
        db.run(
          `INSERT INTO sync_state (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          [seqKey(), String(lastSeq)],
        );
      });
    },

    getLastSeq(): number {
      const row = db.get<{ value: string }>(
        "SELECT value FROM sync_state WHERE key = ?",
        [seqKey()],
      );
      return row ? Number(row.value) : 0;
    },

    outboxCounts(): { pending: number; sending: number; failed: number } {
      const rows = db.all<{ status: string; n: number }>(
        "SELECT status, COUNT(*) AS n FROM outbox WHERE owner_id = ? AND retained_at IS NULL GROUP BY status",
        [ownerId],
      );
      const counts = { pending: 0, sending: 0, failed: 0 };
      for (const r of rows) {
        if (r.status === "pending") counts.pending = r.n;
        if (r.status === "sending") counts.sending = r.n;
        if (r.status === "failed") counts.failed = r.n;
      }
      return counts;
    },

    /**
     * Outbox metrics for the active owner (sync-health UI / logs):
     * depth by status, due-now count, oldest pending age, attempt
     * pressure, next scheduled attempt, per-type depth — plus the
     * retained-namespace totals (counts + soonest expiry only, never
     * another owner's op contents).
     */
    outboxMetrics(now: number = Date.now()): OutboxMetrics {
      const agg = db.get<{
        pending: number; sending: number; failed: number; due: number;
        oldest_created_at: number | null; next_attempt_at: number | null;
        max_attempts: number; total_attempts: number;
      }>(
        `SELECT
           COALESCE(SUM(status = 'pending'), 0) AS pending,
           COALESCE(SUM(status = 'sending'), 0) AS sending,
           COALESCE(SUM(status = 'failed'), 0) AS failed,
           COALESCE(SUM(status = 'pending' AND next_attempt_at <= ?), 0) AS due,
           MIN(CASE WHEN status = 'pending' THEN created_at END) AS oldest_created_at,
           MIN(CASE WHEN status = 'pending' AND next_attempt_at > ? THEN next_attempt_at END) AS next_attempt_at,
           COALESCE(MAX(attempts), 0) AS max_attempts,
           COALESCE(SUM(attempts), 0) AS total_attempts
         FROM outbox WHERE owner_id = ? AND retained_at IS NULL`,
        [now, now, ownerId],
      );
      const byType: Record<string, number> = {};
      for (const r of db.all<{ type: string; n: number }>(
        `SELECT type, COUNT(*) AS n FROM outbox
         WHERE owner_id = ? AND retained_at IS NULL GROUP BY type`,
        [ownerId],
      )) {
        byType[r.type] = r.n;
      }
      const retained = db.get<{ n: number; soonest: number | null }>(
        `SELECT COUNT(*) AS n, MIN(retain_until) AS soonest FROM outbox
         WHERE retained_at IS NOT NULL`,
      );
      const pending = agg?.pending ?? 0;
      const sending = agg?.sending ?? 0;
      const failed = agg?.failed ?? 0;
      return {
        pending,
        sending,
        failed,
        total: pending + sending + failed,
        due: agg?.due ?? 0,
        oldestPendingAgeMs:
          agg?.oldest_created_at != null
            ? Math.max(0, now - agg.oldest_created_at)
            : null,
        nextAttemptAt: agg?.next_attempt_at ?? null,
        maxAttempts: agg?.max_attempts ?? 0,
        totalAttempts: agg?.total_attempts ?? 0,
        byType,
        retainedTotal: retained?.n ?? 0,
        retainedSoonestExpiry: retained?.soonest ?? null,
      };
    },

    /** Most recent sync error for the active owner (UI banner), if any. */
    lastOutboxError(): string | null {
      const row = db.get<{ last_error: string | null }>(
        `SELECT last_error FROM outbox
         WHERE owner_id = ? AND retained_at IS NULL AND last_error IS NOT NULL
         ORDER BY created_at DESC LIMIT 1`,
        [ownerId],
      );
      return row?.last_error ?? null;
    },
  };
}

export interface OutboxMetrics {
  pending: number;
  sending: number;
  failed: number;
  total: number;
  /** Pending ops whose backoff has elapsed (claimable right now). */
  due: number;
  oldestPendingAgeMs: number | null;
  nextAttemptAt: number | null;
  maxAttempts: number;
  totalAttempts: number;
  byType: Record<string, number>;
  /** Unsynced ops retained in other owners' namespaces after a wipe. */
  retainedTotal: number;
  retainedSoonestExpiry: number | null;
}

export type LocalStore = ReturnType<typeof createLocalStore>;

export interface SyncTransport {
  push(ops: SyncOp[]): Promise<SyncOpResult[]>;
  pull(sinceSeq: number): Promise<{ changes: Change[]; latestSeq: number }>;
}

export interface SyncReport {
  pushed: number;
  applied: number;
  rejected: number;
  duplicates: number;
  conflicts: number;
  pulled: number;
  transportFailed: boolean;
  /** Wall time of the round + outbox depth after it (sync metrics). */
  durationMs: number;
  outbox: OutboxMetrics;
}

/** One push+pull round. Safe to call concurrently: the claim is atomic. */
export async function syncOnce(
  store: LocalStore,
  transport: SyncTransport,
  opts: { now?: number; owner?: string } = {},
): Promise<SyncReport> {
  const now = opts.now ?? Date.now();
  const report: SyncReport = {
    pushed: 0,
    applied: 0,
    rejected: 0,
    duplicates: 0,
    conflicts: 0,
    pulled: 0,
    transportFailed: false,
    durationMs: 0,
    outbox: store.outboxMetrics(now),
  };
  const startedAt = Date.now();

  const ops = store.claimOutbox({
    now,
    leaseMs: 30_000,
    limit: 100,
    owner: opts.owner ?? newId("runner"),
  });

  if (ops.length > 0) {
    try {
      const results = await transport.push(ops);
      store.applyPushResults(results, now);
      report.pushed = ops.length;
      for (const r of results) {
        if (r.outcome === "applied") report.applied += 1;
        if (r.outcome === "rejected") report.rejected += 1;
        if (r.outcome === "duplicate") report.duplicates += 1;
        if (r.outcome === "conflict") report.conflicts += 1;
      }
    } catch (err) {
      store.releaseFailed(
        ops.map((o) => o.opId),
        now,
        err instanceof Error ? err.message : String(err),
      );
      report.transportFailed = true;
      report.durationMs = Date.now() - startedAt;
      report.outbox = store.outboxMetrics(now);
      return report;
    }
  }

  try {
    const { changes } = await transport.pull(store.getLastSeq());
    store.applyPull(changes);
    report.pulled = changes.length;
  } catch {
    report.transportFailed = true;
  }
  report.durationMs = Date.now() - startedAt;
  report.outbox = store.outboxMetrics(now);
  return report;
}
