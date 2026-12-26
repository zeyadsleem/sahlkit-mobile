import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createLocalStore,
  IdempotencyConflictError,
  PaymentRejectedError,
  type LocalStore,
  type SqlDb,
} from "../src/index";

function nodeDb(existing?: DatabaseSync): SqlDb & { raw: DatabaseSync } {
  const raw = existing ?? new DatabaseSync(":memory:");
  return {
    raw,
    run(sql, params = []) {
      if (params.length === 0 && sql.includes(";")) {
        raw.exec(sql);
        return { changes: 0 };
      }
      const res = raw.prepare(sql).run(...(params as never[]));
      return { changes: Number(res.changes) };
    },
    get<T>(sql: string, params: readonly unknown[] = []) {
      return raw.prepare(sql).get(...(params as never[])) as T | undefined;
    },
    all<T>(sql: string, params: readonly unknown[] = []) {
      return raw.prepare(sql).all(...(params as never[])) as T[];
    },
    transaction<T>(fn: () => T): T {
      raw.exec("BEGIN");
      try {
        const out = fn();
        raw.exec("COMMIT");
        return out;
      } catch (err) {
        raw.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

const NOW = Date.UTC(2026, 11, 25, 10, 0); // 2026-12-25 in Africa/Cairo
let store: LocalStore;

beforeEach(() => {
  store = createLocalStore(nodeDb());
  store.init();
  store.upsertClient({
    id: "cl_1",
    opId: "op_client_1",
    name: "شركة الأمل",
    phone: "01001234567",
    now: NOW,
  });
});

function createInvoice(n: number, overrides: Record<string, unknown> = {}) {
  return store.createInvoice({
    id: `inv_${n}`,
    opId: `op_inv_${n}`,
    clientId: "cl_1",
    lines: [{ description: "خدمة تصميم", qtyMilli: 1000, unitPriceMinor: 100_000 }],
    dueDay: "2026-12-30",
    now: NOW + n,
    ...overrides,
  });
}

function sentInvoice(n: number, overrides: Record<string, unknown> = {}) {
  const invoice = createInvoice(n, overrides);
  store.sendInvoice({ id: invoice.id, opId: `op_send_${n}`, now: NOW + 100 + n });
  return store.getInvoice(invoice.id, NOW)!;
}

describe("local invoice numbering (atomic counter)", () => {
  it("20 parallel creates get unique sequential local numbers 1..20", async () => {
    const invoices = await Promise.all(
      Array.from({ length: 20 }, (_, i) => Promise.resolve().then(() => createInvoice(i + 1))),
    );
    const numbers = invoices.map((i) => i.localNumber).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(store.outboxCounts().pending).toBe(21); // client + 20 invoices
  });

  it("replaying the same invoice id consumes no new number", () => {
    const first = createInvoice(1);
    const replay = createInvoice(1);
    expect(replay.localNumber).toBe(first.localNumber);
    expect(createInvoice(2).localNumber).toBe(2);
  });

  it("discount + tax totals are computed in minor units", () => {
    const invoice = createInvoice(1, {
      lines: [{ description: "x", qtyMilli: 2000, unitPriceMinor: 50_000 }],
      discountBps: 1000,
      taxBps: 1400,
    });
    expect(invoice.subtotalMinor).toBe(100_000);
    expect(invoice.discountMinor).toBe(10_000);
    expect(invoice.taxMinor).toBe(12_600);
    expect(invoice.totalMinor).toBe(102_600);
    expect(invoice.status).toBe("draft");
  });
});

describe("idempotent payments (double-pay races)", () => {
  it("same key replayed 10x applies once; edited payload conflicts", async () => {
    const invoice = sentInvoice(1);
    const payments = await Promise.all(
      Array.from({ length: 10 }, () =>
        Promise.resolve().then(() =>
          store.recordPayment({
            id: "pay_1",
            idempotencyKey: "op_pay_1",
            invoiceId: invoice.id,
            amountMinor: 40_000,
            now: NOW,
          }),
        ),
      ),
    );
    expect(payments.filter((p) => p.created)).toHaveLength(1);
    expect(store.getInvoice(invoice.id, NOW)?.paidMinor).toBe(40_000);
    expect(() =>
      store.recordPayment({
        id: "pay_2",
        idempotencyKey: "op_pay_1",
        invoiceId: invoice.id,
        amountMinor: 41_000,
        now: NOW,
      }),
    ).toThrow(IdempotencyConflictError);
  });

  it("two racing payments of 600 on a 1000 invoice: exactly one wins", async () => {
    const invoice = sentInvoice(1);
    const attempts = await Promise.allSettled([
      Promise.resolve().then(() =>
        store.recordPayment({
          id: "pay_a", idempotencyKey: "op_pay_a", invoiceId: invoice.id,
          amountMinor: 60_000, now: NOW,
        }),
      ),
      Promise.resolve().then(() =>
        store.recordPayment({
          id: "pay_b", idempotencyKey: "op_pay_b", invoiceId: invoice.id,
          amountMinor: 60_000, now: NOW,
        }),
      ),
    ]);
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((a) => a.status === "rejected")).toHaveLength(1);
    const after = store.getInvoice(invoice.id, NOW)!;
    expect(after.paidMinor).toBe(60_000);
    expect(after.status).toBe("sent");
    // The rejected key was not burned: a corrected amount reuses it.
    const loserKey = attempts[0]?.status === "rejected" ? "op_pay_a" : "op_pay_b";
    const loserId = attempts[0]?.status === "rejected" ? "pay_a" : "pay_b";
    store.recordPayment({
      id: loserId, idempotencyKey: loserKey, invoiceId: invoice.id,
      amountMinor: 40_000, now: NOW,
    });
    const paid = store.getInvoice(invoice.id, NOW)!;
    expect(paid.paidMinor).toBe(100_000);
    expect(paid.status).toBe("paid");
    expect(paid.derivedStatus).toBe("paid");
  });

  it("draft invoices cannot be paid; overpay is rejected", () => {
    const draft = createInvoice(1);
    expect(() =>
      store.recordPayment({
        id: "pay_1", idempotencyKey: "op_pay_1", invoiceId: draft.id,
        amountMinor: 100, now: NOW,
      }),
    ).toThrow(PaymentRejectedError);
    const sent = sentInvoice(2);
    expect(() =>
      store.recordPayment({
        id: "pay_2", idempotencyKey: "op_pay_2", invoiceId: sent.id,
        amountMinor: 100_001, now: NOW,
      }),
    ).toThrow(PaymentRejectedError);
  });
});

describe("status flow, overdue derivation, dashboard", () => {
  it("draft -> sent -> overdue (derived) and dashboard buckets", () => {
    const overdue = sentInvoice(1, { dueDay: "2026-12-20" });
    expect(overdue.derivedStatus).toBe("overdue");
    sentInvoice(2, { dueDay: "2027-01-05" });
    createInvoice(3);
    const paid = sentInvoice(4);
    store.recordPayment({
      id: "pay_4", idempotencyKey: "op_pay_4", invoiceId: paid.id,
      amountMinor: 100_000, now: NOW, timeZone: "Africa/Cairo",
    });
    const dashboard = store.invoiceDashboard({ now: NOW, timeZone: "Africa/Cairo" });
    expect(dashboard.monthIncomeMinor).toBe(100_000);
    expect(dashboard.dueMinor).toBe(100_000);
    expect(dashboard.overdueMinor).toBe(100_000);
    expect(dashboard.draftCount).toBe(1);
    expect(dashboard.overdueCount).toBe(1);
  });

  it("send is a conditional transition (second send is a no-op)", () => {
    const invoice = createInvoice(1);
    expect(store.sendInvoice({ id: invoice.id, opId: "op_s1", now: NOW })).toBe(true);
    expect(store.sendInvoice({ id: invoice.id, opId: "op_s2", now: NOW })).toBe(false);
  });
});

describe("WhatsApp reminder claim (once per day)", () => {
  it("10 parallel claims: exactly one wins with the wa.me link", async () => {
    const invoice = sentInvoice(1);
    const claims = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        Promise.resolve().then(() =>
          store.claimWhatsAppReminder({
            id: `rem_${i}`, opId: `op_rem_${i}`, invoiceId: invoice.id, now: NOW,
          }),
        ),
      ),
    );
    const winners = claims.filter((c) => c.claimed);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.link).toContain("https://wa.me/201001234567");
    // Next calendar day in Cairo: a fresh claim wins again.
    const tomorrow = store.claimWhatsAppReminder({
      id: "rem_next", opId: "op_rem_next", invoiceId: invoice.id,
      now: NOW + 24 * 60 * 60 * 1000,
    });
    expect(tomorrow.claimed).toBe(true);
  });

  it("paid invoices and disabled preference cannot claim", () => {
    const invoice = sentInvoice(1);
    store.recordPayment({
      id: "pay_1", idempotencyKey: "op_pay_1", invoiceId: invoice.id,
      amountMinor: 100_000, now: NOW,
    });
    const paidClaim = store.claimWhatsAppReminder({
      id: "rem_1", opId: "op_rem_1", invoiceId: invoice.id, now: NOW,
    });
    expect(paidClaim).toMatchObject({ claimed: false, reason: "already-paid" });

    const second = sentInvoice(2);
    store.setNotificationPref("reminder", "whatsapp", false);
    const disabled = store.claimWhatsAppReminder({
      id: "rem_2", opId: "op_rem_2", invoiceId: second.id, now: NOW,
    });
    expect(disabled).toMatchObject({ claimed: false, reason: "disabled" });
    // Disabling must not burn the day: re-enable and claim succeeds.
    store.setNotificationPref("reminder", "whatsapp", true);
    expect(
      store.claimWhatsAppReminder({
        id: "rem_3", opId: "op_rem_3", invoiceId: second.id, now: NOW,
      }).claimed,
    ).toBe(true);
  });
});

