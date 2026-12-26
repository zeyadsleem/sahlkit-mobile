# Effect TS in SahlKit Mobile — package audit

Effect is **core in the API services layer only** (`apps/api/src/services/`).
It never enters the mobile bundle, `@sahlkit/sync-core`, `@sahlkit/contract`,
or `@sahlkit/core` — dependency-cruiser fails CI if it does
(`effect-server-only` rule). Wire boundaries stay Zod + oRPC; the domain
layer stays pure.

## What is actually used (installed: `effect@^4.2.2`, core package only)

| Capability | Where | Why |
|---|---|---|
| `Data.TaggedError` typed errors | `SyncDbError`, `InvoiceDbError`, `PushSendError` | Failures are values with tags, not raw throws; adapters map tags to HTTP/oRPC errors |
| `Effect.tryPromise` + bounded `Schedule.exponential` retry with jitter (3 max) | `effect-sync.ts` (push/pull), `effect-invoices.ts` (dashboard) | Only idempotent (per-opId ledger) or pure-read programs retry — a retry can never double-claim a seat, double-pay, or renumber an invoice |
| No-retry + `Effect.timeout` | `push-service.ts` `sendPushEffect` | A retried push send can duplicate a notification; timeout bounds a hung Expo endpoint instead |
| `Effect.gen`, `Effect.logInfo/logError`, `Effect.withSpan` | all service programs | Structured logs + spans without a logging framework |
| `Effect.runPromise` / `runPromiseExit` at the adapter edge | `runService` in `effect-sync.ts` | One boundary; typed errors surface as-is |

Invoice **writes** ride the sync push program (they are outbox ops with
idempotency keys), so bookings and money share one retry-safe path. The
invoice dashboard read model is its own Effect program.

## Official packages audited — and why none is installed

Effect v4 merged most former packages into the core `effect` package
(`effect/unstable/*` namespaces: `http`, `rpc`, `sql`, `schema`, `ai`,
`cli`, `cluster`, `workflow`, …). The remaining separate official
packages were each checked against the template rule *ready libraries,
actually imported, no sleeping dependencies, no manual-signup services
in the core*:

| Package | Verdict | Reason |
|---|---|---|
| `effect` (core) | **Used** | Typed errors, retry schedules, logging, spans — see above |
| `@effect/platform-node` / `-bun` / `-deno` / `-browser` | Not installed | Wrong runtime: the API runs on Cloudflare Workers; platform services (fs, http client) are not needed beyond `fetch` |
| `@effect/sql-d1` (and other `@effect/sql-*`) | Not installed | Duplicates Drizzle + the `ServerDb` port; D1 `batch()` atomicity is already the guard mechanism. The SQL layer is also in the unstable namespace in v4. Revisit only if Drizzle is dropped |
| `@effect/opentelemetry` | Not installed | Needs a collector/backend; the template forbids manual-signup services in the core. `withSpan` already emits spans; add the exporter when a backend exists |
| `@effect/vitest` | Not installed | Sugar over Vitest; tests already assert typed failures via `Effect.runPromiseExit`. Adding a dev dependency for `it.effect` alone would be a sleeping dependency |
| `@effect/ai-*` | Not installed | AI is an opt-in module, not core; no provider keys in the template core |
| `@effect/atom-*` | Not installed | Client state library — would put Effect in the mobile bundle, which the bundle guard forbids; TanStack Query owns server state |
| `@effect/openapi-generator`, `@effect/graphql-generator`, `@effect/doctest`, language-service | Not installed | Tooling for surfaces this template does not expose (oRPC contract is the API description) |
| Former `@effect/schema`, `@effect/rpc`, `@effect/cluster`, `@effect/workflow`, `@effect/platform`, `@effect/sql`, `@effect/experimental` | Not separate packages in v4 | Merged into core as unstable namespaces; Zod/oRPC already own the wire, so `effect/schema` and `effect/rpc` would duplicate them |

Rule for future additions: a new `@effect/*` package must replace an
existing library or unlock a capability nothing else provides, must be
imported by a service in the same change, and must stay out of the
mobile bundle. Pin Effect skills/docs to the installed major (v4);
verify APIs against `node_modules/effect/dist/*.d.ts` — v3 examples
mostly carry over but not always (`timeoutTo` is gone in v4, for example).
