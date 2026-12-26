import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { formatMoney, parseMoneyInput } from "@sahlkit/core";
import {
  backoffMs,
  createLocalStore,
  syncOnce,
  type LocalStore,
  type SqlDb,
  type SyncTransport,
} from "../src/index";

/**
 * Acceptance tests: the product rules from AGENTS.md / docs/ARCHITECTURE.md
 * stated as user-visible scenarios, end to end over the real local store
 * (node:sqlite standing in for expo-sqlite, same SqlDb surface).
 *
 * These complement — not duplicate — the unit/concurrency suites:
 * engine.test.ts / invoices.test.ts pin individual guards, the API suite
 * pins the server side (incl. 20-parallel gapless server numbering), and
 * scripts/screen-compat.test.mjs pins RTL/language/theme tokens.
 * Here each test is one promise the product makes to a user.
 */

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
});

/** A transport that is simply unreachable (airplane mode / server down). */
const offlineTransport: SyncTransport = {
  async push() {
    throw new Error("network unreachable");
  },
  async pull() {
    throw new Error("network unreachable");
  },
};

function addClientAndInvoice(n = 1) {
  store.upsertClient({
    id: `cl_${n}`,
    opId: `op_client_${n}`,
    name: "شركة الأمل",
    phone: "01001234567",
    now: NOW,
  });
  return store.createInvoice({
    id: `inv_${n}`,
    opId: `op_inv_${n}`,
    clientId: `cl_${n}`,
    lines: [{ description: "خدمة تصميم", qtyMilli: 1000, unitPriceMinor: 25_000 }],
    dueDay: "2026-12-30",
    now: NOW + n,
  });
}

describe("acceptance: local-first — work offline, sync later", () => {
  it("invoice created and sent offline is fully usable, then syncs to a server number", async () => {
    const invoice = addClientAndInvoice();
    expect(store.sendInvoice({ id: invoice.id, opId: "op_send_1", now: NOW + 10 })).toBe(true);

    // Offline: the invoice is real on the device — sent, totalled in
    // minor units, carrying a provisional local number, 3 ops queued.
    const local = store.getInvoice(invoice.id, NOW)!;
    expect(local.status).toBe("sent");
    expect(local.totalMinor).toBe(25_000);
    expect(local.localNumber).toBe(1);
    expect(local.serverNumber).toBeNull();
    expect(local.number).toBe(1);
    expect(store.outboxCounts()).toEqual({ pending: 3, sending: 0, failed: 0 });

    // A sync attempt while offline loses nothing and says so.
    const failed = await syncOnce(store, offlineTransport, { now: NOW + 20 });
    expect(failed.transportFailed).toBe(true);
    expect(failed.applied).toBe(0);
    expect(store.getInvoice(invoice.id, NOW)?.status).toBe("sent");
    expect(store.outboxCounts().pending).toBe(3);
    expect(store.lastOutboxError()).toContain("network unreachable");

    // Connectivity returns: manual retry makes ops due now, one round
    // drains the outbox and the server number replaces the local one.
    store.retryOutbox(NOW + 30);
    const online: SyncTransport = {
      async push(ops) {
        return ops.map((op, i) => ({
          opId: op.opId,
          entityId: op.entityId,
          outcome: "applied" as const,
          status: op.type === "invoice.send" ? ("sent" as const) : ("draft" as const),
          version: op.type === "invoice.send" ? 2 : 1,
          serverSeq: 100 + i,
          ...(op.type === "invoice.create"
            ? { invoiceNumber: 7, totalMinor: 25_000, paidMinor: 0 }
            : {}),
        }));
      },
      async pull() {
        return { changes: [], latestSeq: 103 };
      },
    };
    const report = await syncOnce(store, online, { now: NOW + 40 });
    expect(report.transportFailed).toBe(false);
    expect(report.applied).toBe(3);
    expect(store.outboxCounts()).toEqual({ pending: 0, sending: 0, failed: 0 });
    const synced = store.getInvoice(invoice.id, NOW)!;
    expect(synced.serverNumber).toBe(7);
    expect(synced.number).toBe(7);
    expect(synced.status).toBe("sent"); // create verdict never regresses send
  });

  it("booking written offline survives a failed sync and confirms on reconnect", async () => {
    store.seedSlots([
      { id: "slot_1", title: "حصة صباحية", startsAt: NOW, capacity: 5, taken: 0 },
    ]);
    const booking = store.createBooking({
      id: "bk_1",
      opId: "op_bk_1",
      slotId: "slot_1",
      title: "حجز أول",
      now: NOW,
    });
    expect(booking.status).toBe("pending");

    const failed = await syncOnce(store, offlineTransport, { now: NOW + 1 });
    expect(failed.transportFailed).toBe(true);
    expect(store.listBookings()).toHaveLength(1);
    expect(store.outboxCounts().pending).toBe(1);

    store.retryOutbox(NOW + 2);
    const online: SyncTransport = {
      async push(ops) {
        return ops.map((op) => ({
          opId: op.opId,
          entityId: op.entityId,
          outcome: "applied" as const,
          status: "confirmed" as const,
          version: 1,
          serverSeq: 1,
        }));
      },
      async pull() {
        return { changes: [], latestSeq: 1 };
      },
    };
    await syncOnce(store, online, { now: NOW + 3 });
    expect(store.listBookings()[0]?.status).toBe("confirmed");
    expect(store.outboxCounts().pending).toBe(0);
  });
});

