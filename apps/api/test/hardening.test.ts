import { describe, expect, it } from "vitest";
import type { SyncOp } from "@sahlkit/contract";
import { app, isExplicitLocalDev } from "../src/adapters/http";
import type { Env } from "../src/adapters/auth";
import type { ServerDb } from "../src/domain/ports";
import { sendPushToUser } from "../src/services/push-service";
import {
  STALE_CLAIM_MS,
  pushOps,
  registerPushToken,
  unregisterPushToken,
} from "../src/services/sync-service";
import { testDb } from "./helpers";

const createOp = (n: number): SyncOp => ({
  opId: `op_hard_${n}`,
  type: "booking.create",
  entityId: `bk_hard_${n}`,
  baseVersion: 0,
  payload: { slotId: "slot_1", title: `Booking ${n}` },
  createdAt: 1_000 + n,
});

async function seededDb(): Promise<ServerDb> {
  const db = testDb();
  await db.run(
    "INSERT INTO slots (id, title, starts_at, capacity, taken) VALUES ('slot_1', 'Test', 1000, 5, 0)",
  );
  return db;
}

describe("atomic batch writes", () => {
  it("batch failure rolls back seat + booking + change + result, claim released for retry", async () => {
    const inner = await seededDb();
    let failOnce = true;
    const flaky: ServerDb = {
      ...inner,
      async batch(statements) {
        if (failOnce) {
          failOnce = false;
          // Execute the real batch, then simulate a crash AFTER the first
          // statement would have committed in a non-atomic design: the
          // transaction must leave nothing behind.
          return inner.batch([
            ...statements,
            { sql: "INSERT INTO no_such_table VALUES (1)" },
          ]);
        }
        return inner.batch(statements);
      },
    };
    await expect(pushOps(flaky, "user_1", [createOp(1)])).rejects.toThrow();
    const taken = await inner.get<{ taken: number }>(
      "SELECT taken FROM slots WHERE id = 'slot_1'",
    );
    expect(taken?.taken).toBe(0);
    expect(
      (await inner.get<{ n: number }>("SELECT COUNT(*) AS n FROM bookings"))?.n,
    ).toBe(0);
    expect(
      (await inner.get<{ n: number }>("SELECT COUNT(*) AS n FROM changes"))?.n,
    ).toBe(0);
    // Claim released: the same op retries cleanly and wins exactly one seat.
    const retry = await pushOps(flaky, "user_1", [createOp(1)]);
    expect(retry[0]?.outcome).toBe("applied");
    expect(
      (await inner.get<{ taken: number }>(
        "SELECT taken FROM slots WHERE id = 'slot_1'",
      ))?.taken,
    ).toBe(1);
  });

  it("stale crashed claim is taken over without double-claiming a seat", async () => {
    const db = await seededDb();
    const now = 10_000_000;
    // Simulate a crashed owner: claim row exists, result never stored.
    await db.run(
      "INSERT INTO applied_ops (op_id, user_id, result_json, created_at) VALUES (?, ?, NULL, ?)",
      [createOp(2).opId, "user_1", now - STALE_CLAIM_MS - 1],
    );
    const fresh = await pushOps(db, "user_1", [createOp(2)], now);
    expect(fresh[0]?.outcome).toBe("applied");
    expect(
      (await db.get<{ taken: number }>(
        "SELECT taken FROM slots WHERE id = 'slot_1'",
      ))?.taken,
    ).toBe(1);
    // A fresh (non-stale) in-flight claim still conflicts, never steals.
    await db.run(
      "INSERT INTO applied_ops (op_id, user_id, result_json, created_at) VALUES (?, ?, NULL, ?)",
      [createOp(3).opId, "user_1", now],
    );
    const inflight = await pushOps(db, "user_1", [createOp(3)], now + 1_000);
    expect(inflight[0]?.outcome).toBe("conflict");
  });
});

