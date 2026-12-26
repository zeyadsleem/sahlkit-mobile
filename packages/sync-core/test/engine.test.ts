import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import {
  OUTBOX_RETENTION_MS,
  backoffMs,
  createLocalStore,
  syncOnce,
  type LocalStore,
  type SqlDb,
  type SyncTransport,
} from "../src/index";

/** node:sqlite adapter — same SqlDb surface expo-sqlite backs on device. */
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

let store: LocalStore;
beforeEach(() => {
  store = createLocalStore(nodeDb());
  store.init();
  store.seedSlots([
    { id: "slot_1", title: "حصة صباحية", startsAt: 1_000, capacity: 1, taken: 0 },
  ]);
});

const create = (n: number) =>
  store.createBooking({
    id: `bk_${n}`,
    opId: `op_${n}`,
    slotId: "slot_1",
    title: `حجز ${n}`,
    now: 1_000 + n,
  });

describe("local write = entity + outbox in one transaction", () => {
  it("creates a pending booking and exactly one pending op", () => {
    const b = create(1);
    expect(b.status).toBe("pending");
    expect(store.listBookings()).toHaveLength(1);
    expect(store.outboxCounts()).toEqual({ pending: 1, sending: 0, failed: 0 });
  });

  it("rolls back both rows when the op insert fails (duplicate opId)", () => {
    create(1);
    expect(() =>
      store.createBooking({
        id: "bk_2",
        opId: "op_1",
        slotId: "slot_1",
        title: "x",
        now: 2_000,
      }),
    ).toThrow();
    expect(store.listBookings().map((b) => b.id)).toEqual(["bk_1"]);
    expect(store.outboxCounts().pending).toBe(1);
  });

  it("cancelling a never-sent booking removes booking + op atomically", () => {
    create(1);
    expect(store.cancelBooking({ id: "bk_1", opId: "op_c1", now: 3_000 })).toBe(true);
    expect(store.listBookings()).toHaveLength(0);
    expect(store.outboxCounts()).toEqual({ pending: 0, sending: 0, failed: 0 });
  });

  it("double cancel: exactly one wins", () => {
    create(1);
    store.applyPushResults(
      [{ opId: "op_1", entityId: "bk_1", outcome: "applied", status: "confirmed", version: 1, serverSeq: 1 }],
      2_000,
    );
    const first = store.cancelBooking({ id: "bk_1", opId: "op_c1", now: 3_000 });
    const second = store.cancelBooking({ id: "bk_1", opId: "op_c2", now: 3_001 });
    expect([first, second]).toEqual([true, false]);
    expect(store.outboxCounts().pending).toBe(1);
  });
});

