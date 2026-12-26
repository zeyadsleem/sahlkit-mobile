import { Data, Effect } from "effect";
import type { ServerDb } from "../domain/ports";
import { transientRetry } from "./effect-sync";
import {
  invoiceDashboardServer,
  type ServerInvoiceDashboard,
} from "./invoice-service";

/**
 * Effect program for the invoice read model. Invoice WRITES ride the
 * sync push program (effect-sync.ts) because they are outbox ops with
 * idempotency keys — one retry-safe path for bookings and money alike.
 * This dashboard read is a pure query, so bounded retry is safe.
 *
 * Package audit (docs/EFFECT.md): only the `effect` core package is
 * used. In Effect v4 the former @effect/platform, @effect/sql,
 * @effect/schema, @effect/rpc, @effect/cluster and @effect/workflow are
 * merged into core (unstable namespaces); the remaining separate
 * packages (@effect/platform-*, @effect/sql-*, @effect/opentelemetry,
 * @effect/vitest, @effect/ai-*, @effect/atom-*) each duplicate a ready
 * library already in the stack or need infrastructure the template
 * forbids in its core — none is installed, so nothing sleeps unused.
 */

export class InvoiceDbError extends Data.TaggedError("InvoiceDbError")<{
  readonly operation: "dashboard";
  readonly cause: unknown;
}> {}

export function invoiceDashboardEffect(
  db: ServerDb,
  userId: string,
  opts: { timeZone?: string } = {},
): Effect.Effect<ServerInvoiceDashboard, InvoiceDbError> {
  return Effect.gen(function* () {
    const dashboard = yield* Effect.tryPromise({
      try: () =>
        invoiceDashboardServer(db, userId, {
          ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
        }),
      catch: (cause) => new InvoiceDbError({ operation: "dashboard", cause }),
    }).pipe(Effect.retry(transientRetry));
    yield* Effect.logInfo("invoices.dashboard", {
      userId,
      timeZone: dashboard.timeZone,
      overdueCount: dashboard.overdueCount,
    });
    return dashboard;
  }).pipe(Effect.withSpan("invoices.dashboard"));
}