describe("acceptance: the outbox never dies", () => {
  it("25 consecutive transport failures: still pending, capped backoff, error surfaced, manual retry revives", async () => {
    addClientAndInvoice();
    let now = NOW;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      store.retryOutbox(now); // make due, as reconnect/manual retry would
      const report = await syncOnce(store, offlineTransport, { now });
      expect(report.transportFailed).toBe(true);
      now += 1_000;
    }
    // Nothing terminal, nothing lost: both ops are still queued.
    expect(store.outboxCounts()).toEqual({ pending: 2, sending: 0, failed: 0 });
    expect(store.lastOutboxError()).toContain("network unreachable");
    expect(store.listInvoices({ now: NOW })).toHaveLength(1);

    // Backoff grows but is capped (<= 5 minutes) no matter the attempt.
    expect(backoffMs(1, 1)).toBeLessThan(backoffMs(4, 1));
    expect(backoffMs(25, 1)).toBeLessThanOrEqual(300_000);
    expect(backoffMs(1_000, 1)).toBeLessThanOrEqual(300_000);

    // The only exits are explicit: manual retry (above) or discard of
    // legacy failed rows — discard must not touch live pending ops.
    expect(store.discardFailed()).toBe(0);
    expect(store.outboxCounts().pending).toBe(2);
  });
});

describe("acceptance: account isolation on a shared device", () => {
  it("second account sees nothing of the first; sign-out wipe removes rows, outbox and counters", () => {
    store.setOwner("user_a");
    addClientAndInvoice();
    store.notify({
      id: "ntf_a",
      dedupeKey: "welcome:a",
      category: "system",
      title: "أهلًا",
      body: "…",
      now: NOW,
    });
    expect(store.listInvoices({ now: NOW })).toHaveLength(1);
    expect(store.outboxCounts().pending).toBe(2);

    // Switch account: B's world is empty — no rows, no queued ops to
    // leak into B's sync, no inbox, and B's numbering starts at 1.
    store.setOwner("user_b");
    expect(store.listInvoices({ now: NOW })).toHaveLength(0);
    expect(store.listClients()).toHaveLength(0);
    expect(store.listNotifications()).toHaveLength(0);
    expect(store.outboxCounts()).toEqual({ pending: 0, sending: 0, failed: 0 });
    const bInvoice = addClientAndInvoice(2);
    expect(bInvoice.localNumber).toBe(1);

    // Sign-out wipe of A (adoptOwner/signOutAndWipe call this): inbox is
    // wiped and B stays untouched, but A's UNSYNCED invoice/client ops
    // are retained in A's namespace — a wipe never loses a write the
    // server has not confirmed (retention contract, 30 days).
    const wipe = store.wipeOwnerData("user_a", NOW);
    expect(wipe.retainedOps).toBeGreaterThan(0);
    store.setOwner("user_b");
    expect(store.listInvoices({ now: NOW })).toHaveLength(1);
    expect(store.outboxMetrics(NOW).retainedTotal).toBe(wipe.retainedOps);
    store.setOwner("user_a");
    expect(store.listInvoices({ now: NOW })).toHaveLength(1); // retained
    expect(store.listNotifications()).toHaveLength(0); // inbox wiped
    expect(store.outboxCounts().pending).toBe(0); // retained, not claimable
    expect(store.restoreOwnerOutbox("user_a", NOW + 1_000)).toBe(wipe.retainedOps);
    expect(store.outboxCounts().pending).toBe(wipe.retainedOps);
  });
});

