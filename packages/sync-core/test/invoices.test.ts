import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createLocalStore,
  IdempotencyConflictError,
  PaymentRejectedError,
  type LocalStore,
  type SqlDb,
} from "../src/index";

function nodeDb(): SqlDb {
  const raw = new DatabaseSync(":memory:");
  return {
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