describe("clients, Arabic search, inbox + preferences", () => {
  it("search matches ة/ه and hamza variants instantly", () => {
    createInvoice(1);
    expect(store.listClients("شركه الامل")).toHaveLength(1);
    expect(store.listInvoices({ search: "خدمه تصميم", now: NOW })).toHaveLength(1);
    expect(store.listInvoices({ search: "١", now: NOW })).toHaveLength(1);
    expect(store.listInvoices({ search: "حجز", now: NOW })).toHaveLength(0);
  });

  it("inbox dedupes, counts unread, respects preferences", () => {
    createInvoice(1);
    expect(store.unreadNotificationCount()).toBe(1);
    // Overdue refresh dedupes per invoice+due day.
    const overdue = sentInvoice(2, { dueDay: "2026-12-01" });
    void overdue;
    expect(store.refreshOverdueNotifications({ now: NOW })).toBe(1);
    expect(store.refreshOverdueNotifications({ now: NOW })).toBe(0);
    expect(store.unreadNotificationCount()).toBe(3); // 2 creates + 1 overdue
    const [first] = store.listNotifications();
    expect(store.markNotificationRead(first!.id, NOW)).toBe(true);
    expect(store.markNotificationRead(first!.id, NOW)).toBe(false);
    expect(store.markAllNotificationsRead(NOW)).toBe(2);
    expect(store.unreadNotificationCount()).toBe(0);

    store.setNotificationPref("invoice", "inbox", false);
    createInvoice(3);
    expect(store.unreadNotificationCount()).toBe(0);
    const prefs = store.listNotificationPrefs();
    expect(prefs).toHaveLength(15); // 5 categories x 3 channels
    expect(
      prefs.find((p) => p.category === "invoice" && p.channel === "inbox")?.enabled,
    ).toBe(false);
  });

  it("owner isolation: wipe clears inbox; unsynced invoice+counter retained in-namespace", () => {
    createInvoice(1);
    store.setOwner("user_2");
    expect(store.listInvoices({ now: NOW })).toHaveLength(0);
    expect(store.listClients()).toHaveLength(0);
    store.setOwner("local");
    expect(store.listInvoices({ now: NOW })).toHaveLength(1);
    const wipe = store.wipeOwnerData("local", NOW);
    expect(wipe.retainedOps).toBeGreaterThan(0);
    // Unsynced invoice retained (not lost); inbox wiped.
    expect(store.listInvoices({ now: NOW })).toHaveLength(1);
    expect(store.unreadNotificationCount()).toBe(0);
    // Counter retained with the ops: numbering continues, never
    // re-allocates a local number the retained invoice already holds.
    store.restoreOwnerOutbox("local", NOW + 1_000);
    store.upsertClient({ id: "cl_9", opId: "op_cl_9", name: "عميل", now: NOW });
    const fresh = store.createInvoice({
      id: "inv_9", opId: "op_inv_9", clientId: "cl_9",
      lines: [{ description: "x", qtyMilli: 1000, unitPriceMinor: 100 }],
      dueDay: "2026-12-30", now: NOW,
    });
    expect(fresh.localNumber).toBe(2);
  });
});