describe("outbox claim lease", () => {
  it("two concurrent runners never claim the same op", () => {
    create(1);
    create(2);
    create(3);
    const a = store.claimOutbox({ now: 5_000, leaseMs: 30_000, limit: 100, owner: "a" });
    const b = store.claimOutbox({ now: 5_000, leaseMs: 30_000, limit: 100, owner: "b" });
    expect(a).toHaveLength(3);
    expect(b).toHaveLength(0);
  });

  it("expired lease is reclaimable (crash recovery), live lease is not", () => {
    create(1);
    store.claimOutbox({ now: 5_000, leaseMs: 1_000, limit: 100, owner: "a" });
    expect(
      store.claimOutbox({ now: 5_500, leaseMs: 1_000, limit: 100, owner: "b" }),
    ).toHaveLength(0);
    expect(
      store.claimOutbox({ now: 6_001, leaseMs: 1_000, limit: 100, owner: "b" }),
    ).toHaveLength(1);
  });

  it("transient failures NEVER kill an op: still pending after 12 failures, error recorded", () => {
    create(1);
    let now = 10_000;
    for (let i = 0; i < 12; i += 1) {
      const ops = store.claimOutbox({ now, leaseMs: 1_000, limit: 100, owner: "a" });
      expect(ops).toHaveLength(1);
      store.releaseFailed(["op_1"], now, "network down");
      now += 600_000; // jump past any backoff
    }
    expect(store.outboxCounts()).toEqual({ pending: 1, sending: 0, failed: 0 });
    expect(store.lastOutboxError()).toBe("network down");
    expect(backoffMs(1, 0)).toBe(500);
    expect(backoffMs(3, 0)).toBe(2_000);
    expect(backoffMs(30, 1)).toBe(256_000); // capped growth, <= 5min
    expect(backoffMs(100, 1)).toBeLessThanOrEqual(300_000);
  });

  it("manual retryOutbox makes ops due now and revives legacy failed rows", () => {
    create(1);
    create(2);
    store.releaseFailed(["op_1"], 10_000, "offline"); // backoff in future
    // Simulate a legacy terminal row written by the old version.
    store.applyPushResults(
      [{ opId: "op_2", entityId: "bk_2", outcome: "conflict", status: "pending", version: 0, serverSeq: 0 }],
      10_000,
    );
    expect(store.claimOutbox({ now: 10_001, leaseMs: 1_000, limit: 100, owner: "a" })).toHaveLength(0);
    expect(store.retryOutbox(10_002)).toBe(2);
    expect(store.lastOutboxError()).toBeNull();
    expect(
      store.claimOutbox({ now: 10_002, leaseMs: 1_000, limit: 100, owner: "a" }),
    ).toHaveLength(2);
  });

  it("conflict outcome requeues forever (never terminal) until duplicate resolves it", () => {
    create(1);
    let now = 10_000;
    for (let i = 0; i < 8; i += 1) {
      store.applyPushResults(
        [{ opId: "op_1", entityId: "bk_1", outcome: "conflict", status: "pending", version: 0, serverSeq: 0 }],
        now,
      );
      now += 600_000;
    }
    expect(store.outboxCounts()).toEqual({ pending: 1, sending: 0, failed: 0 });
    store.applyPushResults(
      [{ opId: "op_1", entityId: "bk_1", outcome: "duplicate", status: "confirmed", version: 1, serverSeq: 3 }],
      now,
    );
    expect(store.outboxCounts()).toEqual({ pending: 0, sending: 0, failed: 0 });
    expect(store.listBookings()[0]?.status).toBe("confirmed");
  });
});

describe("apply results / pull guards", () => {
  it("rejected claim is final: booking rejected, op gone, no retry queued", () => {
    create(1);
    store.applyPushResults(
      [{ opId: "op_1", entityId: "bk_1", outcome: "rejected", status: "rejected", version: 1, serverSeq: 7 }],
      2_000,
    );
    expect(store.listBookings()[0]?.status).toBe("rejected");
    expect(store.outboxCounts()).toEqual({ pending: 0, sending: 0, failed: 0 });
  });

  it("stale pull never overwrites newer local version; tombstone hides row", () => {
    store.applyPull([
      { serverSeq: 5, entity: "booking", entityId: "bk_9", slotId: "slot_1", title: "جديد", status: "confirmed", version: 3, tombstone: false, updatedAt: 5_000 },
    ]);
    store.applyPull([
      { serverSeq: 4, entity: "booking", entityId: "bk_9", slotId: "slot_1", title: "قديم", status: "pending", version: 2, tombstone: false, updatedAt: 4_000 },
    ]);
    const b = store.listBookings()[0];
    expect(b?.title).toBe("جديد");
    expect(b?.version).toBe(3);
    expect(store.getLastSeq()).toBe(5);

    store.applyPull([
      { serverSeq: 6, entity: "booking", entityId: "bk_9", slotId: "slot_1", title: "جديد", status: "cancelled", version: 4, tombstone: true, updatedAt: 6_000 },
    ]);
    expect(store.listBookings()).toHaveLength(0);
    expect(store.getLastSeq()).toBe(6);
  });
});

