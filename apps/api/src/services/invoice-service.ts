import type { SyncOp, SyncOpResult } from "@sahlkit/contract";
import {
  dayKeyInTimeZone,
  diffDayKeys,
  invoiceTotals,
  isDayKey,
  monthKeyInTimeZone,
  resolveTimeZone,
  type InvoiceDashboard,
} from "@sahlkit/core";
import type { ServerDb, SqlStatement } from "../domain/ports";
import { finishOp, runBatch, storedResult } from "./sync-ledger";

/**
 * Server side of the local-first invoice example. Every op is ONE atomic
 * D1 batch (entity + change feed + idempotency result), every guard lives
 * inside a single SQL statement, and user isolation is in every query and
 * constraint — the same discipline as the booking claims:
 *
 * - Numbering: an atomic per-user counter upsert stamps last_claim_op and
 *   increments in the same statement; the invoice insert in the same batch
 *   derives number = next_number - 1 from that stamp. Parallel creates
 *   get unique, gapless numbers; UNIQUE(user_id, number) is the arbiter.
 * - Payments: guarded insert (sent + paid + amount <= total) with
 *   UNIQUE(user_id, idempotency_key); the money update fires only for the
 *   op that created the payment row (created_op), so replays and racing
 *   payments can never double-apply or overpay.
 * - Reminders: UNIQUE(user_id, invoice_id, channel, day_key) claim; only
 *   the winner's batch stamps the invoice and records `claimed: true`.
 * - Totals are recomputed here from lines (@sahlkit/core) — client-sent
 *   totals are never trusted.
 */

interface InvoiceRow {
  id: string;
  client_id: string;
  number: number;
  status: "draft" | "sent" | "paid" | "cancelled";
  total_minor: number;
  paid_minor: number;
  version: number;
}

function invoiceChangeStatement(entityId: string, opId: string): SqlStatement {
  return {
    sql: `INSERT INTO changes (user_id, entity_id, payload_json)
          SELECT user_id, id, json_object(
            'entity', 'invoice', 'entityId', id,
            'status', status, 'version', version,
            'tombstone', json(CASE WHEN tombstone = 1 THEN 'true' ELSE 'false' END),
            'updatedAt', updated_at,
            'clientId', client_id,
            'clientName', (SELECT name FROM clients WHERE id = invoices.client_id AND user_id = invoices.user_id),
            'clientPhone', (SELECT phone FROM clients WHERE id = invoices.client_id AND user_id = invoices.user_id),
            'invoiceNumber', number,
            'lines', json(lines_json),
            'discountBps', discount_bps, 'taxBps', tax_bps,
            'subtotalMinor', subtotal_minor, 'discountMinor', discount_minor,
            'taxMinor', tax_minor, 'totalMinor', total_minor,
            'paidMinor', paid_minor, 'dueDay', due_day, 'currency', currency)
          FROM invoices WHERE id = ? AND claim_token = ?`,
    params: [entityId, opId],
  };
}

function invoiceFinishStatement(
  op: SyncOp,
  userId: string,
  opts: { claimed?: boolean } = {},
): SqlStatement {
  const claimedSql = opts.claimed ? ", 'claimed', json('true')" : "";
  return {
    sql: `UPDATE applied_ops SET result_json = json_object(
            'opId', ?, 'entityId', ?, 'outcome', 'applied',
            'status', (SELECT status FROM invoices WHERE id = ? AND claim_token = ?),
            'version', (SELECT version FROM invoices WHERE id = ? AND claim_token = ?),
            'serverSeq', COALESCE(
              (SELECT MAX(seq) FROM changes WHERE entity_id = ? AND user_id = ?), 0),
            'invoiceNumber', (SELECT number FROM invoices WHERE id = ? AND claim_token = ?),
            'totalMinor', (SELECT total_minor FROM invoices WHERE id = ? AND claim_token = ?),
            'paidMinor', (SELECT paid_minor FROM invoices WHERE id = ? AND claim_token = ?)
            ${claimedSql})
          WHERE op_id = ?
            AND EXISTS (SELECT 1 FROM invoices WHERE id = ? AND claim_token = ?)`,
    params: [
      op.opId, op.entityId,
      op.entityId, op.opId,
      op.entityId, op.opId,
      op.entityId, userId,
      op.entityId, op.opId,
      op.entityId, op.opId,
      op.entityId, op.opId,
      op.opId,
      op.entityId, op.opId,
    ],
  };
}