describe("acceptance: invoice numbering has no gaps", () => {
  it("30 invoices created in parallel get exactly 1..30; replays consume no number", async () => {
    store.upsertClient({
      id: "cl_1",
      opId: "op_client_1",
      name: "شركة الأمل",
      phone: "01001234567",
      now: NOW,
    });
    const created = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        Promise.resolve().then(() =>
          store.createInvoice({
            id: `inv_${i + 1}`,
            opId: `op_inv_${i + 1}`,
            clientId: "cl_1",
            lines: [{ description: "خدمة", qtyMilli: 1000, unitPriceMinor: 1_000 }],
            dueDay: "2026-12-30",
            now: NOW + i,
          }),
        ),
      ),
    );
    const numbers = created.map((inv) => inv.localNumber).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));

    // Replaying an existing invoice id (retry after a lost response)
    // returns the original and does not burn the next number.
    const replay = store.createInvoice({
      id: "inv_1",
      opId: "op_inv_1",
      clientId: "cl_1",
      lines: [{ description: "خدمة", qtyMilli: 1000, unitPriceMinor: 1_000 }],
      dueDay: "2026-12-30",
      now: NOW + 100,
    });
    expect(replay.localNumber).toBe(created[0]!.localNumber);
    const next = store.createInvoice({
      id: "inv_31",
      opId: "op_inv_31",
      clientId: "cl_1",
      lines: [{ description: "خدمة", qtyMilli: 1000, unitPriceMinor: 1_000 }],
      dueDay: "2026-12-30",
      now: NOW + 101,
    });
    expect(next.localNumber).toBe(31);
  });
});

describe("acceptance: Arabic-first money and search", () => {
  it("Arabic-Indic digits parse, EGP formats in both locales, search ignores ة/ه and hamza", () => {
    expect(parseMoneyInput("٢٥٠٫٥٠")).toBe(25_050);
    expect(parseMoneyInput("250.50")).toBe(25_050);
    expect(formatMoney(25_050, { locale: "ar-EG" })).toContain("٢٥٠");
    expect(formatMoney(25_050, { locale: "en-EG" })).toContain("250");

    addClientAndInvoice();
    // Instant Arabic search: spelling variants of the same word match.
    expect(store.listClients("شركه الامل")).toHaveLength(1);
    expect(store.listInvoices({ search: "خدمه تصميم", now: NOW })).toHaveLength(1);
    expect(store.listInvoices({ search: "١", now: NOW })).toHaveLength(1); // local number 1
    expect(store.listInvoices({ search: "غير موجود", now: NOW })).toHaveLength(0);
  });

  it("notifications: dedupe, unread count, mark-all, preference off stops new entries", () => {
    const entry = {
      id: "ntf_1",
      dedupeKey: "invoice:inv_1:created",
      category: "invoice" as const,
      title: "فاتورة جديدة",
      body: "تم إنشاء فاتورة",
      now: NOW,
    };
    expect(store.notify(entry)).toBe(true);
    expect(store.notify({ ...entry, id: "ntf_2" })).toBe(false); // same dedupe key
    expect(store.unreadNotificationCount()).toBe(1);
    expect(store.markAllNotificationsRead(NOW + 1)).toBe(1);
    expect(store.unreadNotificationCount()).toBe(0);

    store.setNotificationPref("invoice", "inbox", false);
    expect(
      store.notify({ ...entry, id: "ntf_3", dedupeKey: "invoice:inv_2:created" }),
    ).toBe(false);
    expect(store.listNotifications()).toHaveLength(1);
    // 5 categories x 3 channels, all present for the settings UI.
    expect(store.listNotificationPrefs()).toHaveLength(15);
  });
});