describe("syncOnce orchestration", () => {
  it("push+pull round applies verdicts and counts outcomes", async () => {
    create(1);
    create(2);
    const transport: SyncTransport = {
      push: async (ops) =>
        ops.map((op, i) => ({
          opId: op.opId,
          entityId: op.entityId,
          outcome: i === 0 ? ("applied" as const) : ("rejected" as const),
          status: i === 0 ? ("confirmed" as const) : ("rejected" as const),
          version: 1,
          serverSeq: 10 + i,
        })),
      pull: async () => ({ changes: [], latestSeq: 11 }),
    };
    const report = await syncOnce(store, transport, { now: 20_000 });
    expect(report).toMatchObject({ pushed: 2, applied: 1, rejected: 1, transportFailed: false });
    expect(store.listBookings().map((b) => b.status).sort()).toEqual(["confirmed", "rejected"]);
    expect(store.outboxCounts().pending).toBe(0);
  });

  it("transport failure requeues with backoff instead of losing ops", async () => {
    create(1);
    const transport: SyncTransport = {
      push: async () => {
        throw new Error("offline");
      },
      pull: async () => ({ changes: [], latestSeq: 0 }),
    };
    const report = await syncOnce(store, transport, { now: 20_000 });
    expect(report.transportFailed).toBe(true);
    expect(store.outboxCounts()).toEqual({ pending: 1, sending: 0, failed: 0 });
    expect(store.listBookings()[0]?.status).toBe("pending");
  });

  it("retry after lost response: same opId is resent, server duplicate is harmless", async () => {
    create(1);
    const seen: string[] = [];
    let calls = 0;
    const transport: SyncTransport = {
      push: async (ops) => {
        calls += 1;
        seen.push(...ops.map((o) => o.opId));
        if (calls === 1) throw new Error("response lost");
        return ops.map((op) => ({
          opId: op.opId,
          entityId: op.entityId,
          outcome: "duplicate" as const,
          status: "confirmed" as const,
          version: 1,
          serverSeq: 3,
        }));
      },
      pull: async () => ({ changes: [], latestSeq: 3 }),
    };
    await syncOnce(store, transport, { now: 20_000 });
    // backoff has not elapsed yet: nothing claimed
    const early = await syncOnce(store, transport, { now: 20_100 });
    expect(early.pushed).toBe(0);
    const later = await syncOnce(store, transport, { now: 200_000 });
    expect(later.duplicates).toBe(1);
    expect(seen).toEqual(["op_1", "op_1"]);
    expect(store.listBookings()[0]?.status).toBe("confirmed");
  });
});

