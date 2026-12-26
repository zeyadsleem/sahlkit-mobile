import { beforeEach, describe, expect, it } from "vitest";
import { testDb } from "./helpers";
import type { SyncOp } from "@sahlkit/contract";
import {
  pullChanges,
  pushOps,
  type ServerDb,
} from "../src/services/sync-service";


let db: ServerDb;
beforeEach(async () => {
  db = testDb();
  await db.run(
    "INSERT INTO slots (id, title, starts_at, capacity, taken) VALUES ('slot_1', 'Test', 1000, 5, 0)",
  );
});

const createOp = (n: number, slotId = "slot_1"): SyncOp => ({
  opId: `op_create_${n}`,
  type: "booking.create",
  entityId: `bk_${n}`,
  baseVersion: 0,
  payload: { slotId, title: `Booking ${n}` },
  createdAt: 1_000 + n,
});

const taken = async (slotId = "slot_1") =>
  (await db.get<{ taken: number }>("SELECT taken FROM slots WHERE id = ?", [slotId]))
    ?.taken;

describe("atomic capacity claim", () => {
  it("20 simultaneous creates for capacity 5: exactly 5 confirmed, 15 rejected", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        pushOps(db, `user_${i}`, [createOp(i)]),
      ),
    );
    const flat = results.flat();
    expect(flat.filter((r) => r.outcome === "applied")).toHaveLength(5);
    expect(flat.filter((r) => r.outcome === "rejected")).toHaveLength(15);
    expect(await taken()).toBe(5);
    const confirmed = await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM bookings WHERE status = 'confirmed'",
    );
    expect(confirmed?.n).toBe(5);
  });

  it("last seat: two racers, exactly one wins", async () => {
    await db.run("UPDATE slots SET taken = 4 WHERE id = 'slot_1'");
    const [a, b] = await Promise.all([
      pushOps(db, "user_a", [createOp(1)]),
      pushOps(db, "user_b", [createOp(2)]),
    ]);
    const outcomes = [a[0]?.outcome, b[0]?.outcome].sort();
    expect(outcomes).toEqual(["applied", "rejected"]);
    expect(await taken()).toBe(5);
  });
});

describe("idempotency", () => {
  it("same opId pushed 10x concurrently: seat claimed once, one applied", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => pushOps(db, "user_1", [createOp(1)])),
    );
    const flat = results.flat();
    expect(flat.filter((r) => r.outcome === "applied")).toHaveLength(1);
    expect(
      flat.filter((r) => r.outcome === "duplicate" || r.outcome === "conflict"),
    ).toHaveLength(9);
    expect(await taken()).toBe(1);
    // Sequential replay after completion returns the original result.
    const replay = await pushOps(db, "user_1", [createOp(1)]);
    expect(replay[0]?.outcome).toBe("duplicate");
    expect(replay[0]?.status).toBe("confirmed");
    expect(await taken()).toBe(1);
  });

  it("retry storm: 30 replays of a rejected op never claim a seat", async () => {
    await db.run("UPDATE slots SET taken = 5 WHERE id = 'slot_1'");
    const first = await pushOps(db, "user_1", [createOp(1)]);
    expect(first[0]?.outcome).toBe("rejected");
    await Promise.all(
      Array.from({ length: 30 }, () => pushOps(db, "user_1", [createOp(1)])),
    );
    expect(await taken()).toBe(5);
  });
});

describe("conditional cancel", () => {
  it("double cancel concurrently: seat freed exactly once", async () => {
    await pushOps(db, "user_1", [createOp(1)]);
    expect(await taken()).toBe(1);
    const cancel = (n: number): SyncOp => ({
      opId: `op_cancel_${n}`,
      type: "booking.cancel",
      entityId: "bk_1",
      baseVersion: 1,
      payload: {},
      createdAt: 2_000 + n,
    });
    const results = await Promise.all([
      pushOps(db, "user_1", [cancel(1)]),
      pushOps(db, "user_1", [cancel(2)]),
    ]);
    expect(results.flat().every((r) => r.status === "cancelled")).toBe(true);
    expect(await taken()).toBe(0);
  });

  it("cancel frees a seat that a racing create can then claim — never over capacity", async () => {
    await db.run("UPDATE slots SET capacity = 1 WHERE id = 'slot_1'");
    await pushOps(db, "user_1", [createOp(1)]);
    const cancel: SyncOp = {
      opId: "op_cancel_1",
      type: "booking.cancel",
      entityId: "bk_1",
      baseVersion: 1,
      payload: {},
      createdAt: 2_000,
    };
    await Promise.all([
      pushOps(db, "user_1", [cancel]),
      pushOps(db, "user_2", [createOp(2)]),
      pushOps(db, "user_3", [createOp(3)]),
    ]);
    const t = await taken();
    expect(t).toBeLessThanOrEqual(1);
    const confirmed = await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM bookings WHERE status = 'confirmed'",
    );
    expect(confirmed?.n).toBe(t);
  });

  it("cross-user cancel fails closed and changes nothing", async () => {
    await pushOps(db, "user_1", [createOp(1)]);
    const attack: SyncOp = {
      opId: "op_attack",
      type: "booking.cancel",
      entityId: "bk_1",
      baseVersion: 1,
      payload: {},
      createdAt: 2_000,
    };
    const [res] = await pushOps(db, "user_2", [attack]);
    expect(res?.outcome).toBe("rejected");
    expect(await taken()).toBe(1);
    const row = await db.get<{ status: string }>(
      "SELECT status FROM bookings WHERE id = 'bk_1'",
    );
    expect(row?.status).toBe("confirmed");
  });
});

describe("pull feed", () => {
  it("ordered changes, cursor advances, tombstone propagates, no cross-user leak", async () => {
    await pushOps(db, "user_1", [createOp(1)]);
    await pushOps(db, "user_2", [createOp(2)]);
    await pushOps(db, "user_1", [
      {
        opId: "op_cancel_1",
        type: "booking.cancel",
        entityId: "bk_1",
        baseVersion: 1,
        payload: {},
        createdAt: 2_000,
      },
    ]);

    const pull = await pullChanges(db, "user_1", 0);
    expect(pull.changes.map((c) => c.status)).toEqual(["confirmed", "cancelled"]);
    expect(pull.changes[1]?.tombstone).toBe(true);
    expect(pull.changes[1]?.version).toBe(2);
    expect(pull.latestSeq).toBe(pull.changes[1]?.serverSeq);

    const empty = await pullChanges(db, "user_1", pull.latestSeq);
    expect(empty.changes).toHaveLength(0);

    const other = await pullChanges(db, "user_2", 0);
    expect(other.changes).toHaveLength(1);
    expect(other.changes[0]?.entityId).toBe("bk_2");
  });
});
