import { describe, expect, it } from "vitest";
import {
  app,
  checkReadiness,
  consumeRateLimit,
  isValidRequestId,
  resolveRequestId,
} from "../src/adapters/http";
import type { Env } from "../src/adapters/auth";
import type { ServerDb } from "../src/domain/ports";
import { testDb } from "./helpers";

/** Minimal D1Database shim over the node:sqlite ServerDb (migrations applied). */
function fakeD1(db: ServerDb): D1Database {
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    run: async () => ({ meta: { changes: (await db.run(sql, params)).changes } }),
    first: async <T>() => (await db.get<T>(sql, params)) ?? null,
    all: async <T>() => ({ results: await db.all<T>(sql, params) }),
    raw: async () => {
      const rows = await db.all<Record<string, unknown>>(sql, params);
      return rows.map((r) => Object.values(r));
    },
  });
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: { run: () => Promise<unknown> }[]) => {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
}

const brokenDb = {
  prepare: () => {
    throw new Error("no d1 in test");
  },
  batch: async () => {
    throw new Error("no d1 in test");
  },
} as unknown as D1Database;

const rpcInit = (headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify({ json: { sinceSeq: 0 } }),
});

describe("request-id validation", () => {
  it("accepts UUIDs and client req_ ids, replaces everything else", () => {
    expect(isValidRequestId("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isValidRequestId("req_m3abc_1_x9y8z7")).toBe(true);
    expect(isValidRequestId("short")).toBe(false);
    expect(isValidRequestId("has space in it......")).toBe(false);
    expect(isValidRequestId("x".repeat(200))).toBe(false);
    expect(isValidRequestId('evil"\n{"level":"error"}')).toBe(false);
    expect(isValidRequestId(undefined)).toBe(false);
    expect(resolveRequestId("req_valid_123")).toBe("req_valid_123");
    expect(resolveRequestId("bad id!")).not.toBe("bad id!");
  });

  it("echoes a valid id, never reflects an invalid one", async () => {
    const env = { DB: brokenDb } as Env;
    const good = await app.request(
      "http://localhost/health/live",
      { headers: { "x-request-id": "req_client_123" } },
      env,
    );
    expect(good.headers.get("x-request-id")).toBe("req_client_123");
    const bad = await app.request(
      "http://localhost/health/live",
      { headers: { "x-request-id": "bad id with spaces and length" } },
      env,
    );
    expect(bad.headers.get("x-request-id")).not.toBe(
      "bad id with spaces and length",
    );
    expect(isValidRequestId(bad.headers.get("x-request-id") ?? undefined)).toBe(true);
  });
});

describe("health: liveness separate from readiness", () => {
  it("liveness answers 200 even when the DB is down", async () => {
    for (const path of ["/health", "/health/live"]) {
      const res = await app.request(`http://localhost${path}`, {}, {
        DB: brokenDb,
      } as Env);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
    }
  });

  it("readiness is 503 when the DB is down, 200 when schema is migrated", async () => {
    const down = await app.request("http://localhost/health/ready", {}, {
      DB: brokenDb,
    } as Env);
    expect(down.status).toBe(503);
    expect(((await down.json()) as { checks: { db: string } }).checks.db).toBe("error");

    const up = await app.request("http://localhost/health/ready", {}, {
      DB: fakeD1(testDb()),
    } as Env);
    expect(up.status).toBe(200);
    const body = (await up.json()) as { checks: unknown; contractVersion: number };
    expect(body.checks).toEqual({ db: "ok", schema: "ok" });
    expect(body.contractVersion).toBe(1);
  });

  it("readiness names missing tables (unmigrated DB is not ready)", async () => {
    const empty: ServerDb = {
      run: async () => ({ changes: 0 }),
      get: async () => undefined,
      all: async () => [{ name: "user" }] as never[],
      batch: async () => [],
    };
    const { ready, missing } = await checkReadiness(empty);
    expect(ready).toBe(false);
    expect(missing).toContain("rate_limit");
    expect(missing).toContain("rpc_rate_limits");
    expect(missing).not.toContain("user");
  });
});

describe("release/upgrade contract (426)", () => {
  it("missing or out-of-window contract version gets 426 before auth", async () => {
    const env = { DB: fakeD1(testDb()), ENVIRONMENT: "production" } as Env;
    for (const headers of [
      {},
      { "x-sahlkit-contract-version": "0" },
      { "x-sahlkit-contract-version": "99" },
      { "x-sahlkit-contract-version": "banana" },
    ]) {
      const res = await app.request(
        "http://localhost/rpc/sync/pull",
        rpcInit(headers),
        env,
      );
      expect(res.status).toBe(426);
      expect(((await res.json()) as { error: string }).error).toBe("upgrade_required");
    }
    // Current version passes the gate and hits fail-closed auth instead.
    const ok = await app.request(
      "http://localhost/rpc/sync/pull",
      rpcInit({ "x-sahlkit-contract-version": "1" }),
      env,
    );
    expect(ok.status).toBe(401);
    expect(ok.headers.get("x-sahlkit-contract-version")).toBe("1");
  });
});

describe("RPC rate limits (atomic D1 fixed window)", () => {
  it("parallel consumers: exactly `limit` allowed, the rest 429-shaped", async () => {
    const db = testDb();
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        consumeRateLimit(db, "rpc", "user:u1", 5, 1_700_000_000_000),
      ),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(results.filter((r) => !r.allowed)).toHaveLength(5);
    // A different identity has its own window.
    const other = await consumeRateLimit(db, "rpc", "user:u2", 5, 1_700_000_000_000);
    expect(other.allowed).toBe(true);
    // Next window resets.
    const next = await consumeRateLimit(db, "rpc", "user:u1", 5, 1_700_000_061_000);
    expect(next.allowed).toBe(true);
    expect(next.remaining).toBe(4);
  });

  it("HTTP: exceeding the limit returns 429 + Retry-After + ratelimit headers", async () => {
    const env = {
      DB: fakeD1(testDb()),
      ENVIRONMENT: "production",
      RPC_RATE_LIMIT_MAX: "3",
    } as Env;
    const headers = { "x-sahlkit-contract-version": "1" };
    const statuses: number[] = [];
    let last: Response | undefined;
    for (let i = 0; i < 5; i++) {
      last = await app.request("http://localhost/rpc/sync/pull", rpcInit(headers), env);
      statuses.push(last.status);
    }
    // First 3 pass the limiter (then 401 fail-closed), rest are 429.
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
    expect(last?.headers.get("retry-after")).toBeTruthy();
    expect(last?.headers.get("ratelimit-limit")).toBe("3");
    expect(((await last?.json()) as { error: string }).error).toBe("rate_limited");
  });
});

describe("auth rate limits (Better Auth, database-backed)", () => {
  it("sign-in is capped at 10 per 5 minutes per IP, then 429", async () => {
    const env = {
      DB: fakeD1(testDb()),
      ENVIRONMENT: "production",
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123456789",
      BETTER_AUTH_URL: "http://localhost:8787",
    } as Env;
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await app.request(
        "http://localhost:8787/api/auth/sign-in/email",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "cf-connecting-ip": "203.0.113.7",
          },
          body: JSON.stringify({
            email: "nobody@example.com",
            password: "wrong-password-123",
          }),
        },
        env,
      );
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10)).not.toContain(429);
    expect(statuses[10]).toBe(429);
    expect(statuses[11]).toBe(429);
  });
});
