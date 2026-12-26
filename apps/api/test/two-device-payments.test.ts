import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  createLocalStore,
  syncOnce,
  type LocalStore,
  type SqlDb,
  type SyncTransport,
} from "@sahlkit/sync-core";
import { testDb } from "./helpers";
import type { ServerDb } from "../src/domain/ports";
import { pullChanges, pushOps } from "../src/services/sync-service";

/**
 * Two-device integration over ONE shared server (the real pushOps /
 * pullChanges services + real local stores, same account on both):
 *
 *   invoice 1000 sent and synced to both devices
 *   A records 600 OFFLINE (pending, optimistic paid=600)
 *   B records 600 and syncs first -> accepted
 *   A syncs -> its payment is REJECTED; A must show the accepted truth
 *   (paid 600 from B, remaining 400), never 1200 / 0 / a stale 600 of
 *   its own, and the rejected row stays as an uncounted audit record.
 */

const NOW = Date.UTC(2026, 11, 25, 10, 0); // 2026-12-25 in Africa/Cairo
const USER = "user_1";

function deviceDb(): SqlDb {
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

function device(server: ServerDb): { store: LocalStore; transport: SyncTransport } {
  const store = createLocalStore(deviceDb());
  store.init();
  store.setOwner(USER);
  const transport: SyncTransport = {
    push: (ops) => pushOps(server, USER, ops, NOW),
    pull: (sinceSeq) => pullChanges(server, USER, sinceSeq),
  };
  return { store, transport };
}

describe("two devices, one shared server (rejected payment reconciliation)", () => {
  it("A offline 600, B 600 accepted, A rejected with the true balance", async () => {
    const server = testDb();
    const a = device(server);
    const b = device(server);

    // A creates + sends a 1000 invoice and syncs; B pulls it.
    a.store.upsertClient({
      id: "cl_1", opId: "op_client_a", name: "شركة الأمل",
      phone: "01001234567", now: NOW,
    });
    const invoice = a.store.createInvoice({
      id: "inv_1", opId: "op_inv_a", clientId: "cl_1",
      lines: [{ description: "خدمة", qtyMilli: 1000, unitPriceMinor: 100_000 }],
      dueDay: "2026-12-30", now: NOW, timeZone: "Africa/Cairo",
    });
    a.store.sendInvoice({ id: invoice.id, opId: "op_send_a", now: NOW });
    const aFirst = await syncOnce(a.store, a.transport, { now: NOW });
    expect(aFirst).toMatchObject({ applied: 3, rejected: 0, transportFailed: false });

    await syncOnce(b.store, b.transport, { now: NOW });
    const onB = b.store.getInvoice("inv_1", NOW)!;
    expect(onB).toMatchObject({ status: "sent", paidMinor: 0, remainingMinor: 100_000 });

    // A goes offline and records 600: optimistic, pending, unconfirmed.
    a.store.recordPayment({
      id: "pay_a", idempotencyKey: "op_pay_a", invoiceId: "inv_1",
      amountMinor: 60_000, now: NOW, timeZone: "Africa/Cairo",
    });
    const aOffline = a.store.getInvoice("inv_1", NOW)!;
    expect(aOffline).toMatchObject({
      paidMinor: 60_000, serverPaidMinor: 0,
      pendingPaymentsMinor: 60_000, remainingMinor: 40_000,
    });

    // B records 600 and syncs first: accepted by the shared server.
    b.store.recordPayment({
      id: "pay_b", idempotencyKey: "op_pay_b", invoiceId: "inv_1",
      amountMinor: 60_000, now: NOW, timeZone: "Africa/Cairo",
    });
    const bSync = await syncOnce(b.store, b.transport, { now: NOW });
    expect(bSync).toMatchObject({ applied: 1, rejected: 0 });
    expect(b.store.getInvoice("inv_1", NOW)).toMatchObject({
      paidMinor: 60_000, serverPaidMinor: 60_000, remainingMinor: 40_000,
    });
    expect(b.store.listPayments("inv_1")[0]?.status).toBe("accepted");

    // A reconnects: its 600 is rejected (600 + 600 > 1000).
    const aSync = await syncOnce(a.store, a.transport, { now: NOW });
    expect(aSync).toMatchObject({ pushed: 1, applied: 0, rejected: 1 });

    // A shows the accepted truth — B's 600 — not 1200, not 0, and its
    // own rejected 600 is retained but counted nowhere.
    const aAfter = a.store.getInvoice("inv_1", NOW)!;
    expect(aAfter).toMatchObject({
      status: "sent",
      paidMinor: 60_000,
      serverPaidMinor: 60_000,
      pendingPaymentsMinor: 0,
      rejectedPaymentsMinor: 60_000,
      remainingMinor: 40_000,
    });
    const aPayments = a.store.listPayments("inv_1");
    expect(aPayments).toHaveLength(1);
    expect(aPayments[0]).toMatchObject({ id: "pay_a", status: "rejected" });
    expect(
      a.store.invoiceDashboard({ now: NOW, timeZone: "Africa/Cairo" })
        .monthIncomeMinor,
    ).toBe(0);

    // Server truth: exactly one payment row, paid 600.
    const serverInvoice = await server.get<{ paid_minor: number; status: string }>(
      "SELECT paid_minor, status FROM invoices WHERE id = 'inv_1'",
    );
    expect(serverInvoice).toEqual({ paid_minor: 60_000, status: "sent" });
    const serverPayments = await server.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM payments WHERE user_id = ?",
      [USER],
    );
    expect(serverPayments?.n).toBe(1);

    // A syncs again (pull replay): balance is stable, no resurrection.
    await syncOnce(a.store, a.transport, { now: NOW });
    expect(a.store.getInvoice("inv_1", NOW)?.paidMinor).toBe(60_000);
    expect(a.store.listPayments("inv_1")[0]?.status).toBe("rejected");

    // A pays the true remaining 400 with a fresh key; both devices and
    // the server converge on paid-in-full.
    a.store.recordPayment({
      id: "pay_a2", idempotencyKey: "op_pay_a2", invoiceId: "inv_1",
      amountMinor: 40_000, now: NOW, timeZone: "Africa/Cairo",
    });
    const aFinal = await syncOnce(a.store, a.transport, { now: NOW });
    expect(aFinal).toMatchObject({ applied: 1, rejected: 0 });
    expect(a.store.getInvoice("inv_1", NOW)).toMatchObject({
      status: "paid", paidMinor: 100_000, remainingMinor: 0,
    });
    expect(a.store.listPayments("inv_1").map((p) => p.status)).toEqual([
      "rejected",
      "accepted",
    ]);

    await syncOnce(b.store, b.transport, { now: NOW });
    expect(b.store.getInvoice("inv_1", NOW)).toMatchObject({
      status: "paid", paidMinor: 100_000, remainingMinor: 0,
    });
  });
});
