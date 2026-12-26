import {
  dayKeyInTimeZone,
  derivedInvoiceStatus,
  formatMoney,
  invoiceTotals,
  monthKeyInTimeZone,
  normalizeArabicSearch,
  remainingMinor,
  resolveTimeZone,
  searchArabic,
  whatsappLink,
  type InvoiceDashboard,
  type InvoiceLine,
  type InvoiceStatus,
  type StoredInvoiceStatus,
} from "@sahlkit/core";
import type { SqlDb } from "./engine";
import type { InboxLocal } from "./inbox";

/**
 * Local-first invoice example (Fatoraty lessons, offline-first):
 *
 * - Create works fully offline: the provisional local number is allocated
 *   by an atomic counter upsert inside the same transaction as the invoice
 *   row + outbox op; the server assigns the final number atomically on
 *   sync (same counter pattern server-side) and the result fills
 *   `server_number` in. Display prefers the server number.
 * - Payments are idempotent: UNIQUE(owner_id, idempotency_key) plus a
 *   guarded insert (`paid + amount <= total` inside the statement) — a
 *   double-tap, a replay, or two racing payments can never overpay or
 *   double-apply. A locally rejected payment burns no key. A payment the
 *   SERVER rejects (another device paid first) is kept as a `rejected`
 *   audit row and excluded from every total: the invariant is
 *   paid_minor = server_paid_minor (accepted, incl. other devices)
 *   + SUM(pending local payments). See engine applyPushResults.
 * - Status flow draft -> sent -> paid; `overdue` is derived from the due
 *   day in the owner's timezone, never stored.
 * - WhatsApp reminder: one claim per invoice/channel/calendar-day,
 *   claimed by INSERT ... ON CONFLICT DO NOTHING inside the transaction
 *   that queues the server claim op. Only the winner gets the wa.me link.
 * - Every write = entity + outbox op in ONE transaction, owner-scoped.
 */

export interface LocalClient {
  id: string;
  name: string;
  phone: string;
  version: number;
  updatedAt: number;
}

