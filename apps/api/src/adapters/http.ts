import {
  API_CONTRACT_VERSION,
  CLIENT_VERSION_HEADER,
  CONTRACT_VERSION_HEADER,
  MIN_SUPPORTED_CONTRACT_VERSION,
} from "@sahlkit/contract";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { createAuth, getSessionUser, type Env, type SessionUser } from "./auth";
import { d1Db } from "../infra/d1-db";
import type { ServerDb } from "../domain/ports";
import { router } from "./router";
import { errorName, log } from "./observability";

type Variables = { requestId: string };
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

/** Triple gate for the unauthenticated local dev user. Fail-closed. */
export function isExplicitLocalDev(env: Env, requestUrl: string): boolean {
  if (env.ENVIRONMENT !== "development") return false;
  if (env.ALLOW_DEV_USER !== "true") return false;
  try {
    const host = new URL(requestUrl).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

/**
 * request-id validation: a client-supplied id is echoed/logged ONLY if
 * it is a short opaque token ([A-Za-z0-9_-]{8,128} — UUIDs and the
 * mobile client's `req_…` ids match). Anything else (oversized, spaces,
 * control chars, log-injection attempts) is replaced with a fresh UUID,
 * never reflected. The validated id lives in context; error handling
 * uses it too, not the raw header.
 */
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
export function isValidRequestId(value: string | undefined): value is string {
  return value !== undefined && REQUEST_ID_RE.test(value);
}
export function resolveRequestId(header: string | undefined): string {
  return isValidRequestId(header) ? header : crypto.randomUUID();
}

const rpcHandler = new RPCHandler(router);

/**
 * Merge middleware headers into a Response produced by a sub-handler
 * (oRPC / Better Auth return their own Response, bypassing c.header).
 * Without this, x-request-id / contract / ratelimit headers would be
 * missing exactly on RPC and auth responses.
 */
function withHeaders(
  response: Response,
  headers: Record<string, string>,
): Response {
  const merged = new Headers(response.headers);
  for (const [k, v] of Object.entries(headers)) merged.set(k, v);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: merged,
  });
}

