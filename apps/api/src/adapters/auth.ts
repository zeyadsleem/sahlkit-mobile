import { expo } from "@better-auth/expo";
import { APIError, betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { MIN_PASSWORD_LENGTH, validatePassword } from "../domain/password-policy";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/d1";
import { schema } from "../infra/schema";

export interface Env {
  DB: D1Database;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  ENVIRONMENT?: string;
  /** Must be exactly "true" (plus development + localhost) to enable the
   *  unauthenticated local dev user. Defaults closed everywhere. */
  ALLOW_DEV_USER?: string;
  /** Optional Expo enhanced-push-security token for server sending. */
  EXPO_ACCESS_TOKEN?: string;
  /** Optional: your own mailer endpoint for password-reset emails.
   *  Receives POST { to, url }. Without it, reset links are only logged
   *  in development and password reset is a declared degraded mode in
   *  production (no email provider signup is forced by the template). */
  RESET_EMAIL_WEBHOOK_URL?: string;
  /** evlog Axiom drain (optional): both set = Axiom, else console-only. */
  AXIOM_API_KEY?: string;
  AXIOM_DATASET?: string;
  AXIOM_ORG_ID?: string;
  /** Optional RPC rate-limit override (requests per minute per identity).
   *  Default 300 (60 unauthenticated, 120 for sync push). */
  RPC_RATE_LIMIT_MAX?: string;
}

/**
 * Better Auth + @better-auth/expo server plugin.
 * No external signup: the secret is generated locally (openssl rand).
 * Without it, auth is a declared degraded mode (503) — the app still runs
 * local-first. Protected routes fail closed by default in EVERY
 * environment; the unauthenticated dev user exists only behind the
 * triple gate in http.ts (development + ALLOW_DEV_USER=true + localhost).
 */
export function createAuth(env: Env) {
  if (!env.BETTER_AUTH_SECRET) return null;
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL ?? "http://localhost:8787",
    database: drizzleAdapter(drizzle(env.DB, { schema }), {
      provider: "sqlite",
      schema,
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      // Forgot-password delivery. The token/link never reaches the client
      // that requested it. Wire RESET_EMAIL_WEBHOOK_URL to your mailer
      // (any provider you already have) for production; locally the link
      // is logged so the flow is testable with zero signup.
      sendResetPassword: async ({ user, url }) => {
        if (env.RESET_EMAIL_WEBHOOK_URL) {
          const res = await fetch(env.RESET_EMAIL_WEBHOOK_URL, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ to: user.email, url }),
          });
          if (!res.ok) {
            console.error(
              JSON.stringify({ event: "reset_email_webhook_failed", status: res.status }),
            );
          }
          return;
        }
        if (env.ENVIRONMENT === "development") {
          console.log(
            JSON.stringify({ event: "reset_password_link_dev_only", to: user.email, url }),
          );
          return;
        }
        console.error(
          JSON.stringify({
            event: "reset_email_not_configured",
            hint: "Set RESET_EMAIL_WEBHOOK_URL to your mailer endpoint",
          }),
        );
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        const password =
          typeof body.password === "string" ? body.password
          : typeof body.newPassword === "string" ? body.newPassword : null;
        const setting = ["/sign-up/email", "/reset-password", "/change-password", "/set-password"].includes(ctx.path);
        if (!setting || !password) return;
        const issues = validatePassword(password, {
          email: typeof body.email === "string" ? body.email : undefined,
          name: typeof body.name === "string" ? body.name : undefined,
        });
        if (issues.length) throw new APIError("BAD_REQUEST", { message: "كلمة المرور ضعيفة: 12 حرفًا على الأقل، وليست بريدك أو اسمك أو كلمة شائعة / Weak password: at least 12 characters, not your email, name, or a common password" });
      }),
    },
    user: {
      additionalFields: {
        role: { type: "string", required: false, input: false },
      },
    },
    // Rate limits are explicit and durable: enabled in EVERY environment
    // (Better Auth defaults to production-only + per-isolate memory,
    // which neither protects local/staging nor survives isolate churn).
    // Database storage = atomic increments in D1 (rate_limit table,
    // migration 0005); credential endpoints get strict custom rules.
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      storage: "database",
      customRules: {
        "/sign-in/email": { window: 300, max: 10 },
        "/sign-up/email": { window: 3600, max: 10 },
        "/request-password-reset": { window: 3600, max: 5 },
        "/reset-password": { window: 3600, max: 10 },
        "/change-password": { window: 3600, max: 10 },
      },
    },
    trustedOrigins: ["sahlkit://", "exp://"],
    plugins: [expo()],
  });
}

export type Auth = NonNullable<ReturnType<typeof createAuth>>;

export interface SessionUser {
  id: string;
  role: "member" | "admin";
}

/** Fail-closed session lookup: any error means no user. */
export async function getSessionUser(
  auth: Auth | null,
  headers: Headers,
): Promise<SessionUser | null> {
  if (!auth) return null;
  try {
    const session = await auth.api.getSession({ headers });
    if (!session) return null;
    const role =
      (session.user as { role?: string }).role === "admin" ? "admin" : "member";
    return { id: session.user.id, role };
  } catch {
    return null;
  }
}