describe("account isolation on a shared device", () => {
  it("rows of one owner are invisible to another; wipe retains unsynced ops in-namespace", () => {
    store.setOwner("user_a");
    create(1);
    store.applyPull([
      { serverSeq: 9, entity: "booking", entityId: "bk_a", slotId: "slot_1", title: "أ", status: "confirmed", version: 1, tombstone: false, updatedAt: 5_000 },
    ]);
    expect(store.listBookings()).toHaveLength(2);
    expect(store.getLastSeq()).toBe(9);

    store.setOwner("user_b");
    expect(store.listBookings()).toHaveLength(0);
    expect(store.outboxCounts()).toEqual({ pending: 0, sending: 0, failed: 0 });
    expect(store.getLastSeq()).toBe(0);
    expect(
      store.claimOutbox({ now: 999_999, leaseMs: 1_000, limit: 100, owner: "b" }),
    ).toHaveLength(0);
    create(2);
    expect(store.listBookings()).toHaveLength(1);

    // Sign-out wipe: user_a SYNCED data gone (bk_a, cursor), user_b
    // untouched, slots stay — but the UNSYNCED op + its booking are
    // retained in user_a's namespace, not deleted (retention contract).
    const wipe = store.wipeOwnerData("user_a", 50_000);
    expect(wipe.retainedOps).toBe(1);
    expect(wipe.retainUntil).toBe(50_000 + OUTBOX_RETENTION_MS);
    store.setOwner("user_b");
    expect(store.listBookings()).toHaveLength(1); // only bk_2
    expect(store.outboxMetrics(50_000).retainedTotal).toBe(1);
    expect(
      store.claimOutbox({ now: 999_999, leaseMs: 1_000, limit: 100, owner: "b" })
        .map((o) => o.opId),
    ).toEqual(["op_2"]); // retained op_1 is unclaimable by user_b
    store.setOwner("user_a");
    // Retained pending booking survives; synced bk_a was wiped.
    expect(store.listBookings().map((b) => b.id)).toEqual(["bk_1"]);
    expect(store.outboxCounts()).toEqual({ pending: 0, sending: 0, failed: 0 });
    expect(store.getLastSeq()).toBe(0);
    // Same owner returns within retention: op claimable again.
    expect(store.restoreOwnerOutbox("user_a", 60_000)).toBe(1);
    expect(store.outboxCounts().pending).toBe(1);
    expect(store.listSlots()).toHaveLength(1);
  });

  it("retention expiry purges the namespace; returning after expiry restores nothing", () => {
    store.setOwner("user_a");
    create(1);
    store.wipeOwnerData("user_a", 10_000);
    store.setOwner("user_b");
    create(2);
    // Before deadline: purge is a no-op.
    expect(store.purgeExpiredRetainedOutbox(10_000 + OUTBOX_RETENTION_MS - 1)).toBe(0);
    expect(store.outboxMetrics(10_000).retainedTotal).toBe(1);
    // After deadline: op + retained booking gone, user_b untouched.
    expect(store.purgeExpiredRetainedOutbox(10_000 + OUTBOX_RETENTION_MS + 1)).toBe(1);
    expect(store.outboxMetrics(10_000).retainedTotal).toBe(0);
    store.setOwner("user_a");
    expect(store.restoreOwnerOutbox("user_a", 10_000 + OUTBOX_RETENTION_MS + 2)).toBe(0);
    expect(store.listBookings()).toHaveLength(0);
    store.setOwner("user_b");
    expect(store.listBookings()).toHaveLength(1);
    expect(store.outboxCounts().pending).toBe(1);
  });

  it("wipe with nothing unsynced retains nothing and clears counters/cursor", () => {
    store.setOwner("user_a");
    store.applyPull([
      { serverSeq: 3, entity: "booking", entityId: "bk_s", slotId: "slot_1", title: "متزامن", status: "confirmed", version: 1, tombstone: false, updatedAt: 5_000 },
    ]);
    const wipe = store.wipeOwnerData("user_a", 20_000);
    expect(wipe).toEqual({ retainedOps: 0, retainUntil: null });
    expect(store.listBookings()).toHaveLength(0);
    expect(store.getLastSeq()).toBe(0);
  });

  it("outboxMetrics reports depth, due, age, attempts, by-type", async () => {
    create(1);
    create(2);
    const failing: SyncTransport = {
      push: async () => { throw new Error("offline"); },
      pull: async () => ({ changes: [], latestSeq: 0 }),
    };
    const report = await syncOnce(store, failing, { now: 5_000 });
    expect(report.transportFailed).toBe(true);
    expect(report.outbox.pending).toBe(2);
    expect(report.durationMs).toBeGreaterThanOrEqual(0);
    const m = store.outboxMetrics(5_000);
    expect(m.pending).toBe(2);
    expect(m.total).toBe(2);
    expect(m.due).toBe(0); // both in backoff after the failure
    expect(m.oldestPendingAgeMs).toBe(5_000 - 1_001);
    expect(m.maxAttempts).toBe(1);
    expect(m.totalAttempts).toBe(2);
    expect(m.byType).toEqual({ "booking.create": 2 });
    expect(m.nextAttemptAt).toBeGreaterThan(5_000);
    expect(m.retainedTotal).toBe(0);
  });

  it("cancel cannot touch another owner's booking", () => {
    store.setOwner("user_a");
    create(1);
    store.setOwner("user_b");
    expect(store.cancelBooking({ id: "bk_1", opId: "op_x", now: 5_000 })).toBe(false);
    store.setOwner("user_a");
    expect(store.listBookings()[0]?.status).toBe("pending");
  });
});