async function invoiceById(
  db: ServerDb,
  userId: string,
  id: string,
): Promise<InvoiceRow | undefined> {
  return db.get<InvoiceRow>(
    `SELECT id, client_id, number, status, total_minor, paid_minor, version
     FROM invoices WHERE id = ? AND user_id = ?`,
    [id, userId],
  );
}

function resultFromInvoice(
  op: SyncOp,
  outcome: SyncOpResult["outcome"],
  invoice: InvoiceRow,
  extra: Partial<SyncOpResult> = {},
): SyncOpResult {
  return {
    opId: op.opId,
    entityId: op.entityId,
    outcome,
    status: invoice.status,
    version: invoice.version,
    serverSeq: 0,
    invoiceNumber: invoice.number,
    totalMinor: invoice.total_minor,
    paidMinor: invoice.paid_minor,
    ...extra,
  };
}

function rejectedResult(
  op: SyncOp,
  extra: Partial<SyncOpResult> = {},
): SyncOpResult {
  return {
    opId: op.opId,
    entityId: op.entityId,
    outcome: "rejected",
    status: "cancelled",
    version: op.baseVersion,
    serverSeq: 0,
    ...extra,
  };
}

export async function applyClientUpsert(
  db: ServerDb,
  userId: string,
  op: SyncOp,
  now: number,
): Promise<SyncOpResult> {
  const name = op.payload.clientName ?? "";
  const phone = op.payload.clientPhone ?? "";
  const version = op.baseVersion + 1;
  await runBatch(db, op.opId, [
    {
      sql: `INSERT INTO clients (id, user_id, name, phone, version, tombstone, updated_at, claim_token)
            VALUES (?, ?, ?, ?, ?, 0, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              name = excluded.name, phone = excluded.phone,
              version = excluded.version, updated_at = excluded.updated_at,
              claim_token = excluded.claim_token
            WHERE clients.user_id = excluded.user_id
              AND excluded.version > clients.version`,
      params: [op.entityId, userId, name, phone, version, now, op.opId],
    },
    {
      sql: `INSERT INTO changes (user_id, entity_id, payload_json)
            SELECT user_id, id, json_object(
              'entity', 'client', 'entityId', id, 'status', 'confirmed',
              'version', version,
              'tombstone', json(CASE WHEN tombstone = 1 THEN 'true' ELSE 'false' END),
              'updatedAt', updated_at,
              'clientName', name, 'clientPhone', phone)
            FROM clients WHERE id = ? AND claim_token = ?`,
      params: [op.entityId, op.opId],
    },
    {
      sql: `UPDATE applied_ops SET result_json = json_object(
              'opId', ?, 'entityId', ?, 'outcome', 'applied',
              'status', 'confirmed',
              'version', (SELECT version FROM clients WHERE id = ? AND claim_token = ?),
              'serverSeq', COALESCE(
                (SELECT MAX(seq) FROM changes WHERE entity_id = ? AND user_id = ?), 0))
            WHERE op_id = ?
              AND EXISTS (SELECT 1 FROM clients WHERE id = ? AND claim_token = ?)`,
      params: [
        op.opId, op.entityId,
        op.entityId, op.opId,
        op.entityId, userId,
        op.opId,
        op.entityId, op.opId,
      ],
    },
  ]);
  const stored = await storedResult(db, op.opId);
  if (stored) return stored;
  const existing = await db.get<{ version: number }>(
    "SELECT version FROM clients WHERE id = ? AND user_id = ?",
    [op.entityId, userId],
  );
  if (!existing) return finishOp(db, op.opId, rejectedResult(op));
  // Stale version (a newer upsert already landed): conflict, pull decides.
  return finishOp(db, op.opId, {
    opId: op.opId,
    entityId: op.entityId,
    outcome: "conflict",
    status: "confirmed",
    version: existing.version,
    serverSeq: 0,
  });
}

