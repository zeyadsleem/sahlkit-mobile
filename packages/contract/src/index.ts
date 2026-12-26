import { oc } from "@orpc/contract";
import { z } from "zod";

/**
 * Shared oRPC contract — the single source of truth for mobile <-> API.
 * No ad-hoc fetch anywhere: mobile uses @orpc/client against this contract,
 * the API implements it with @orpc/server.
 *
 * Money on the wire is integer minor units (piasters); percentages are
 * integer basis points; quantities are milli-units (qty x1000). Day keys
 * are `YYYY-MM-DD` in the client's timezone. See @sahlkit/core.
 */

/**
 * Release/upgrade contract (docs/RELEASE.md). The wire contract carries
 * an integer major version; the mobile client sends it on every RPC as
 * `x-sahlkit-contract-version` (plus `x-sahlkit-client-version` for
 * logs/support). The API serves [MIN_SUPPORTED, CURRENT] and answers
 * 426 upgrade_required outside that window — never a silent misparse.
 * Bump CURRENT only on a breaking wire change; raise MIN_SUPPORTED only
 * when old clients may no longer sync (they keep working local-first).
 */
export const API_CONTRACT_VERSION = 1;
export const MIN_SUPPORTED_CONTRACT_VERSION = 1;
export const CONTRACT_VERSION_HEADER = "x-sahlkit-contract-version";
export const CLIENT_VERSION_HEADER = "x-sahlkit-client-version";

export const bookingStatusSchema = z.enum([
  "pending",
  "confirmed",
  "rejected",
  "cancelled",
]);
export type BookingStatus = z.infer<typeof bookingStatusSchema>;

/** Stored invoice status; `overdue` is derived on read, never stored. */
export const invoiceStatusSchema = z.enum([
  "draft",
  "sent",
  "paid",
  "cancelled",
]);
export type InvoiceStatus = z.infer<typeof invoiceStatusSchema>;

/** Status carried by a sync result/change, across entity kinds. */
export const entityStatusSchema = z.enum([
  "pending",
  "confirmed",
  "rejected",
  "cancelled",
  "draft",
  "sent",
  "paid",
]);
export type EntityStatus = z.infer<typeof entityStatusSchema>;

export const invoiceLineSchema = z.object({
  description: z.string().min(1).max(300),
  qtyMilli: z.number().int().min(1).max(10_000_000),
  unitPriceMinor: z.number().int().min(0).max(1_000_000_000),
});
export type InvoiceLineInput = z.infer<typeof invoiceLineSchema>;

const dayKeySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** One outbox operation pushed by a client. `opId` is the idempotency key. */
export const syncOpSchema = z.object({
  opId: z.string().min(8),
  type: z.enum([
    "booking.create",
    "booking.cancel",
    "client.upsert",
    "invoice.create",
    "invoice.send",
    "invoice.pay",
    "invoice.remind",
  ]),
  entityId: z.string().min(1),
  /** Client version the op was based on (CAS guard on the server). */
  baseVersion: z.number().int().min(0),
  payload: z.object({
    // booking.*
    slotId: z.string().min(1).optional(),
    title: z.string().min(1).max(200).optional(),
    // client.upsert + invoice.create client snapshot
    clientId: z.string().min(1).optional(),
    clientName: z.string().min(1).max(200).optional(),
    clientPhone: z.string().max(32).optional(),
    // invoice.create (server recomputes totals from lines; never trusts
    // client totals, and assigns the final invoice number atomically)
    lines: z.array(invoiceLineSchema).min(1).max(100).optional(),
    discountBps: z.number().int().min(0).max(10_000).optional(),
    taxBps: z.number().int().min(0).max(10_000).optional(),
    dueDay: dayKeySchema.optional(),
    currency: z.string().length(3).optional(),
    localNumber: z.number().int().min(1).optional(),
    // invoice.pay (opId is the payment idempotency key)
    paymentId: z.string().min(1).optional(),
    amountMinor: z.number().int().min(1).optional(),
    method: z.enum(["cash", "instapay", "wallet", "bank", "other"]).optional(),
    // invoice.remind (one claim per invoice/channel/day, claimed in SQL)
    channel: z.enum(["whatsapp", "sms", "email"]).optional(),
    dayKey: dayKeySchema.optional(),
    timeZone: z.string().min(1).max(64).optional(),
  }),
  createdAt: z.number().int(),
});
export type SyncOp = z.infer<typeof syncOpSchema>;
export type SyncOpType = SyncOp["type"];

