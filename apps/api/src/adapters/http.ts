import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { createAuth, getSessionUser, type Env, type SessionUser } from "./auth";
import { d1Db } from "../infra/d1-db";
import { router } from "./router";
import { errorName, log } from "./observability";

const app = new Hono<{ Bindings: Env }>();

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
const rpcHandler = new RPCHandler(router);

/** request_id on every response + structured log line (no secrets logged). */
app.use("*", async (c, next) => {
  const requestId = c.req.header("x-request-id") ?? crypto.randomUUID();
  c.header("x-request-id", requestId);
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
  });
});

app.onError((error, c) => {
  log("error", {
    event: "http.unhandled_error",
    request_id: c.req.header("x-request-id") ?? undefined,
    method: c.req.method,
    path: new URL(c.req.url).pathname,
    status: 500,
    error_name: errorName(error),
  });
  return c.json({ error: "internal_error" }, 500);
});

app.get("/health", (c) =>
  c.json({
    ok: true,
    service: "sahlkit-mobile-api",
    authEnabled: Boolean(c.env.BETTER_AUTH_SECRET),
    time: new Date().toISOString(),
  }),
);

/** Better Auth routes. Missing secret = declared 503, never a crash. */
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
  return auth.handler(c.req.raw);
});

app.use("/rpc/*", async (c) => {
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

  const { matched, response } = await rpcHandler.handle(c.req.raw, {
    prefix: "/rpc",
    context: {
      db: d1Db(c.env.DB),
      user,
      authEnabled: Boolean(auth),
      expoAccessToken: c.env.EXPO_ACCESS_TOKEN,
    },
  });
  if (matched) return response;
  return c.json({ error: "not_found" }, 404);
});

export { app };