export async function applyInvoiceCreate(
  db: ServerDb,
  userId: string,
  op: SyncOp,
  now: number,
): Promise<SyncOpResult> {
  const lines = op.payload.lines ?? [];
  const clientId = op.payload.clientId ?? "";
  if (lines.length === 0 || !clientId || !op.payload.dueDay) {
    return finishOp(db, op.opId, rejectedResult(op));
  }
  const discountBps = op.payload.discountBps ?? 0;
  const taxBps = op.payload.taxBps ?? 0;
  const currency = (op.payload.currency ?? "EGP").toUpperCase();
  // Recomputed server-side; client totals are never trusted.
  const totals = invoiceTotals(lines, discountBps, taxBps);
  const clientName = op.payload.clientName ?? "";
  const clientPhone = op.payload.clientPhone ?? "";

  await runBatch(db, op.opId, [
    {
      // Client snapshot upsert, only when this op will create the invoice
      // (a replay must never rewrite client history).
      sql: `INSERT INTO clients (id, user_id, name, phone, version, tombstone, updated_at, claim_token)
            SELECT ?, ?, ?, ?, 1, 0, ?, NULL
            WHERE NOT EXISTS (SELECT 1 FROM invoices WHERE id = ?)
            ON CONFLICT(id) DO UPDATE SET
              name = excluded.name, phone = excluded.phone
            WHERE clients.user_id = excluded.user_id`,
      params: [clientId, userId, clientName, clientPhone, now, op.entityId],
    },
    {
      // Atomic numbering: increment + stamp in ONE statement, guarded so
      // a duplicate entity never burns a number.
      sql: `INSERT INTO invoice_counters (user_id, next_number, last_claim_op)
            SELECT ?, 2, ?
            WHERE NOT EXISTS (SELECT 1 FROM invoices WHERE id = ?)
              AND EXISTS (SELECT 1 FROM clients WHERE id = ? AND user_id = ?)
            ON CONFLICT(user_id) DO UPDATE SET
              next_number = next_number + 1,
              last_claim_op = excluded.last_claim_op
            WHERE NOT EXISTS (SELECT 1 FROM invoices WHERE id = ?)`,
      params: [userId, op.opId, op.entityId, clientId, userId, op.entityId],
    },
    {
      sql: `INSERT INTO invoices
              (id, user_id, client_id, number, local_number, status, lines_json,
               discount_bps, tax_bps, subtotal_minor, discount_minor, tax_minor,
               total_minor, paid_minor, due_day, currency, version, tombstone,
               created_at, updated_at, claim_token)
            SELECT ?, ?, ?,
                   (SELECT next_number - 1 FROM invoice_counters
                    WHERE user_id = ? AND last_claim_op = ?),
                   ?, 'draft', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 1, 0, ?, ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM invoices WHERE id = ?)
              AND EXISTS (SELECT 1 FROM invoice_counters
                          WHERE user_id = ? AND last_claim_op = ?)
              AND EXISTS (SELECT 1 FROM clients WHERE id = ? AND user_id = ?)`,
      params: [
        op.entityId, userId, clientId,
        userId, op.opId,
        op.payload.localNumber ?? null,
        JSON.stringify(lines), discountBps, taxBps,
        totals.subtotalMinor, totals.discountMinor, totals.taxMinor,
        totals.totalMinor, op.payload.dueDay, currency,
        now, now, op.opId,
        op.entityId,
        userId, op.opId,
        clientId, userId,
      ],
    },
    invoiceChangeStatement(op.entityId, op.opId),
    invoiceFinishStatement(op, userId),
  ]);

  const stored = await storedResult(db, op.opId);
  if (stored) return stored;
  const existing = await invoiceById(db, userId, op.entityId);
  if (existing) {
    return finishOp(db, op.opId, resultFromInvoice(op, "conflict", existing));
  }
  return finishOp(db, op.opId, rejectedResult(op));
}