export interface LocalInvoice {
  id: string;
  clientId: string;
  clientName: string;
  clientPhone: string;
  localNumber: number;
  serverNumber: number | null;
  /** Display number: server number once synced, local number before. */
  number: number;
  status: StoredInvoiceStatus;
  derivedStatus: InvoiceStatus;
  lines: InvoiceLine[];
  discountBps: number;
  taxBps: number;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  paidMinor: number;
  /** Server-accepted component of paidMinor (incl. other devices). */
  serverPaidMinor: number;
  /** Optimistic component: local payments with no server verdict yet. */
  pendingPaymentsMinor: number;
  /** Server-rejected local payments, retained but never counted. */
  rejectedPaymentsMinor: number;
  remainingMinor: number;
  dueDay: string;
  currency: string;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export type PaymentStatus = "pending" | "accepted" | "rejected";

export interface LocalPayment {
  id: string;
  invoiceId: string;
  amountMinor: number;
  method: string;
  idempotencyKey: string;
  /** pending counts optimistically; accepted is inside serverPaidMinor;
   *  rejected is an audit record only and counts nowhere. */
  status: PaymentStatus;
  createdAt: number;
  /** false when this call was an idempotent replay of an earlier payment. */
  created: boolean;
}

/** One cursor page of the local invoice list (newest first). */
export interface InvoicePage {
  items: LocalInvoice[];
  /** Opaque cursor for the next page; null when the list is exhausted. */
  nextCursor: string | null;
}

export type ReminderClaimResult =
  | { claimed: true; dayKey: string; link: string; message: string }
  | {
      claimed: false;
      dayKey: string;
      reason:
        | "already-reminded-today"
        | "already-paid"
        | "not-sent"
        | "not-found"
        | "disabled"
        | "no-phone";
      link: string;
      message: string;
    };

/** Thrown when a payment guard rejects (overpay / paid / not sent). */
export class PaymentRejectedError extends Error {
  readonly code = "PAYMENT_REJECTED";
  constructor(message: string) {
    super(message);
    this.name = "PaymentRejectedError";
  }
}

/** Same idempotency key reused with a different payload — never silent. */
export class IdempotencyConflictError extends Error {
  readonly code = "IDEMPOTENCY_CONFLICT";
  constructor(message: string) {
    super(message);
    this.name = "IdempotencyConflictError";
  }
}

interface ClientRow {
  id: string;
  name: string;
  phone: string;
  version: number;
  updated_at: number;
}

interface InvoiceRow {
  id: string;
  client_id: string;
  client_name: string | null;
  client_phone: string | null;
  local_number: number;
  server_number: number | null;
  status: StoredInvoiceStatus;
  lines_json: string;
  discount_bps: number;
  tax_bps: number;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  total_minor: number;
  paid_minor: number;
  server_paid_minor: number;
  pending_payments_minor: number;
  rejected_payments_minor: number;
  due_day: string;
  currency: string;
  search_key: string;
  version: number;
  created_at: number;
  updated_at: number;
}

const INVOICE_SELECT = `
  SELECT i.*, c.name AS client_name, c.phone AS client_phone,
    (SELECT COALESCE(SUM(p.amount_minor), 0) FROM payments p
      WHERE p.owner_id = i.owner_id AND p.invoice_id = i.id
        AND p.status = 'pending') AS pending_payments_minor,
    (SELECT COALESCE(SUM(p.amount_minor), 0) FROM payments p
      WHERE p.owner_id = i.owner_id AND p.invoice_id = i.id
        AND p.status = 'rejected') AS rejected_payments_minor
  FROM invoices i LEFT JOIN clients c ON c.id = i.client_id AND c.owner_id = i.owner_id`;

function toInvoice(row: InvoiceRow, today: string): LocalInvoice {
  return {
    id: row.id,
    clientId: row.client_id,
    clientName: row.client_name ?? "",
    clientPhone: row.client_phone ?? "",
    localNumber: row.local_number,
    serverNumber: row.server_number,
    number: row.server_number ?? row.local_number,
    status: row.status,
    derivedStatus: derivedInvoiceStatus({
      status: row.status,
      dueDay: row.due_day,
      today,
      totalMinor: row.total_minor,
      paidMinor: row.paid_minor,
    }),
    lines: JSON.parse(row.lines_json) as InvoiceLine[],
    discountBps: row.discount_bps,
    taxBps: row.tax_bps,
    subtotalMinor: row.subtotal_minor,
    discountMinor: row.discount_minor,
    taxMinor: row.tax_minor,
    totalMinor: row.total_minor,
    paidMinor: row.paid_minor,
    serverPaidMinor: row.server_paid_minor,
    pendingPaymentsMinor: row.pending_payments_minor,
    rejectedPaymentsMinor: row.rejected_payments_minor,
    remainingMinor: remainingMinor(row.total_minor, row.paid_minor),
    dueDay: row.due_day,
    currency: row.currency,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createInvoicesLocal(
  db: SqlDb,
  owner: () => string,
  inbox: InboxLocal,
) {
  function invoiceRow(id: string): InvoiceRow | undefined {
    return db.get<InvoiceRow>(
      `${INVOICE_SELECT} WHERE i.id = ? AND i.owner_id = ? AND i.tombstone = 0`,
      [id, owner()],
    );
  }

  function queueOp(input: {
    opId: string;
    type: string;
    entityId: string;
    baseVersion: number;
    payload: Record<string, unknown>;
    now: number;
  }): void {
    db.run(
      `INSERT INTO outbox (op_id, owner_id, type, entity_id, base_version, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.opId,
        owner(),
        input.type,
        input.entityId,
        input.baseVersion,
        JSON.stringify(input.payload),
        input.now,
      ],
    );
  }

  return {
    /** Create or update a client + queue client.upsert, one transaction. */
    upsertClient(input: {
      id: string;
      opId: string;
      name: string;
      phone?: string;
      now: number;
    }): LocalClient {
      return db.transaction(() => {
        const phone = input.phone ?? "";
        const searchKey = normalizeArabicSearch(`${input.name} ${phone}`);
        db.run(
          `INSERT INTO clients (id, owner_id, name, phone, search_key, version, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name, phone = excluded.phone,
             search_key = excluded.search_key,
             version = clients.version + 1, updated_at = excluded.updated_at
           WHERE clients.owner_id = excluded.owner_id`,
          [input.id, owner(), input.name, phone, searchKey, input.now],
        );
        const row = db.get<ClientRow>(
          "SELECT id, name, phone, version, updated_at FROM clients WHERE id = ? AND owner_id = ?",
          [input.id, owner()],
        );
        if (!row) throw new Error("client upsert failed (owner mismatch)");
        queueOp({
          opId: input.opId,
          type: "client.upsert",
          entityId: input.id,
          baseVersion: row.version - 1,
          payload: { clientName: input.name, clientPhone: phone },
          now: input.now,
        });
        return {
          id: row.id,
          name: row.name,
          phone: row.phone,
          version: row.version,
          updatedAt: row.updated_at,
        };
      });
    },

    listClients(search = ""): LocalClient[] {
      const rows = db.all<ClientRow & { search_key: string }>(
        // Tier-S cap (docs/performance.md): Arabic search normalizes in JS
        // over this capped, owner-scoped set — never an unbounded table.
        `SELECT id, name, phone, version, updated_at, search_key FROM clients
         WHERE owner_id = ? AND tombstone = 0 ORDER BY updated_at DESC LIMIT 1000`,
        [owner()],
      );
      const clients = rows.map((r) => ({
        id: r.id,
        name: r.name,
        phone: r.phone,
        version: r.version,
        updatedAt: r.updated_at,
        searchKey: r.search_key,
      }));
      return searchArabic(clients, search, (c) => c.searchKey).map(
        ({ searchKey: _searchKey, ...client }) => client,
      );
    },

    /**
     * Create a draft invoice offline. Local number allocation is an atomic
     * counter upsert in the same transaction — parallel creates can never
     * share a number, and a rollback never burns one. Replaying the same
     * invoice id returns the existing row without consuming a number.
     */
    createInvoice(input: {
      id: string;
      opId: string;
      clientId: string;
      lines: readonly InvoiceLine[];
      discountBps?: number;
      taxBps?: number;
      dueDay: string;
      currency?: string;
      now: number;
      timeZone?: string;
    }): LocalInvoice {
      const discountBps = input.discountBps ?? 0;
      const taxBps = input.taxBps ?? 0;
      const currency = (input.currency ?? "EGP").toUpperCase();
      const totals = invoiceTotals(input.lines, discountBps, taxBps);
      const today = dayKeyInTimeZone(input.now, resolveTimeZone(input.timeZone));
      return db.transaction(() => {
        const existing = invoiceRow(input.id);
        if (existing) return toInvoice(existing, today);

        const client = db.get<ClientRow>(
          "SELECT id, name, phone, version, updated_at FROM clients WHERE id = ? AND owner_id = ? AND tombstone = 0",
          [input.clientId, owner()],
        );
        if (!client) throw new Error("client not found for this owner");

        const counter = db.get<{ value: number }>(
          `INSERT INTO counters (owner_id, kind, value) VALUES (?, 'invoice', 1)
           ON CONFLICT(owner_id, kind) DO UPDATE SET value = value + 1
           RETURNING value`,
          [owner()],
        );
        if (!counter) throw new Error("invoice counter allocation failed");
        const localNumber = counter.value;

        const searchKey = normalizeArabicSearch(
          [
            client.name,
            client.phone,
            String(localNumber),
            ...input.lines.map((l) => l.description),
          ].join(" "),
        );
        db.run(
          `INSERT INTO invoices
             (id, owner_id, client_id, local_number, server_number, status,
              lines_json, discount_bps, tax_bps, subtotal_minor, discount_minor,
              tax_minor, total_minor, paid_minor, due_day, currency, search_key,
              version, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, 'draft', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0, ?, ?)`,
          [
            input.id, owner(), input.clientId, localNumber,
            JSON.stringify(input.lines), discountBps, taxBps,
            totals.subtotalMinor, totals.discountMinor, totals.taxMinor,
            totals.totalMinor, input.dueDay, currency, searchKey,
            input.now, input.now,
          ],
        );
        queueOp({
          opId: input.opId,
          type: "invoice.create",
          entityId: input.id,
          baseVersion: 0,
          payload: {
            clientId: input.clientId,
            clientName: client.name,
            clientPhone: client.phone,
            lines: input.lines,
            discountBps,
            taxBps,
            dueDay: input.dueDay,
            currency,
            localNumber,
          },
          now: input.now,
        });
        inbox.notify({
          id: `ntf_${input.id}_created`,
          dedupeKey: `invoice-created:${input.id}`,
          category: "invoice",
          title: `فاتورة جديدة رقم ${localNumber}`,
          body: `${client.name} — ${formatMoney(totals.totalMinor, { currency })}`,
          now: input.now,
        });
        const row = invoiceRow(input.id);
        if (!row) throw new Error("invoice insert failed");
        return toInvoice(row, today);
      });
    },

    /** draft -> sent conditional transition + outbox op. False if not draft. */
    sendInvoice(input: { id: string; opId: string; now: number }): boolean {
      return db.transaction(() => {
        const row = invoiceRow(input.id);
        if (!row) return false;
        const updated = db.run(
          `UPDATE invoices SET status = 'sent', updated_at = ?
           WHERE id = ? AND owner_id = ? AND status = 'draft'`,
          [input.now, input.id, owner()],
        );
        if (updated.changes !== 1) return false;
        queueOp({
          opId: input.opId,
          type: "invoice.send",
          entityId: input.id,
          baseVersion: row.version,
          payload: {},
          now: input.now,
        });
        return true;
      });
    },

    /**
     * Record a payment idempotently. The guard lives inside the INSERT:
     * the invoice must be sent (overdue is derived from sent), belong to
     * the owner, and `paid + amount <= total`. The invoice row is updated
     * only when THIS payment row exists. Replay of the same key with the
     * same payload returns the original; a different payload conflicts.
     */
    recordPayment(input: {
      id: string;
      /** Idempotency key; also the outbox opId pushed to the server. */
      idempotencyKey: string;
      invoiceId: string;
      amountMinor: number;
      method?: string;
      now: number;
      timeZone?: string;
    }): LocalPayment {
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
        throw new PaymentRejectedError("amount must be a positive integer of minor units");
      }
      const method = input.method ?? "cash";
      const timeZone = resolveTimeZone(input.timeZone);
      return db.transaction(() => {
        const existing = db.get<{
          id: string;
          invoice_id: string;
          amount_minor: number;
          method: string;
          status: PaymentStatus;
          created_at: number;
        }>(
          `SELECT id, invoice_id, amount_minor, method, status, created_at
           FROM payments WHERE owner_id = ? AND idempotency_key = ?`,
          [owner(), input.idempotencyKey],
        );
        if (existing) {
          if (
            existing.invoice_id !== input.invoiceId ||
            existing.amount_minor !== input.amountMinor ||
            existing.method !== method
          ) {
            throw new IdempotencyConflictError(
              "نفس مفتاح العملية اتستخدم قبل كده ببيانات مختلفة",
            );
          }
          if (existing.status === "rejected") {
            // Replay of a server-rejected payment replays the rejection:
            // the retained audit row must never silently count again.
            // A corrected payment needs a fresh idempotency key.
            throw new PaymentRejectedError(
              "الدفعة دي اترفضت من الخادم قبل كده ومش محسوبة",
            );
          }
          return {
            id: existing.id,
            invoiceId: existing.invoice_id,
            amountMinor: existing.amount_minor,
            method: existing.method,
            idempotencyKey: input.idempotencyKey,
            status: existing.status,
            createdAt: existing.created_at,
            created: false,
          };
        }

        const inserted = db.run(
          `INSERT INTO payments
             (id, owner_id, invoice_id, amount_minor, method, idempotency_key,
              status, day_key, month_key, created_at)
           SELECT ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?
           WHERE EXISTS (
             SELECT 1 FROM invoices
             WHERE id = ? AND owner_id = ? AND status = 'sent'
               AND paid_minor + ? <= total_minor AND total_minor > 0
           )
           ON CONFLICT(owner_id, idempotency_key) DO NOTHING`,
          [
            input.id, owner(), input.invoiceId, input.amountMinor, method,
            input.idempotencyKey,
            dayKeyInTimeZone(input.now, timeZone),
            monthKeyInTimeZone(input.now, timeZone),
            input.now,
            input.invoiceId, owner(), input.amountMinor,
          ],
        );
        if (inserted.changes !== 1) {
          throw new PaymentRejectedError(
            "الدفعة أكبر من المتبقي أو الفاتورة مش مرسلة/مدفوعة",
          );
        }
        const invoice = invoiceRow(input.invoiceId);
        // Recompute from the invariant (accepted + pending), never += :
        // a stale paid_minor can then never drift from the payment rows.
        db.run(
          `UPDATE invoices
           SET paid_minor = server_paid_minor + (
                 SELECT COALESCE(SUM(amount_minor), 0) FROM payments
                 WHERE owner_id = invoices.owner_id
                   AND invoice_id = invoices.id AND status = 'pending'),
               status = CASE
                 WHEN server_paid_minor + (
                   SELECT COALESCE(SUM(amount_minor), 0) FROM payments
                   WHERE owner_id = invoices.owner_id
                     AND invoice_id = invoices.id AND status = 'pending')
                   >= total_minor THEN 'paid'
                 ELSE status END,
               updated_at = ?
           WHERE id = ? AND owner_id = ?
             AND EXISTS (SELECT 1 FROM payments WHERE id = ?)`,
          [input.now, input.invoiceId, owner(), input.id],
        );
        queueOp({
          opId: input.idempotencyKey,
          type: "invoice.pay",
          entityId: input.invoiceId,
          baseVersion: invoice?.version ?? 0,
          payload: {
            paymentId: input.id,
            amountMinor: input.amountMinor,
            method,
            timeZone,
          },
          now: input.now,
        });
        inbox.notify({
          id: `ntf_${input.id}`,
          dedupeKey: `payment:${input.id}`,
          category: "payment",
          title: "تم استلام دفعة",
          body: formatMoney(input.amountMinor, {
            currency: invoice?.currency ?? "EGP",
          }),
          now: input.now,
        });
        return {
          id: input.id,
          invoiceId: input.invoiceId,
          amountMinor: input.amountMinor,
          method,
          idempotencyKey: input.idempotencyKey,
          status: "pending" as const,
          createdAt: input.now,
          created: true,
        };
      });
    },

    /**
     * Claim today's WhatsApp reminder for an invoice. Exactly one caller
     * per invoice/day wins (unique constraint inside the transaction);
     * only the winner receives the ready-to-tap wa.me link. The server
     * claim is queued as an outbox op for the cross-device record.
     */
    claimWhatsAppReminder(input: {
      id: string;
      opId: string;
      invoiceId: string;
      now: number;
      timeZone?: string;
    }): ReminderClaimResult {
      const timeZone = resolveTimeZone(input.timeZone);
      const dayKey = dayKeyInTimeZone(input.now, timeZone);
      if (!inbox.isNotificationEnabled("reminder", "whatsapp")) {
        return { claimed: false, dayKey, reason: "disabled", link: "", message: "" };
      }
      return db.transaction(() => {
        const row = invoiceRow(input.invoiceId);
        if (!row) {
          return { claimed: false, dayKey, reason: "not-found", link: "", message: "" } as const;
        }
        const remaining = remainingMinor(row.total_minor, row.paid_minor);
        const number = row.server_number ?? row.local_number;
        const message =
          `تذكير ودي بفاتورة رقم ${number} بمبلغ ` +
          `${formatMoney(remaining, { currency: row.currency })}، ` +
          `الاستحقاق ${row.due_day}. شكرًا لحضرتك.`;
        const link = whatsappLink(row.client_phone ?? "", message);
        if (row.status === "paid" || remaining === 0) {
          return { claimed: false, dayKey, reason: "already-paid", link, message } as const;
        }
        if (row.status !== "sent") {
          return { claimed: false, dayKey, reason: "not-sent", link, message } as const;
        }
        if (!link) {
          return { claimed: false, dayKey, reason: "no-phone", link, message } as const;
        }
        const inserted = db.run(
          `INSERT INTO reminder_claims (id, owner_id, invoice_id, channel, day_key, created_at)
           SELECT ?, ?, ?, 'whatsapp', ?, ?
           WHERE EXISTS (
             SELECT 1 FROM invoices
             WHERE id = ? AND owner_id = ? AND status = 'sent'
               AND paid_minor < total_minor
           )
           ON CONFLICT(owner_id, invoice_id, channel, day_key) DO NOTHING`,
          [
            input.id, owner(), input.invoiceId, dayKey, input.now,
            input.invoiceId, owner(),
          ],
        );
        if (inserted.changes !== 1) {
          return {
            claimed: false, dayKey, reason: "already-reminded-today", link, message,
          } as const;
        }
        queueOp({
          opId: input.opId,
          type: "invoice.remind",
          entityId: input.invoiceId,
          baseVersion: row.version,
          payload: { channel: "whatsapp", dayKey, timeZone },
          now: input.now,
        });
        inbox.notify({
          id: `ntf_remind_${input.invoiceId}_${dayKey}`,
          dedupeKey: `reminder:${input.invoiceId}:${dayKey}`,
          category: "reminder",
          title: `تذكير واتساب — فاتورة ${number}`,
          body: message,
          now: input.now,
        });
        return { claimed: true, dayKey, link, message } as const;
      });
    },

    /**
     * Cursor-paginated invoice list, newest first, over
     * invoices_owner_created_idx (owner_id, tombstone, created_at DESC,
     * id DESC). The (created_at, id) cursor is stable under inserts of
     * newer invoices and under created_at ties — pages never duplicate
     * or skip. Arabic search still normalizes in JS, so a searched page
     * scans indexed batches until it fills (or the list ends); the
     * cursor always resumes after the last RETURNED row.
     */
    listInvoicesPage(
      input: {
        search?: string;
        /** Page size, 1..200 (default 50). */
        limit?: number;
        cursor?: string | null;
        now?: number;
        timeZone?: string;
      } = {},
    ): InvoicePage {
      const limit = input.limit ?? 50;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
        throw new RangeError(`invoice page limit must be 1..200, got ${limit}`);
      }
      const today = dayKeyInTimeZone(
        input.now ?? Date.now(),
        resolveTimeZone(input.timeZone),
      );
      let cursor: { createdAt: number; id: string } | null = null;
      if (input.cursor) {
        try {
          const parsed = JSON.parse(input.cursor) as unknown;
          if (
            !Array.isArray(parsed) ||
            typeof parsed[0] !== "number" ||
            typeof parsed[1] !== "string"
          ) {
            throw new Error("bad cursor shape");
          }
          cursor = { createdAt: parsed[0], id: parsed[1] };
        } catch {
          throw new RangeError("invalid invoice page cursor");
        }
      }
      const search = input.search ?? "";
      const items: LocalInvoice[] = [];
      let scanCursor = cursor;
      let exhausted = false;
      // Without search one batch of limit+1 settles hasMore. With search
      // keep scanning batches until limit+1 matches or the table ends.
      while (items.length <= limit && !exhausted) {
        const batchSize = search ? 200 : limit + 1;
        const rows = db.all<InvoiceRow>(
          `${INVOICE_SELECT}
           WHERE i.owner_id = ? AND i.tombstone = 0
             AND (? IS NULL OR i.created_at < ? OR (i.created_at = ? AND i.id < ?))
           ORDER BY i.created_at DESC, i.id DESC
           LIMIT ?`,
          [
            owner(),
            scanCursor?.createdAt ?? null,
            scanCursor?.createdAt ?? null,
            scanCursor?.createdAt ?? null,
            scanCursor?.id ?? null,
            batchSize,
          ],
        );
        if (rows.length < batchSize) exhausted = true;
        const last = rows[rows.length - 1];
        if (last) scanCursor = { createdAt: last.created_at, id: last.id };
        const mapped = rows.map((row) => toInvoice(row, today));
        const searchKeyOf = new Map(rows.map((r) => [r.id, r.search_key]));
        const matched = searchArabic(mapped, search, (invoice) =>
          [
            searchKeyOf.get(invoice.id) ?? "",
            String(invoice.number),
            invoice.clientName,
          ].join(" "),
        );
        items.push(...matched);
        if (!search) break;
      }
      const page = items.slice(0, limit);
      const lastItem = page[page.length - 1];
      const hasMore = items.length > limit;
      return {
        items: page,
        nextCursor:
          hasMore && lastItem
            ? JSON.stringify([lastItem.createdAt, lastItem.id])
            : null,
      };
    },

    /**
     * First page only (max 200) — kept for callers that need a bounded
     * snapshot. Lists that can grow must use listInvoicesPage.
     */
    listInvoices(input: { search?: string; now?: number; timeZone?: string } = {}): LocalInvoice[] {
      return this.listInvoicesPage({ ...input, limit: 200 }).items;
    },

    getInvoice(id: string, now = Date.now(), timeZone?: string): LocalInvoice | undefined {
      const row = invoiceRow(id);
      if (!row) return undefined;
      return toInvoice(row, dayKeyInTimeZone(now, resolveTimeZone(timeZone)));
    },

    /** All local payments for an invoice, rejected audit rows included. */
    listPayments(invoiceId: string): LocalPayment[] {
      return db
        .all<{
          id: string;
          amount_minor: number;
          method: string;
          idempotency_key: string;
          status: PaymentStatus;
          created_at: number;
        }>(
          `SELECT id, amount_minor, method, idempotency_key, status, created_at
           FROM payments WHERE owner_id = ? AND invoice_id = ?
           ORDER BY created_at ASC, id ASC LIMIT 500`,
          [owner(), invoiceId],
        )
        .map((r) => ({
          id: r.id,
          invoiceId,
          amountMinor: r.amount_minor,
          method: r.method,
          idempotencyKey: r.idempotency_key,
          status: r.status,
          createdAt: r.created_at,
          created: true,
        }));
    },

    /**
     * Dashboard buckets in SQL (income this month / due / overdue), with
     * day/month keys in the owner's timezone. Mirrors the pure
     * invoiceDashboard() spec in @sahlkit/core.
     */
    invoiceDashboard(input: { now?: number; timeZone?: string } = {}): InvoiceDashboard {
      const now = input.now ?? Date.now();
      const timeZone = resolveTimeZone(input.timeZone);
      const today = dayKeyInTimeZone(now, timeZone);
      const month = monthKeyInTimeZone(now, timeZone);
      // Month income counts this device's pending (optimistic) +
      // accepted payments; a server-rejected payment is not income.
      // Payments accepted from other devices have no local row — the
      // server dashboard is the cross-device income truth.
      const income = db.get<{ s: number }>(
        `SELECT COALESCE(SUM(amount_minor), 0) AS s FROM payments
         WHERE owner_id = ? AND month_key = ?
           AND status IN ('pending', 'accepted')`,
        [owner(), month],
      );
      const sums = db.get<{ due: number; overdue: number; drafts: number; overdue_count: number }>(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'sent' AND due_day >= ?
             THEN total_minor - paid_minor ELSE 0 END), 0) AS due,
           COALESCE(SUM(CASE WHEN status = 'sent' AND due_day < ?
             THEN total_minor - paid_minor ELSE 0 END), 0) AS overdue,
           COALESCE(SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END), 0) AS drafts,
           COALESCE(SUM(CASE WHEN status = 'sent' AND due_day < ?
             AND paid_minor < total_minor THEN 1 ELSE 0 END), 0) AS overdue_count
         FROM invoices WHERE owner_id = ? AND tombstone = 0`,
        [today, today, today, owner()],
      );
      return {
        monthIncomeMinor: income?.s ?? 0,
        dueMinor: sums?.due ?? 0,
        overdueMinor: sums?.overdue ?? 0,
        draftCount: sums?.drafts ?? 0,
        overdueCount: sums?.overdue_count ?? 0,
      };
    },

    /**
     * Surface overdue invoices in the inbox, deduped per invoice+due day
     * so re-running on every screen load never duplicates. Returns how
     * many new entries landed.
     */
    refreshOverdueNotifications(input: { now?: number; timeZone?: string } = {}): number {
      const now = input.now ?? Date.now();
      const today = dayKeyInTimeZone(now, resolveTimeZone(input.timeZone));
      const rows = db.all<InvoiceRow>(
        `${INVOICE_SELECT}
         WHERE i.owner_id = ? AND i.tombstone = 0 AND i.status = 'sent'
           AND i.due_day < ? AND i.paid_minor < i.total_minor
         ORDER BY i.due_day ASC, i.id ASC LIMIT 500`,
        [owner(), today],
      );
      let added = 0;
      for (const row of rows) {
        const number = row.server_number ?? row.local_number;
        const landed = inbox.notify({
          id: `ntf_overdue_${row.id}_${row.due_day}`,
          dedupeKey: `overdue:${row.id}:${row.due_day}`,
          category: "invoice",
          title: `فاتورة متأخرة رقم ${number}`,
          body:
            `${row.client_name ?? ""} — متبقي ` +
            formatMoney(remainingMinor(row.total_minor, row.paid_minor), {
              currency: row.currency,
            }),
          now,
        });
        if (landed) added += 1;
      }
      return added;
    },
  };
}

export type InvoicesLocal = ReturnType<typeof createInvoicesLocal>;