describe("push sending (server)", () => {
  it("sends via Expo Push Service and prunes DeviceNotRegistered tokens", async () => {
    const db = await seededDb();
    await registerPushToken(db, "user_1", "ExponentPushToken[alive]", "android");
    await registerPushToken(db, "user_1", "ExponentPushToken[dead]", "ios");
    await registerPushToken(db, "user_2", "ExponentPushToken[other]", "ios");

    const calls: unknown[] = [];
    const fakeFetch = async (_url: string, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({
          data: [
            { status: "ok" },
            {
              status: "error",
              details: { error: "DeviceNotRegistered" },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const report = await sendPushToUser(
      db,
      "user_1",
      { title: "t", body: "b" },
      { fetchFn: fakeFetch as typeof fetch },
    );
    expect(report).toEqual({ sent: 1, pruned: 1 });
    expect(calls).toHaveLength(1);
    const remaining = await db.all<{ token: string }>(
      "SELECT token FROM push_tokens ORDER BY token",
    );
    expect(remaining.map((r) => r.token)).toEqual([
      "ExponentPushToken[alive]",
      "ExponentPushToken[other]",
    ]);
  });

  it("unregister on sign-out removes only the caller's token", async () => {
    const db = await seededDb();
    await registerPushToken(db, "user_1", "tok_shared", "android");
    await unregisterPushToken(db, "user_2", "tok_shared"); // not owner
    expect(
      (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM push_tokens"))?.n,
    ).toBe(1);
    await unregisterPushToken(db, "user_1", "tok_shared");
    expect(
      (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM push_tokens"))?.n,
    ).toBe(0);
  });
});

describe("fail-closed dev user gate (P0)", () => {
  const fakeDb = {
    prepare: () => {
      throw new Error("no d1 in test");
    },
    batch: async () => {
      throw new Error("no d1 in test");
    },
  } as unknown as D1Database;

  async function pushStatus(env: Partial<Env>, url: string): Promise<number> {
    const res = await app.request(
      url,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-sahlkit-contract-version": "1",
        },
        body: JSON.stringify({ json: { ops: [createOp(9)] } }),
      },
      { DB: fakeDb, ...env } as Env,
    );
    return res.status;
  }

  it("shipped defaults (production) reject unauthenticated sync with 401", async () => {
    expect(
      await pushStatus(
        { ENVIRONMENT: "production", ALLOW_DEV_USER: "false" },
        "http://localhost/rpc/sync/push",
      ),
    ).toBe(401);
  });

  it("development alone is not enough: no opt-in, no dev user", async () => {
    expect(
      await pushStatus(
        { ENVIRONMENT: "development" },
        "http://localhost/rpc/sync/push",
      ),
    ).toBe(401);
    expect(
      await pushStatus(
        { ENVIRONMENT: "development", ALLOW_DEV_USER: "false" },
        "http://localhost/rpc/sync/push",
      ),
    ).toBe(401);
  });

  it("opt-in on a public host is still closed (deployed worker)", async () => {
    expect(
      await pushStatus(
        { ENVIRONMENT: "development", ALLOW_DEV_USER: "true" },
        "https://sahlkit-mobile-api.example.workers.dev/rpc/sync/push",
      ),
    ).toBe(401);
  });

  it("only development + ALLOW_DEV_USER=true + localhost admits the dev user", async () => {
    // 503 (rate-limiter storage throws on the fake DB, authenticated
    // work fails closed) proves the request passed auth as dev-user;
    // every other combination above stopped at 401.
    expect(
      await pushStatus(
        { ENVIRONMENT: "development", ALLOW_DEV_USER: "true" },
        "http://localhost:8787/rpc/sync/push",
      ),
    ).toBe(503);
    expect(
      isExplicitLocalDev(
        { DB: fakeDb, ENVIRONMENT: "development", ALLOW_DEV_USER: "true" },
        "http://127.0.0.1:8787/rpc/sync/push",
      ),
    ).toBe(true);
    expect(
      isExplicitLocalDev(
        { DB: fakeDb, ENVIRONMENT: "production", ALLOW_DEV_USER: "true" },
        "http://localhost/rpc/sync/push",
      ),
    ).toBe(false);
  });
});