describe("sync verdicts land on local invoices", () => {
  it("applyPushResults fills server number; pull upsert is version-guarded", () => {
    const invoice = sentInvoice(1);
    store.applyPushResults(
      [{
        opId: "op_inv_1", entityId: invoice.id, outcome: "applied",
        status: "draft", version: 1, serverSeq: 5,
        invoiceNumber: 42, totalMinor: 100_000, paidMinor: 0,
      }],
      NOW,
    );
    const after = store.getInvoice(invoice.id, NOW)!;
    expect(after.serverNumber).toBe(42);
    expect(after.number).toBe(42);
    // Local sent state is not regressed by the older draft verdict.
    expect(after.status).toBe("sent");

    const change = {
      serverSeq: 6, entity: "invoice" as const, entityId: invoice.id,
      status: "sent" as const, version: 2, tombstone: false, updatedAt: NOW,
      clientId: "cl_1", clientName: "شركة الأمل", clientPhone: "01001234567",
      invoiceNumber: 42,
      lines: [{ description: "خدمة تصميم", qtyMilli: 1000, unitPriceMinor: 100_000 }],
      discountBps: 0, taxBps: 0, subtotalMinor: 100_000, discountMinor: 0,
      taxMinor: 0, totalMinor: 100_000, paidMinor: 30_000,
      dueDay: "2026-12-30", currency: "EGP",
    };
    store.applyPull([change]);
    expect(store.getInvoice(invoice.id, NOW)?.paidMinor).toBe(30_000);
    // Stale pull (older version, lower paid) never overwrites.
    store.applyPull([{ ...change, serverSeq: 7, version: 1, paidMinor: 0 }]);
    expect(store.getInvoice(invoice.id, NOW)?.paidMinor).toBe(30_000);
  });
});

