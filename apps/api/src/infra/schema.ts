import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Better Auth tables (drizzle adapter, sqlite provider). */
export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" })
    .notNull()
    .default(false),
  image: text("image"),
  /** RBAC role, enforced server-side. Never accepted from the client. */
  role: text("role", { enum: ["member", "admin"] }).notNull().default("member"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const session = sqliteTable("session", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: integer("access_token_expires_at", {
    mode: "timestamp",
  }),
  refreshTokenExpiresAt: integer("refresh_token_expires_at", {
    mode: "timestamp",
  }),
  scope: text("scope"),
  password: text("password"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const verification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp" }),
  updatedAt: integer("updated_at", { mode: "timestamp" }),
});

/** Example domain: bookable slots with atomic capacity claims. */
export const slots = sqliteTable("slots", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  startsAt: integer("starts_at").notNull(),
  capacity: integer("capacity").notNull(),
  taken: integer("taken").notNull().default(0),
  /** opId that last claimed a seat (atomic-batch status derivation). */
  lastClaimOp: text("last_claim_op"),
});

export const bookings = sqliteTable("bookings", {
  id: text("id").primaryKey(),
  slotId: text("slot_id").notNull(),
  userId: text("user_id").notNull(),
  title: text("title").notNull(),
  status: text("status", { enum: ["confirmed", "rejected", "cancelled"] })
    .notNull(),
  version: integer("version").notNull().default(1),
  tombstone: integer("tombstone").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
  /** opId that last transitioned this row (atomic-batch guard). */
  claimToken: text("claim_token"),
});

/** Idempotency ledger: one row per client opId, claimed before acting. */
export const appliedOps = sqliteTable("applied_ops", {
  opId: text("op_id").primaryKey(),
  userId: text("user_id").notNull(),
  resultJson: text("result_json"),
  createdAt: integer("created_at").notNull(),
});

/** Append-only change feed; seq is the pull cursor (server_seq). */
export const changes = sqliteTable("changes", {
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  userId: text("user_id").notNull(),
  entityId: text("entity_id").notNull(),
  payloadJson: text("payload_json").notNull(),
});

export const pushTokens = sqliteTable("push_tokens", {
  token: text("token").primaryKey(),
  userId: text("user_id").notNull(),
  platform: text("platform").notNull(),
  updatedAt: integer("updated_at").notNull(),
});


/** Invoice example: clients/invoices/payments/reminder claims/counters. */
export const clients = sqliteTable("clients", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  name: text("name").notNull(),
  phone: text("phone").notNull().default(""),
  version: integer("version").notNull().default(1),
  tombstone: integer("tombstone").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
  claimToken: text("claim_token"),
});

export const invoiceCounters = sqliteTable("invoice_counters", {
  userId: text("user_id").primaryKey(),
  nextNumber: integer("next_number").notNull().default(1),
  lastClaimOp: text("last_claim_op"),
});

export const invoices = sqliteTable("invoices", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  clientId: text("client_id").notNull(),
  /** Final number, allocated atomically per user (UNIQUE(user_id, number)). */
  number: integer("number").notNull(),
  localNumber: integer("local_number"),
  status: text("status", { enum: ["draft", "sent", "paid", "cancelled"] })
    .notNull()
    .default("draft"),
  linesJson: text("lines_json").notNull(),
  discountBps: integer("discount_bps").notNull().default(0),
  taxBps: integer("tax_bps").notNull().default(0),
  subtotalMinor: integer("subtotal_minor").notNull(),
  discountMinor: integer("discount_minor").notNull().default(0),
  taxMinor: integer("tax_minor").notNull().default(0),
  totalMinor: integer("total_minor").notNull(),
  paidMinor: integer("paid_minor").notNull().default(0),
  dueDay: text("due_day").notNull(),
  currency: text("currency").notNull().default("EGP"),
  lastRemindedAt: integer("last_reminded_at"),
  version: integer("version").notNull().default(1),
  tombstone: integer("tombstone").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  claimToken: text("claim_token"),
});

export const payments = sqliteTable("payments", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  invoiceId: text("invoice_id").notNull(),
  amountMinor: integer("amount_minor").notNull(),
  method: text("method").notNull().default("cash"),
  idempotencyKey: text("idempotency_key").notNull(),
  createdOp: text("created_op").notNull(),
  dayKey: text("day_key").notNull(),
  monthKey: text("month_key").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const reminderClaims = sqliteTable("reminder_claims", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  invoiceId: text("invoice_id").notNull(),
  channel: text("channel").notNull().default("whatsapp"),
  dayKey: text("day_key").notNull(),
  createdAt: integer("created_at").notNull(),
});

/** Better Auth rate-limit storage (database-backed, not per-isolate). */
export const rateLimit = sqliteTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: integer("last_request").notNull(),
});

/** RPC fixed-window rate-limit counters (adapters/http.ts). */
export const rpcRateLimits = sqliteTable("rpc_rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  windowStart: integer("window_start").notNull(),
});

export const schema = {
  rateLimit,
  user,
  session,
  account,
  verification,
  slots,
  bookings,
  appliedOps,
  changes,
  pushTokens,
  clients,
  invoiceCounters,
  invoices,
  payments,
  reminderClaims,
};
