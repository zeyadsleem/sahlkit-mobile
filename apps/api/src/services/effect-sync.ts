import type { Change, SyncOp, SyncOpResult } from "@sahlkit/contract";
import { Data, Effect, Schedule } from "effect";
import type { ServerDb } from "../domain/ports";
import { pullChanges, pushOps } from "./sync-service";

/**
 * Effect TS lives in the services layer (server-side only).
 *
 * Boundaries (documented in docs/ARCHITECTURE.md):
 * - Wire boundaries stay Zod + oRPC contract; Effect never crosses the wire.
 * - The mobile bundle and @sahlkit/sync-core do NOT import effect — the
 *   dependency-cruiser rules fail CI if that ever changes (bundle guard).
 * - Domain stays pure; Effect wraps service calls with typed errors,
 *   bounded retry, and structured logging.
 *
 * Retry safety: push is idempotent per opId (applied_ops ledger), so a
 * bounded retry after a transient DB failure cannot double-claim a seat.
 */

export class SyncDbError extends Data.TaggedError("SyncDbError")<{
  readonly operation: "push" | "pull";
  readonly cause: unknown;
}> {}

/**
 * Bounded retry shared by idempotent/read service programs: exponential
 * backoff + jitter, 3 retries max — never an unbounded retry loop.
 * Only wrap operations that are idempotent (sync push per opId) or pure
 * reads; sends that can duplicate (push notifications) get no retry.
 */
export const transientRetry = Schedule.exponential("100 millis").pipe(
  Schedule.upTo({ times: 3 }),
  Schedule.jittered,
);

export function pushOpsEffect(
  db: ServerDb,
  userId: string,
  ops: readonly SyncOp[],
): Effect.Effect<SyncOpResult[], SyncDbError> {
  return Effect.tryPromise({
    try: () => pushOps(db, userId, ops),
    catch: (cause) => new SyncDbError({ operation: "push", cause }),
  }).pipe(
    Effect.retry(transientRetry),
    Effect.tap((results) =>
      Effect.logInfo("sync.push", {
        userId,
        ops: ops.length,
        applied: results.filter((r) => r.outcome === "applied").length,
        rejected: results.filter((r) => r.outcome === "rejected").length,
      }),
    ),
  );
}

export function pullChangesEffect(
  db: ServerDb,
  userId: string,
  sinceSeq: number,
): Effect.Effect<{ changes: Change[]; latestSeq: number }, SyncDbError> {
  return Effect.tryPromise({
    try: () => pullChanges(db, userId, sinceSeq),
    catch: (cause) => new SyncDbError({ operation: "pull", cause }),
  }).pipe(Effect.retry(transientRetry));
}

/**
 * Adapter boundary: run any service Effect program, log the typed error
 * with its tag, then surface it as-is (adapters map tags to HTTP/oRPC
 * errors; nothing is swallowed or stringified away).
 */
export function runService<A, E extends { readonly _tag: string }>(
  program: Effect.Effect<A, E>,
): Promise<A> {
  return Effect.runPromise(
    program.pipe(
      Effect.tapError((error) =>
        Effect.logError("service failed", { tag: error._tag }),
      ),
    ),
  );
}