describe("server-rejected payments (multi-device overpay)", () => {
  it("rejected 600 vs accepted 500: balance recomputed from accepted only", () => {
    const invoice = sentInvoice(1); // total 1000.00
    store.recordPayment({
      id: "pay_a", idempotencyKey: "op_pay_a", invoiceId: invoice.id,
      amountMinor: 60_000, now: NOW, timeZone: "Africa/Cairo",
    });
    expect(store.getInvoice(invoice.id, NOW)?.paidMinor).toBe(60_000);
    // Another device's 500 was accepted first; the server rejects ours
    // and reports the accepted total. MAX() would keep showing 600.
    const verdict = {
      opId: "op_pay_a", entityId: invoice.id, outcome: "rejected" as const,
      status: "sent" as const, version: 3, serverSeq: 9,
      invoiceNumber: 1, totalMinor: 100_000, paidMinor: 50_000,
    };
    store.applyPushResults([verdict], NOW);
    const after = store.getInvoice(invoice.id, NOW)!;
    expect(after.paidMinor).toBe(50_000);
    expect(after.serverPaidMinor).toBe(50_000);
    expect(after.pendingPaymentsMinor).toBe(0);
    expect(after.rejectedPaymentsMinor).toBe(60_000);
    expect(after.remainingMinor).toBe(50_000);
    expect(after.status).toBe("sent");
    // Retained audit row, counted nowhere (dashboard income included).
    const payments = store.listPayments(invoice.id);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ id: "pay_a", status: "rejected" });
    expect(
      store.invoiceDashboard({ now: NOW, timeZone: "Africa/Cairo" })
        .monthIncomeMinor,
    ).toBe(0);
    // Replayed verdict delivery is a no-op; replaying the payment key
    // replays the rejection instead of counting it again.
    store.applyPushResults([verdict], NOW);
    expect(store.getInvoice(invoice.id, NOW)?.paidMinor).toBe(50_000);
    expect(() =>
      store.recordPayment({
        id: "pay_a2", idempotencyKey: "op_pay_a", invoiceId: invoice.id,
        amountMinor: 60_000, now: NOW,
      }),
    ).toThrow(PaymentRejectedError);
    // The true remaining is payable with a fresh key.
    store.recordPayment({
      id: "pay_c", idempotencyKey: "op_pay_c", invoiceId: invoice.id,
      amountMinor: 50_000, now: NOW,
    });
    const paid = store.getInvoice(invoice.id, NOW)!;
    expect(paid.paidMinor).toBe(100_000);
    expect(paid.status).toBe("paid");
  });

  it("optimistic full payment rejected: paid falls back to sent + true remaining", () => {
    const invoice = sentInvoice(1);
    store.recordPayment({
      id: "pay_a", idempotencyKey: "op_pay_a", invoiceId: invoice.id,
      amountMinor: 100_000, now: NOW,
    });
    expect(store.getInvoice(invoice.id, NOW)?.status).toBe("paid");
    store.applyPushResults(
      [{
        opId: "op_pay_a", entityId: invoice.id, outcome: "rejected",
        status: "sent", version: 3, serverSeq: 9,
        invoiceNumber: 1, totalMinor: 100_000, paidMinor: 60_000,
      }],
      NOW,
    );
    const after = store.getInvoice(invoice.id, NOW)!;
    expect(after.status).toBe("sent");
    expect(after.paidMinor).toBe(60_000);
    expect(after.remainingMinor).toBe(40_000);
  });

  it("still-pending payments survive a rejection; accepted never double-counts", () => {
    const invoice = sentInvoice(1);
    store.recordPayment({
      id: "pay_a", idempotencyKey: "op_pay_a", invoiceId: invoice.id,
      amountMinor: 60_000, now: NOW, timeZone: "Africa/Cairo",
    });
    store.recordPayment({
      id: "pay_b", idempotencyKey: "op_pay_b", invoiceId: invoice.id,
      amountMinor: 40_000, now: NOW, timeZone: "Africa/Cairo",
    });
    // First rejected (other device paid 600), second still undecided:
    // paid = accepted 600 + pending 400.
    store.applyPushResults(
      [{
        opId: "op_pay_a", entityId: invoice.id, outcome: "rejected",
        status: "sent", version: 3, serverSeq: 9,
        invoiceNumber: 1, totalMinor: 100_000, paidMinor: 60_000,
      }],
      NOW,
    );
    let after = store.getInvoice(invoice.id, NOW)!;
    expect(after.paidMinor).toBe(100_000);
    expect(after.pendingPaymentsMinor).toBe(40_000);
    // Second accepted: baseline becomes 1000, pending empties — the
    // accepted row is inside the baseline, never added a second time.
    store.applyPushResults(
      [{
        opId: "op_pay_b", entityId: invoice.id, outcome: "applied",
        status: "paid", version: 4, serverSeq: 10,
        invoiceNumber: 1, totalMinor: 100_000, paidMinor: 100_000,
      }],
      NOW,
    );
    after = store.getInvoice(invoice.id, NOW)!;
    expect(after.paidMinor).toBe(100_000);
    expect(after.serverPaidMinor).toBe(100_000);
    expect(after.status).toBe("paid");
    expect(store.listPayments(invoice.id).map((p) => p.status)).toEqual([
      "rejected",
      "accepted",
    ]);
    // Income counts only this device's accepted 400.
    expect(
      store.invoiceDashboard({ now: NOW, timeZone: "Africa/Cairo" })
        .monthIncomeMinor,
    ).toBe(40_000);
  });

  it("pull of another device's payment keeps pending, excludes rejected", () => {
    const invoice = sentInvoice(1);
    store.recordPayment({
      id: "pay_a", idempotencyKey: "op_pay_a", invoiceId: invoice.id,
      amountMinor: 60_000, now: NOW,
    });
    store.applyPull([{
      serverSeq: 9, entity: "invoice", entityId: invoice.id,
      status: "sent", version: 3, tombstone: false, updatedAt: NOW,
      clientId: "cl_1", clientName: "شركة الأمل", clientPhone: "01001234567",
      invoiceNumber: 1,
      lines: [{ description: "خدمة تصميم", qtyMilli: 1000, unitPriceMinor: 100_000 }],
      discountBps: 0, taxBps: 0, subtotalMinor: 100_000, discountMinor: 0,
      taxMinor: 0, totalMinor: 100_000, paidMinor: 50_000,
      dueDay: "2026-12-30", currency: "EGP",
    }]);
    // Accepted 500 (other device) + pending 600 (ours, undecided).
    let after = store.getInvoice(invoice.id, NOW)!;
    expect(after.serverPaidMinor).toBe(50_000);
    expect(after.paidMinor).toBe(110_000);
    expect(after.remainingMinor).toBe(0);
    // Our verdict then rejects it: back to the accepted truth exactly.
    store.applyPushResults(
      [{
        opId: "op_pay_a", entityId: invoice.id, outcome: "rejected",
        status: "sent", version: 3, serverSeq: 9,
        invoiceNumber: 1, totalMinor: 100_000, paidMinor: 50_000,
      }],
      NOW,
    );
    after = store.getInvoice(invoice.id, NOW)!;
    expect(after.paidMinor).toBe(50_000);
    expect(after.remainingMinor).toBe(50_000);
    expect(after.status).toBe("sent");
  });
});

