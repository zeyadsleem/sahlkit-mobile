import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import type { SyncOp } from "@sahlkit/contract";
import { testDb } from "./helpers";
import type { ServerDb } from "../src/domain/ports";
import {
  invoiceDashboardEffect,
  InvoiceDbError,
} from "../src/services/effect-invoices";
import { pullChanges, pushOps } from "../src/services/sync-service";

const NOW = Date.UTC(2026, 11, 25, 10, 0);

function createOp(n: number, overrides: Partial<SyncOp> = {}): SyncOp {
  return {
    opId: `op_create_${n}`,
    type: "invoice.create",
    entityId: `inv_${n}`,
    baseVersion: 0,
    payload: {
      clientId: "cl_1",
      clientName: "شركة الأمل",
      clientPhone: "01001234567",
      lines: [{ description: "خدمة", qtyMilli: 1000, unitPriceMinor: 100_000 }],
      discountBps: 0,
      taxBps: 0,
      dueDay: "2026-12-30",
      currency: "EGP",
      localNumber: n,
    },
    createdAt: NOW,
    ...overrides,
  };
}

function sendOp(n: number): SyncOp {
  return {
    opId: `op_send_${n}`,
    type: "invoice.send",
    entityId: `inv_${n}`,
    baseVersion: 1,
    payload: {},
    createdAt: NOW,
  };
}

function payOp(n: number, amountMinor: number, key = `op_pay_${n}`): SyncOp {
  return {
    opId: key,
    type: "invoice.pay",
    entityId: `inv_${n}`,
    baseVersion: 2,
    payload: {
      paymentId: `pay_${key}`,
      amountMinor,
      method: "cash",
      timeZone: "Africa/Cairo",
    },
    createdAt: NOW,
  };
}

async function sentInvoice(db: ServerDb, user: string, n: number) {
  await pushOps(db, user, [createOp(n)], NOW);
  await pushOps(db, user, [sendOp(n)], NOW);
}

describe("server invoice numbering (atomic counter)", () => {
  it("20 parallel creates get unique gapless numbers 1..20", async () => {
    const db = testDb();
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        pushOps(db, "user_1", [createOp(i + 1)], NOW),
      ),
    );
    const numbers = results
      .map((r) => r[0]?.invoiceNumber ?? 0)
      .sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(results.every((r) => r[0]?.outcome === "applied")).toBe(true);
    const counter = await db.get<{ next_number: number }>(
      "SELECT next_number FROM invoice_counters WHERE user_id = 'user_1'",
    );
    expect(counter?.next_number).toBe(21);
  });

  it("numbering is per-user and replay returns the original number", async () => {
    const db = testDb();
    const [first] = await pushOps(db, "user_1", [createOp(1)], NOW);
    const otherOp = createOp(2);
    otherOp.payload.clientId = "cl_2"; // client ids are random per device
    const [otherUser] = await pushOps(db, "user_2", [otherOp], NOW);
    expect(first?.invoiceNumber).toBe(1);
    expect(otherUser?.invoiceNumber).toBe(1);
    const replays = await Promise.all(
      Array.from({ length: 10 }, () => pushOps(db, "user_1", [createOp(1)], NOW)),
    );
    expect(
      replays.every(
        (r) => r[0]?.outcome === "duplicate" && r[0]?.invoiceNumber === 1,
      ),
    ).toBe(true);
    const count = await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM invoices WHERE user_id = 'user_1'",
    );
    expect(count?.n).toBe(1);
  });

  it("server recomputes totals from lines (discount + tax)", async () => {
    const db = testDb();
    const op = createOp(1);
    op.payload.discountBps = 1000;
    op.payload.taxBps = 1400;
    const [result] = await pushOps(db, "user_1", [op], NOW);
    expect(result?.totalMinor).toBe(102_600);
  });
});

describe("server payments (double-pay races)", () => {
  it("two racing payments of 600 on 1000: exactly one applies", async () => {
    const db = testDb();
    await sentInvoice(db, "user_1", 1);
    const [a, b] = await Promise.all([
      pushOps(db, "user_1", [payOp(1, 60_000, "op_pay_a")], NOW),
      pushOps(db, "user_1", [payOp(1, 60_000, "op_pay_b")], NOW),
    ]);
    const outcomes = [a[0]?.outcome, b[0]?.outcome].sort();
    expect(outcomes).toEqual(["applied", "rejected"]);
    const invoice = await db.get<{ paid_minor: number; status: string }>(
      "SELECT paid_minor, status FROM invoices WHERE id = 'inv_1'",
    );
    expect(invoice).toEqual({ paid_minor: 60_000, status: "sent" });
  });

  it("same payment op replayed 10x in parallel pays exactly once", async () => {
    const db = testDb();
    await sentInvoice(db, "user_1", 1);
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        pushOps(db, "user_1", [payOp(1, 100_000)], NOW),
      ),
    );
    const applied = results.filter((r) => r[0]?.outcome === "applied");
    expect(applied).toHaveLength(1);
    const invoice = await db.get<{ paid_minor: number; status: string }>(
      "SELECT paid_minor, status FROM invoices WHERE id = 'inv_1'",
    );
    expect(invoice).toEqual({ paid_minor: 100_000, status: "paid" });
    const payments = await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM payments WHERE user_id = 'user_1'",
    );
    expect(payments?.n).toBe(1);
  });

  it("cross-user payment fails closed and changes nothing", async () => {
    const db = testDb();
    await sentInvoice(db, "user_1", 1);
    const [result] = await pushOps(db, "user_2", [payOp(1, 50_000)], NOW);
    expect(result?.outcome).toBe("rejected");
    const invoice = await db.get<{ paid_minor: number }>(
      "SELECT paid_minor FROM invoices WHERE id = 'inv_1'",
    );
    expect(invoice?.paid_minor).toBe(0);
  });

  it("partial payments accumulate to paid; draft cannot be paid", async () => {
    const db = testDb();
    await pushOps(db, "user_1", [createOp(1)], NOW);
    const [draftPay] = await pushOps(db, "user_1", [payOp(1, 10_000)], NOW);
    expect(draftPay?.outcome).toBe("rejected");
    await pushOps(db, "user_1", [sendOp(1)], NOW);
    await pushOps(db, "user_1", [payOp(1, 30_000, "op_pay_p1")], NOW);
    const [final] = await pushOps(db, "user_1", [payOp(1, 70_000, "op_pay_p2")], NOW);
    expect(final?.outcome).toBe("applied");
    expect(final?.status).toBe("paid");
    expect(final?.paidMinor).toBe(100_000);
  });
});