export async function applyInvoiceSend(
  db: ServerDb,
  userId: string,
  op: SyncOp,
  now: number,
): Promise<SyncOpResult> {
  await runBatch(db, op.opId, [
    {
      sql: `UPDATE invoices
            SET status = 'sent', version = version + 1, updated_at = ?,
                claim_token = ?
            WHERE id = ? AND user_id = ? AND status = 'draft'`,
      params: [now, op.opId, op.entityId, userId],
    },
    invoiceChangeStatement(op.entityId, op.opId),
    invoiceFinishStatement(op, userId),
  ]);
  const stored = await storedResult(db, op.opId);
  if (stored) return stored;
  const existing = await invoiceById(db, userId, op.entityId);
  if (!existing) return finishOp(db, op.opId, rejectedResult(op));
  // Already sent/paid: sending again is a no-op success.
  const outcome = existing.status === "cancelled" ? "rejected" : "applied";
  return finishOp(db, op.opId, resultFromInvoice(op, outcome, existing));
}

export async function applyInvoicePay(
  db: ServerDb,
  userId: string,
  op: SyncOp,
  now: number,
): Promise<SyncOpResult> {
  const amountMinor = op.payload.amountMinor ?? 0;
  const paymentId = op.payload.paymentId ?? "";
  const method = op.payload.method ?? "cash";
  if (amountMinor <= 0 || !paymentId) {
    return finishOp(db, op.opId, rejectedResult(op));
  }
  const timeZone = resolveTimeZone(op.payload.timeZone);
  await runBatch(db, op.opId, [
    {
      // Guarded payment insert: payable invoice + no overpay, in-statement.
      sql: `INSERT INTO payments
              (id, user_id, invoice_id, amount_minor, method, idempotency_key,
               created_op, day_key, month_key, created_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE EXISTS (
              SELECT 1 FROM invoices
              WHERE id = ? AND user_id = ? AND status = 'sent'
                AND paid_minor + ? <= total_minor AND total_minor > 0
            )
            AND NOT EXISTS (SELECT 1 FROM payments WHERE id = ?)
            ON CONFLICT(user_id, idempotency_key) DO NOTHING`,
      params: [
        paymentId, userId, op.entityId, amountMinor, method,
        op.opId, op.opId,
        dayKeyInTimeZone(now, timeZone),
        monthKeyInTimeZone(now, timeZone),
        now,
        op.entityId, userId, amountMinor,
        paymentId,
      ],
    },
    {
      // Money moves only for the op that created the payment row, and
      // only once (claim_token guard covers stale-claim takeover).
      sql: `UPDATE invoices
            SET paid_minor = paid_minor + ?,
                status = CASE WHEN paid_minor + ? >= total_minor
                              THEN 'paid' ELSE status END,
                version = version + 1, updated_at = ?, claim_token = ?
            WHERE id = ? AND user_id = ? AND claim_token IS NOT ?
              AND EXISTS (SELECT 1 FROM payments
                          WHERE id = ? AND created_op = ?)`,
      params: [
        amountMinor, amountMinor, now, op.opId,
        op.entityId, userId, op.opId,
        paymentId, op.opId,
      ],
    },
    invoiceChangeStatement(op.entityId, op.opId),
    invoiceFinishStatement(op, userId),
  ]);

  const stored = await storedResult(db, op.opId);
  if (stored) return stored;

  const payment = await db.get<{
    invoice_id: string;
    amount_minor: number;
    method: string;
  }>(
    `SELECT invoice_id, amount_minor, method FROM payments
     WHERE user_id = ? AND idempotency_key = ?`,
    [userId, op.opId],
  );
  const invoice = await invoiceById(db, userId, op.entityId);
  if (payment) {
    const samePayload =
      payment.invoice_id === op.entityId &&
      payment.amount_minor === amountMinor &&
      payment.method === method;
    if (!invoice) return finishOp(db, op.opId, rejectedResult(op));
    return finishOp(
      db,
      op.opId,
      resultFromInvoice(op, samePayload ? "duplicate" : "conflict", invoice),
    );
  }
  if (!invoice) return finishOp(db, op.opId, rejectedResult(op));
  // Overpay / already paid / not sent: rejected, key not burned.
  return finishOp(db, op.opId, resultFromInvoice(op, "rejected", invoice));
}

