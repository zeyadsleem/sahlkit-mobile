import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { testDb } from "./helpers";
import type { ServerDb } from "../src/domain/ports";
import {
  SyncDbError,
  pullChangesEffect,
  pushOpsEffect,
  runService,
} from "../src/services/effect-sync";


describe("Effect service layer", () => {
  it("push/pull run as Effect programs with typed results", async () => {
    const db = testDb();
    const results = await runService(
      pushOpsEffect(db, "user_1", [
        {
          opId: "op_1",
          type: "booking.create",
          entityId: "bk_1",
          baseVersion: 0,
          payload: { slotId: "slot_demo_morning", title: "حجز" },
          createdAt: 1_000,
        },
      ]),
    );
    expect(results[0]?.outcome).toBe("applied");

    const pull = await Effect.runPromise(pullChangesEffect(db, "user_1", 0));
    expect(pull.changes).toHaveLength(1);
  });

  it("transient DB failure is retried (bounded) and then succeeds", async () => {
    const inner = testDb();
    let failures = 0;
    const flaky: ServerDb = {
      ...inner,
      async run(sql, params) {
        if (failures < 2 && sql.includes("applied_ops")) {
          failures += 1;
          throw new Error("transient D1 error");
        }
        return inner.run(sql, params);
      },
    };
    const results = await runService(
      pushOpsEffect(flaky, "user_1", [
        {
          opId: "op_flaky",
          type: "booking.create",
          entityId: "bk_flaky",
          baseVersion: 0,
          payload: { slotId: "slot_demo_morning", title: "حجز" },
          createdAt: 1_000,
        },
      ]),
    );
    expect(failures).toBe(2);
    expect(results[0]?.outcome).toBe("applied");
    const taken = await inner.get<{ taken: number }>(
      "SELECT taken FROM slots WHERE id = 'slot_demo_morning'",
    );
    expect(taken?.taken).toBe(1);
  });

  it("permanent failure surfaces as typed SyncDbError, not a raw throw", async () => {
    const broken: ServerDb = {
      async run() {
        throw new Error("db down");
      },
      async get() {
        throw new Error("db down");
      },
      async all() {
        throw new Error("db down");
      },
      async batch() {
        throw new Error("db down");
      },
    };
    const exit = await Effect.runPromiseExit(
      pullChangesEffect(broken, "user_1", 0),
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(String(exit.cause)).toContain("SyncDbError");
    }
    await expect(
      runService(pullChangesEffect(broken, "user_1", 0)),
    ).rejects.toBeInstanceOf(SyncDbError);
  });
});