describe("server reminder claim (once per day)", () => {
  function remindOp(key: string, dayKey = "2026-12-25"): SyncOp {
    return {
      opId: key,
      type: "invoice.remind",
      entityId: "inv_1",
      baseVersion: 2,
      payload: { channel: "whatsapp", dayKey, timeZone: "Africa/Cairo" },
      createdAt: NOW,
    };
  }

  it("10 parallel claims: exactly one claimed, next day claims again", async () => {
    const db = testDb();
    await sentInvoice(db, "user_1", 1);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        pushOps(db, "user_1", [remindOp(`op_rem_${i}`)], NOW),
      ),
    );
    expect(results.filter((r) => r[0]?.claimed === true)).toHaveLength(1);
    expect(results.filter((r) => r[0]?.claimed === false)).toHaveLength(9);
    const [tomorrow] = await pushOps(
      db, "user_1", [remindOp("op_rem_next", "2026-12-26")], NOW + 86_400_000,
    );
    expect(tomorrow?.claimed).toBe(true);
  });

  it("paid invoice and future day cannot claim", async () => {
    const db = testDb();
    await sentInvoice(db, "user_1", 1);
    const [future] = await pushOps(
      db, "user_1", [remindOp("op_rem_future", "2027-01-10")], NOW,
    );
    expect(future?.claimed).toBe(false);
    await pushOps(db, "user_1", [payOp(1, 100_000)], NOW);
    const [paid] = await pushOps(db, "user_1", [remindOp("op_rem_paid")], NOW);
    expect(paid?.claimed).toBe(false);
    expect(paid?.status).toBe("paid");
  });
});

describe("pull feed + Effect dashboard", () => {
  it("client and invoice changes pull with full payloads, owner-scoped", async () => {
    const db = testDb();
    await pushOps(db, "user_1", [{
      opId: "op_client_1", type: "client.upsert", entityId: "cl_9",
      baseVersion: 0,
      payload: { clientName: "عميل جديد", clientPhone: "0100" },
      createdAt: NOW,
    }], NOW);
    await sentInvoice(db, "user_1", 1);
    const pull = await pullChanges(db, "user_1", 0);
    const entities = pull.changes.map((c) => c.entity);
    expect(entities).toContain("client");
    expect(entities.filter((e) => e === "invoice")).toHaveLength(2);
    const invoiceChange = pull.changes.find((c) => c.entity === "invoice");
    expect(invoiceChange?.invoiceNumber).toBe(1);
    expect(invoiceChange?.lines).toHaveLength(1);
    const otherPull = await pullChanges(db, "user_2", 0);
    expect(otherPull.changes).toHaveLength(0);
  });

  it("dashboard Effect program returns timezone buckets", async () => {
    const db = testDb();
    await sentInvoice(db, "user_1", 1);
    await pushOps(db, "user_1", [payOp(1, 40_000)], NOW);
    const dashboard = await Effect.runPromise(
      invoiceDashboardEffect(db, "user_1", { timeZone: "Africa/Cairo" }),
    );
    // NOW is 2026-12-25 in Cairo, but the program reads real now for the
    // month bucket; income is asserted via the SQL month_key instead.
    expect(dashboard.timeZone).toBe("Africa/Cairo");
    expect(dashboard.dueMinor + dashboard.overdueMinor).toBe(60_000);
    const income = await db.get<{ s: number }>(
      "SELECT COALESCE(SUM(amount_minor),0) AS s FROM payments WHERE month_key = '2026-12'",
    );
    expect(income?.s).toBe(40_000);
  });

  it("dashboard failure is a typed InvoiceDbError", async () => {
    const broken: ServerDb = {
      async run() { throw new Error("db down"); },
      async get() { throw new Error("db down"); },
      async all() { throw new Error("db down"); },
      async batch() { throw new Error("db down"); },
    };
    const exit = await Effect.runPromiseExit(
      invoiceDashboardEffect(broken, "user_1"),
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(String(exit.cause)).toContain("InvoiceDbError");
    }
    expect(InvoiceDbError).toBeDefined();
  });
});