export async function applyInvoiceRemind(
  db: ServerDb,
  userId: string,
  op: SyncOp,
  now: number,
): Promise<SyncOpResult> {
  const channel = op.payload.channel ?? "whatsapp";
  const timeZone = resolveTimeZone(op.payload.timeZone);
  const serverToday = dayKeyInTimeZone(now, timeZone);
  const dayKey =
    op.payload.dayKey && isDayKey(op.payload.dayKey)
      ? op.payload.dayKey
      : serverToday;
  // Offline claims sync late (past days are harmless records); a claim for
  // a future day would block tomorrow's legitimate reminder — reject it.
  if (diffDayKeys(serverToday, dayKey) > 1 || diffDayKeys(dayKey, serverToday) > 30) {
    const invoice = await invoiceById(db, userId, op.entityId);
    return finishOp(
      db,
      op.opId,
      invoice
        ? resultFromInvoice(op, "rejected", invoice, { claimed: false })
        : rejectedResult(op, { claimed: false }),
    );
  }
  await runBatch(db, op.opId, [
    {
      sql: `INSERT INTO reminder_claims
              (id, user_id, invoice_id, channel, day_key, created_at)
            SELECT ?, ?, ?, ?, ?, ?
            WHERE EXISTS (
              SELECT 1 FROM invoices
              WHERE id = ? AND user_id = ? AND status = 'sent'
                AND paid_minor < total_minor
            )
            AND NOT EXISTS (SELECT 1 FROM reminder_claims WHERE id = ?)
            ON CONFLICT(user_id, invoice_id, channel, day_key) DO NOTHING`,
      params: [
        op.opId, userId, op.entityId, channel, dayKey, now,
        op.entityId, userId,
        op.opId,
      ],
    },
    {
      sql: `UPDATE invoices
            SET last_reminded_at = ?, version = version + 1, updated_at = ?,
                claim_token = ?
            WHERE id = ? AND user_id = ? AND claim_token IS NOT ?
              AND EXISTS (SELECT 1 FROM reminder_claims WHERE id = ?)`,
      params: [now, now, op.opId, op.entityId, userId, op.opId, op.opId],
    },
    invoiceChangeStatement(op.entityId, op.opId),
    invoiceFinishStatement(op, userId, { claimed: true }),
  ]);

  const stored = await storedResult(db, op.opId);
  if (stored) return stored;
  const invoice = await invoiceById(db, userId, op.entityId);
  if (!invoice) return finishOp(db, op.opId, rejectedResult(op, { claimed: false }));
  // Already reminded today (another device won) or already paid.
  return finishOp(
    db,
    op.opId,
    resultFromInvoice(op, "rejected", invoice, { claimed: false }),
  );
}

export interface ServerInvoiceDashboard extends InvoiceDashboard {
  today: string;
  timeZone: string;
}

/** Dashboard buckets in SQL, day/month keys in the caller's timezone. */
export async function invoiceDashboardServer(
  db: ServerDb,
  userId: string,
  opts: { now?: number; timeZone?: string } = {},
): Promise<ServerInvoiceDashboard> {
  const now = opts.now ?? Date.now();
  const timeZone = resolveTimeZone(opts.timeZone);
  const today = dayKeyInTimeZone(now, timeZone);
  const month = monthKeyInTimeZone(now, timeZone);
  const income = await db.get<{ s: number }>(
    `SELECT COALESCE(SUM(amount_minor), 0) AS s FROM payments
     WHERE user_id = ? AND month_key = ?`,
    [userId, month],
  );
  const sums = await db.get<{
    due: number;
    overdue: number;
    drafts: number;
    overdue_count: number;
  }>(
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'sent' AND due_day >= ?
         THEN total_minor - paid_minor ELSE 0 END), 0) AS due,
       COALESCE(SUM(CASE WHEN status = 'sent' AND due_day < ?
         THEN total_minor - paid_minor ELSE 0 END), 0) AS overdue,
       COALESCE(SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END), 0) AS drafts,
       COALESCE(SUM(CASE WHEN status = 'sent' AND due_day < ?
         AND paid_minor < total_minor THEN 1 ELSE 0 END), 0) AS overdue_count
     FROM invoices WHERE user_id = ? AND tombstone = 0`,
    [today, today, today, userId],
  );
  return {
    monthIncomeMinor: income?.s ?? 0,
    dueMinor: sums?.due ?? 0,
    overdueMinor: sums?.overdue ?? 0,
    draftCount: sums?.drafts ?? 0,
    overdueCount: sums?.overdue_count ?? 0,
    today,
    timeZone,
  };
}