describe("invoice list cursor pagination", () => {
  it("25 invoices page 10/10/5 with no duplicates or skips, ties included", () => {
    for (let n = 1; n <= 25; n += 1) {
      // Same created_at for a block of five: the id tiebreak must hold.
      createInvoice(n, n > 20 ? { now: NOW + 21 } : {});
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    const sizes: number[] = [];
    do {
      const page = store.listInvoicesPage({ limit: 10, cursor, now: NOW });
      sizes.push(page.items.length);
      seen.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(sizes).toEqual([10, 10, 5]);
    expect(new Set(seen).size).toBe(25);
    expect(seen[0]).toBe("inv_25"); // newest first
    expect(seen[24]).toBe("inv_1");
    expect(() => store.listInvoicesPage({ limit: 0 })).toThrow(RangeError);
    expect(() => store.listInvoicesPage({ limit: 201 })).toThrow(RangeError);
    expect(() => store.listInvoicesPage({ cursor: "nope" })).toThrow(RangeError);
  });

  it("searched pages fill from indexed batches without dup/skip", () => {
    for (let n = 1; n <= 12; n += 1) createInvoice(n);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = store.listInvoicesPage({
        search: "خدمه تصميم", limit: 5, cursor, now: NOW,
      });
      seen.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(12);
    expect(new Set(seen).size).toBe(12);
  });

  it("pagination index exists with the cursor column order", () => {
    const db = nodeDb();
    const fresh = createLocalStore(db);
    fresh.init();
    const cols = db.raw
      .prepare("PRAGMA index_info(invoices_owner_created_idx)")
      .all() as { name: string }[];
    expect(cols.map((c) => c.name)).toEqual([
      "owner_id",
      "tombstone",
      "created_at",
      "id",
    ]);
    const plan = db.raw
      .prepare(
        `EXPLAIN QUERY PLAN SELECT * FROM invoices
         WHERE owner_id = 'local' AND tombstone = 0
           AND (created_at < 1 OR (created_at = 1 AND id < 'x'))
         ORDER BY created_at DESC, id DESC LIMIT 51`,
      )
      .all() as { detail: string }[];
    expect(plan.some((r) => r.detail.includes("invoices_owner_created_idx"))).toBe(true);
  });
});

describe("v2 -> v3 payment-status migration", () => {
  it("legacy payments backfill accepted/pending; displayed paid preserved", () => {
    const raw = new DatabaseSync(":memory:");
    // Pre-v3 shape: no payments.status, no invoices.server_paid_minor.
    raw.exec(`
      CREATE TABLE invoices (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL DEFAULT 'local',
        client_id TEXT NOT NULL, local_number INTEGER NOT NULL,
        server_number INTEGER, status TEXT NOT NULL DEFAULT 'draft',
        lines_json TEXT NOT NULL, discount_bps INTEGER NOT NULL DEFAULT 0,
        tax_bps INTEGER NOT NULL DEFAULT 0, subtotal_minor INTEGER NOT NULL,
        discount_minor INTEGER NOT NULL DEFAULT 0,
        tax_minor INTEGER NOT NULL DEFAULT 0,
        total_minor INTEGER NOT NULL, paid_minor INTEGER NOT NULL DEFAULT 0,
        due_day TEXT NOT NULL, currency TEXT NOT NULL DEFAULT 'EGP',
        search_key TEXT NOT NULL DEFAULT '',
        version INTEGER NOT NULL DEFAULT 0,
        tombstone INTEGER NOT NULL DEFAULT 0,
        server_seq INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE(owner_id, local_number)
      );
      CREATE TABLE payments (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL DEFAULT 'local',
        invoice_id TEXT NOT NULL, amount_minor INTEGER NOT NULL,
        method TEXT NOT NULL DEFAULT 'cash', idempotency_key TEXT NOT NULL,
        day_key TEXT NOT NULL, month_key TEXT NOT NULL,
        created_at INTEGER NOT NULL, UNIQUE(owner_id, idempotency_key)
      );
      CREATE TABLE outbox (
        op_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL DEFAULT 'local',
        type TEXT NOT NULL, entity_id TEXT NOT NULL,
        base_version INTEGER NOT NULL, payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        lease_until INTEGER NOT NULL DEFAULT 0,
        claim_owner TEXT, created_at INTEGER NOT NULL
      );
      INSERT INTO invoices (id, owner_id, client_id, local_number, status,
        lines_json, subtotal_minor, total_minor, paid_minor, due_day,
        created_at, updated_at)
      VALUES ('inv_old', 'local', 'cl_1', 1, 'paid', '[]', 100000, 100000,
        100000, '2026-12-30', ${NOW}, ${NOW});
      INSERT INTO payments VALUES
        ('pay_done', 'local', 'inv_old', 60000, 'cash', 'op_done',
         '2026-12-25', '2026-12', ${NOW}),
        ('pay_wait', 'local', 'inv_old', 40000, 'cash', 'op_wait',
         '2026-12-25', '2026-12', ${NOW});
      INSERT INTO outbox (op_id, owner_id, type, entity_id, base_version,
        payload_json, created_at)
      VALUES ('op_wait', 'local', 'invoice.pay', 'inv_old', 2, '{}', ${NOW});
      PRAGMA user_version = 2;
    `);
    const migrated = createLocalStore(nodeDb(raw));
    migrated.init();
    const invoice = migrated.getInvoice("inv_old", NOW)!;
    expect(invoice.paidMinor).toBe(100_000); // display preserved
    expect(invoice.serverPaidMinor).toBe(60_000);
    expect(invoice.pendingPaymentsMinor).toBe(40_000);
    expect(migrated.listPayments("inv_old").map((p) => p.status)).toEqual([
      "accepted",
      "pending",
    ]);
    // And the pending legacy payment can still be rejected cleanly.
    migrated.applyPushResults(
      [{
        opId: "op_wait", entityId: "inv_old", outcome: "rejected",
        status: "sent", version: 3, serverSeq: 9,
        invoiceNumber: 1, totalMinor: 100_000, paidMinor: 60_000,
      }],
      NOW,
    );
    const after = migrated.getInvoice("inv_old", NOW)!;
    expect(after.paidMinor).toBe(60_000);
    expect(after.status).toBe("sent");
    expect(after.remainingMinor).toBe(40_000);
  });
});