export const syncOpResultSchema = z.object({
  opId: z.string(),
  entityId: z.string(),
  outcome: z.enum([
    "applied", // server accepted the op
    "duplicate", // same opId seen before; original result replayed
    "rejected", // conditional claim lost (slot full / overpay / already reminded)
    "conflict", // baseVersion stale or key reused with a different payload
  ]),
  status: entityStatusSchema,
  version: z.number().int(),
  serverSeq: z.number().int(),
  /** invoice.create/pay: server-assigned number + money state after the op. */
  invoiceNumber: z.number().int().min(1).optional(),
  totalMinor: z.number().int().min(0).optional(),
  paidMinor: z.number().int().min(0).optional(),
  /** invoice.remind: true only for the request that claimed the day. */
  claimed: z.boolean().optional(),
});
export type SyncOpResult = z.infer<typeof syncOpResultSchema>;

export const changeSchema = z.object({
  serverSeq: z.number().int(),
  entity: z.enum(["booking", "client", "invoice"]),
  entityId: z.string(),
  status: entityStatusSchema,
  version: z.number().int(),
  tombstone: z.boolean(),
  updatedAt: z.number().int(),
  // booking
  slotId: z.string().optional(),
  title: z.string().optional(),
  // client
  clientName: z.string().optional(),
  clientPhone: z.string().optional(),
  // invoice
  clientId: z.string().optional(),
  invoiceNumber: z.number().int().min(1).optional(),
  lines: z.array(invoiceLineSchema).optional(),
  discountBps: z.number().int().min(0).optional(),
  taxBps: z.number().int().min(0).optional(),
  subtotalMinor: z.number().int().min(0).optional(),
  discountMinor: z.number().int().min(0).optional(),
  taxMinor: z.number().int().min(0).optional(),
  totalMinor: z.number().int().min(0).optional(),
  paidMinor: z.number().int().min(0).optional(),
  dueDay: dayKeySchema.optional(),
  currency: z.string().length(3).optional(),
});
export type Change = z.infer<typeof changeSchema>;

export const slotSchema = z.object({
  id: z.string(),
  title: z.string(),
  startsAt: z.number().int(),
  capacity: z.number().int().min(0),
  taken: z.number().int().min(0),
});
export type Slot = z.infer<typeof slotSchema>;

export const contract = {
  health: oc
    .input(z.object({}).optional())
    .output(
      z.object({
        ok: z.boolean(),
        authEnabled: z.boolean(),
        contractVersion: z.number().int(),
        minContractVersion: z.number().int(),
      }),
    ),
  slots: {
    list: oc
      .input(z.object({}).optional())
      .output(z.object({ slots: z.array(slotSchema) })),
    /** Admin-only (RBAC enforced in the API, not by hiding UI). */
    create: oc
      .input(
        z.object({
          title: z.string().min(1).max(200),
          startsAt: z.number().int(),
          capacity: z.number().int().min(1).max(10_000),
        }),
      )
      .output(z.object({ slot: slotSchema })),
  },
  sync: {
    push: oc
      .input(z.object({ ops: z.array(syncOpSchema).max(100) }))
      .output(z.object({ results: z.array(syncOpResultSchema) })),
    pull: oc
      .input(z.object({ sinceSeq: z.number().int().min(0) }))
      .output(
        z.object({
          changes: z.array(changeSchema),
          latestSeq: z.number().int(),
        }),
      ),
  },
  invoices: {
    /**
     * Server-side dashboard (income this month / due / overdue) in the
     * caller's timezone. The app computes the same buckets locally for
     * offline use; this endpoint is the cross-device truth + the Effect
     * service reference for read models.
     */
    dashboard: oc
      .input(
        z
          .object({ timeZone: z.string().min(1).max(64).optional() })
          .optional(),
      )
      .output(
        z.object({
          monthIncomeMinor: z.number().int().min(0),
          dueMinor: z.number().int().min(0),
          overdueMinor: z.number().int().min(0),
          draftCount: z.number().int().min(0),
          overdueCount: z.number().int().min(0),
          today: dayKeySchema,
          timeZone: z.string(),
        }),
      ),
  },
  devices: {
    registerPushToken: oc
      .input(
        z.object({
          token: z.string().min(1),
          platform: z.enum(["ios", "android", "web"]),
        }),
      )
      .output(z.object({ ok: z.boolean() })),
    /** Called on sign-out so a shared device stops receiving the previous
     *  account's notifications. Scoped to the caller's own tokens. */
    unregisterPushToken: oc
      .input(z.object({ token: z.string().min(1).max(512) }))
      .output(z.object({ ok: z.boolean() })),
    /** Sends a real push (Expo Push Service) to the caller's own devices.
     *  Proves the server sending path end to end; dead tokens are pruned. */
    sendTestPush: oc
      .input(z.object({}).optional())
      .output(
        z.object({
          ok: z.boolean(),
          sent: z.number().int().min(0),
          pruned: z.number().int().min(0),
        }),
      ),
  },
};

export type Contract = typeof contract;