function baseHeaders(requestId: string): Record<string, string> {
  return {
    "x-request-id": requestId,
    [CONTRACT_VERSION_HEADER]: String(API_CONTRACT_VERSION),
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
}

/** request_id on every response + structured log line (no secrets logged). */
app.use("*", async (c, next) => {
  const requestId = resolveRequestId(c.req.header("x-request-id"));
  c.set("requestId", requestId);
  c.header("x-request-id", requestId);
  c.header(CONTRACT_VERSION_HEADER, String(API_CONTRACT_VERSION));
  c.header("x-content-type-options", "nosniff");
  c.header("referrer-policy", "no-referrer");
  const started = Date.now();
  await next();
  const status = c.res.status;
  log(status >= 500 ? "error" : status >= 400 ? "warn" : "info", {
    event: "http.request",
    request_id: requestId,
    method: c.req.method,
    path: new URL(c.req.url).pathname,
    status,
    ms: Date.now() - started,
  }, c.env);
});

app.onError((error, c) => {
  log("error", {
    event: "http.unhandled_error",
    request_id: c.get("requestId"),
    method: c.req.method,
    path: new URL(c.req.url).pathname,
    status: 500,
    error_name: errorName(error),
  }, c.env);
  return c.json({ error: "internal_error" }, 500);
});

/**
 * Liveness vs readiness are separate probes:
 *  - /health/live (and /health, kept for existing monitors/smoke):
 *    the process answers. No DB, no auth — never fails on a DB outage,
 *    so an orchestrator does not restart-loop a healthy worker.
 *  - /health/ready: D1 answers AND the migrated schema is present
 *    (core tables incl. rate limits). 503 with per-check status when
 *    not ready; error details are logged, never leaked in the body.
 */
const liveness = (c: {
  env: Env;
  json: (body: unknown, status?: 200) => Response;
}) =>
  c.json({
    ok: true,
    service: "sahlkit-mobile-api",
    authEnabled: Boolean(c.env.BETTER_AUTH_SECRET),
    contractVersion: API_CONTRACT_VERSION,
    minContractVersion: MIN_SUPPORTED_CONTRACT_VERSION,
    time: new Date().toISOString(),
  });
app.get("/health", liveness);
app.get("/health/live", liveness);

export const READINESS_TABLES = [
  "user",
  "session",
  "account",
  "verification",
  "slots",
  "bookings",
  "applied_ops",
  "changes",
  "clients",
  "invoices",
  "payments",
  "rate_limit",
  "rpc_rate_limits",
] as const;

export async function checkReadiness(
  db: ServerDb,
  timeoutMs = 2_000,
): Promise<{ ready: boolean; missing: string[] }> {
  const query = db.all<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${READINESS_TABLES.map(() => "?").join(",")})`,
    [...READINESS_TABLES],
  );
  const rows = await Promise.race([
    query,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("readiness_timeout")), timeoutMs),
    ),
  ]);
  const present = new Set(rows.map((r) => r.name));
  const missing = READINESS_TABLES.filter((t) => !present.has(t));
  return { ready: missing.length === 0, missing };
}

app.get("/health/ready", async (c) => {
  try {
    const { ready, missing } = await checkReadiness(d1Db(c.env.DB));
    if (!ready) {
      log("warn", {
        event: "health.not_ready",
        request_id: c.get("requestId"),
        path: "/health/ready",
        status: 503,
        error_name: `missing_tables:${missing.join(",")}`,
      }, c.env);
      return c.json(
        { ok: false, checks: { db: "ok", schema: "missing_tables" }, missing },
        503,
      );
    }
    return c.json({
      ok: true,
      checks: { db: "ok", schema: "ok" },
      authEnabled: Boolean(c.env.BETTER_AUTH_SECRET),
      contractVersion: API_CONTRACT_VERSION,
      minContractVersion: MIN_SUPPORTED_CONTRACT_VERSION,
      time: new Date().toISOString(),
    });
  } catch (error) {
    log("error", {
      event: "health.not_ready",
      request_id: c.get("requestId"),
      path: "/health/ready",
      status: 503,
      error_name: errorName(error),
    }, c.env);
    return c.json({ ok: false, checks: { db: "error", schema: "unknown" } }, 503);
  }
});

/** Better Auth routes. Missing secret = declared 503, never a crash.
 *  Credential rate limits live in Better Auth itself, database-backed
 *  (adapters/auth.ts rateLimit + migration 0005). */
app.on(["GET", "POST"], "/api/auth/*", async (c) => {
  const auth = createAuth(c.env);
  if (!auth) {
    return c.json(
      {
        error: "auth_disabled",
        message:
          "BETTER_AUTH_SECRET is not set. Generate one locally: openssl rand -base64 32",
      },
      503,
    );
  }
  return withHeaders(
    await auth.handler(c.req.raw),
    baseHeaders(c.get("requestId")),
  );
});

/**
 * RPC rate limit: fixed 60s window, one atomic upsert in D1
 * (rpc_rate_limits) — parallel requests cannot both slip under the cap,
 * and the limit survives isolate churn (no in-memory counters).
 * Identity: the authenticated user, else the client IP. Sync push gets
 * its own bucket; unauthenticated traffic the strictest.
 */
export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export async function consumeRateLimit(
  db: ServerDb,
  bucket: string,
  identity: string,
  limit: number,
  now: number = Date.now(),
  windowMs = 60_000,
): Promise<RateLimitResult> {
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const key = `${bucket}:${identity}:${windowStart}`;
  const row = await db.get<{ count: number }>(
    `INSERT INTO rpc_rate_limits (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET count = count + 1
     RETURNING count`,
    [key, windowStart],
  );
  const count = row?.count ?? limit + 1;
  // Opportunistic prune of old windows (bounded: ~1 window in 10).
  if (count === 1 && Math.floor(windowStart / windowMs) % 10 === 0) {
    await db
      .run("DELETE FROM rpc_rate_limits WHERE window_start < ?", [
        windowStart - windowMs,
      ])
      .catch(() => undefined);
  }
  return {
    allowed: count <= limit,
    limit,
    remaining: Math.max(0, limit - count),
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((windowStart + windowMs - now) / 1000),
    ),
  };
}

function rpcLimit(env: Env, path: string, user: SessionUser | null): number {
  const override = Number(env.RPC_RATE_LIMIT_MAX);
  if (Number.isFinite(override) && override > 0) return Math.floor(override);
  if (!user) return 60;
  if (path === "/rpc/sync/push") return 120;
  return 300;
}

function clientIp(headers: Headers): string {
  return (
    headers.get("cf-connecting-ip") ??
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

app.use("/rpc/*", async (c) => {
  const path = new URL(c.req.url).pathname;

  // Release/upgrade contract: a client outside [min, current] gets a
  // declared 426 before any auth/DB work — never a silent misparse.
  // Missing/invalid header = pre-contract client = below min.
  const clientContract = Number(c.req.header(CONTRACT_VERSION_HEADER));
  if (
    !Number.isInteger(clientContract) ||
    clientContract < MIN_SUPPORTED_CONTRACT_VERSION ||
    clientContract > API_CONTRACT_VERSION
  ) {
    log("warn", {
      event: "rpc.upgrade_required",
      request_id: c.get("requestId"),
      path,
      status: 426,
      error_name: `client_contract:${c.req.header(CONTRACT_VERSION_HEADER) ?? "missing"} client:${c.req.header(CLIENT_VERSION_HEADER) ?? "unknown"}`,
    }, c.env);
    return c.json(
      {
        error: "upgrade_required",
        contractVersion: API_CONTRACT_VERSION,
        minContractVersion: MIN_SUPPORTED_CONTRACT_VERSION,
      },
      426,
    );
  }

  const auth = createAuth(c.env);
  let user: SessionUser | null = await getSessionUser(auth, c.req.raw.headers);

  if (!user && !auth && isExplicitLocalDev(c.env, c.req.url)) {
    // Explicit local-dev fallback ONLY: ENVIRONMENT=development AND
    // ALLOW_DEV_USER=true AND the request host is localhost. The shipped
    // wrangler.toml defaults to production with ALLOW_DEV_USER=false, so
    // deploying as-is can never open an unauthenticated user — the audit
    // P0 this guards. Role is member, never admin.
    user = { id: "dev-user", role: "member" };
  }

  const db = d1Db(c.env.DB);
  const extraHeaders: Record<string, string> = {};
  try {
    const limit = rpcLimit(c.env, path, user);
    const result = await consumeRateLimit(
      db,
      path === "/rpc/sync/push" ? "rpc-push" : "rpc",
      user ? `user:${user.id}` : `ip:${clientIp(c.req.raw.headers)}`,
      limit,
    );
    extraHeaders["ratelimit-limit"] = String(result.limit);
    extraHeaders["ratelimit-remaining"] = String(result.remaining);
    extraHeaders["ratelimit-reset"] = String(result.retryAfterSeconds);
    for (const [k, v] of Object.entries(extraHeaders)) c.header(k, v);
    if (!result.allowed) {
      c.header("retry-after", String(result.retryAfterSeconds));
      log("warn", {
        event: "rpc.rate_limited",
        request_id: c.get("requestId"),
        path,
        status: 429,
      }, c.env);
      return c.json(
        { error: "rate_limited", retryAfterSeconds: result.retryAfterSeconds },
        429,
      );
    }
  } catch (error) {
    // Limiter storage failed (DB down / migration 0005 not applied).
    // Authenticated work fails closed with a declared 503 (the DB it
    // needs is unavailable anyway; /health/ready reports the cause).
    // Unauthenticated requests continue to the handler, which rejects
    // them 401 — fail-closed on auth is never weakened by the limiter.
    log("error", {
      event: "rpc.rate_limit_unavailable",
      request_id: c.get("requestId"),
      path,
      status: user ? 503 : 401,
      error_name: errorName(error),
    }, c.env);
    if (user) return c.json({ error: "service_unavailable" }, 503);
  }

  const { matched, response } = await rpcHandler.handle(c.req.raw, {
    prefix: "/rpc",
    context: {
      db,
      user,
      authEnabled: Boolean(auth),
      expoAccessToken: c.env.EXPO_ACCESS_TOKEN,
    },
  });
  if (matched) {
    return withHeaders(response, {
      ...baseHeaders(c.get("requestId")),
      ...extraHeaders,
    });
  }
  return c.json({ error: "not_found" }, 404);
});

export { app };
