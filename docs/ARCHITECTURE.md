# Architecture — SahlKit Mobile

## Backend onion (apps/api/src)

```
domain/    pure rules + ports. Imports nobody (no frameworks, no I/O).
services/  use-cases over domain ports. Effect TS lives here.
infra/     D1 adapter, Drizzle schema.
adapters/  Hono HTTP app, oRPC router, Better Auth. Outer layer.
index.ts   Worker entry, re-exports the adapter app.
```

Dependency direction is enforced by dependency-cruiser (`pnpm check:arch`, CI gate): domain cannot import services/infra/adapters/hono/better-auth/effect/drizzle; services cannot import infra/adapters; infra cannot import adapters/services. The gate was verified both ways (a planted violation fails, removal passes).

## Frontend feature architecture (apps/mobile)

```
app/                 pages — thin composition only (Expo Router, typed routes)
src/features/<name>/ hooks, components, feature logic
src/components/      shared UI (NativeWind); app-image.tsx is the only image component
assets-src/images/   image originals (any size, never imported)
assets/images/       generated WebP variants (sharp, ≤200KB) — see docs/assets.md
src/lib/             infrastructure: db, api client, auth, storage, i18n, notifications
```

Rules enforced in CI: features never import pages; shared components/lib never import features or pages.

## Effect TS boundaries

Effect is a **core services-layer tool on the server** because agents write this code and typed errors + bounded retry + structured logging pay off there. Boundaries:

- **Wire boundaries stay Zod + oRPC.** The contract package is schemas only; Effect types never cross the network.
- **Domain stays pure** — no Effect import in `domain/`.
- **Mobile bundle stays lean** — `apps/mobile`, `packages/sync-core`, and `packages/contract` must never import `effect`; dependency-cruiser fails CI if they do. The outbox engine on device is plain TypeScript with the same discipline (bounded retry, leases, idempotency) without the runtime weight.
- **Examples**: `effect-sync.ts` wraps push/pull (bookings + invoice ops) with `Data.TaggedError` (`SyncDbError`), `Schedule.exponential` bounded to 3 retries with jitter (safe because push is idempotent per opId), and structured logging; `effect-invoices.ts` is the dashboard read program (`InvoiceDbError`, `Effect.gen`, span); `push-service.ts` `sendPushEffect` deliberately has **no retry** (a retried send can duplicate a notification) and a bounded timeout instead. Adapters call `runService(...)` at the edge.
- **Package audit**: only the `effect` core package is installed. Every official `@effect/*` package was audited and rejected with a reason (wrong runtime, duplicates Drizzle/Zod/oRPC/TanStack, needs a signup/backend, or would enter the mobile bundle) — full table in [docs/EFFECT.md](EFFECT.md). No sleeping dependencies.
- **Bundle monitoring**: server bundle includes Effect (acceptable on Workers); mobile bundle is guarded by the arch rule above plus `expo export` size checks before release. If Effect ever moves client-side, it needs a measured size budget first.
- **Skills**: pin any Effect skill/docs to the installed major (effect ^4.2.2 here) — v3 examples mostly carry over but verify against `node_modules/effect/dist/*.d.ts`.

## Local-first sync design

- Every syncable row: `version`, `tombstone`, `server_seq`.
- Local write = entity + outbox op in **one transaction**; UI shows `pending`, success only after server verdict.
- Outbox claim is one atomic `UPDATE ... RETURNING` with a lease; expired leases are reclaimable (crash recovery); two runners never send the same op.
- Push: client-generated `opId` idempotency keys. Server claims the key in `applied_ops` **before** acting; replays return the original result; in-flight duplicates get `conflict` and the client requeues with capped backoff (≤5 min). **Transient failures never kill an op** — it stays pending with its last error recorded, a manual-retry banner in the UI, and explicit discard as the only unsent exit. A server claim whose owner crashed (result NULL after 60s) is taken over safely under the same SQL guards.
- Server writes are atomic: each op is ONE D1 `db.batch()` (booking + seat counter + change feed + idempotency result). Batch statements cannot see each other's results, so cross-statement values are derived inside SQL — `slots.last_claim_op` stamp for confirmed/rejected, `bookings.claim_token` guard for change/result, `json_object` payloads. A failed batch rolls back everything and releases the claim for a clean retry.
- Account isolation on device: every local row carries `owner_id`; reads/claims/writes are scoped to the active owner, and sign-out / account switch / session expiry wipe the previous owner's synced rows + pull cursor and clear the query cache. **Unsynced outbox ops are retained, never wiped**: they stay in the previous owner's namespace stamped `retained_at`/`retain_until` (30 days, `OUTBOX_RETENTION_MS`), with the entity rows they reference and the invoice counter, invisible + unclaimable by other owners, restored when the same owner returns, purged only after the deadline (`purgeExpiredRetainedOutbox` on app start + account switch). Signed-out sync is skipped, not attempted.
- Outbox metrics: `store.outboxMetrics()` (depth by status, due-now, oldest pending age, attempt pressure, next attempt, per-type depth, retained-namespace totals) + `SyncReport.durationMs`/`outbox` after every round; `useOutboxMetrics` exposes it to the UI.
- Booking/money conflicts are **conditional claims in SQL** (`UPDATE slots SET taken = taken + 1 WHERE taken < capacity`), never last-write-wins. Cancel is a conditional status transition; the seat is freed only by the request that flips the row.
- Pull: `server_seq` cursor, upsert guarded by `WHERE excluded.version > bookings.version` so stale/out-of-order responses cannot overwrite newer state. Tombstones propagate deletes.

## Invoice example + notifications inbox (local-first money)

Second deletable example, next to bookings, applying the Fatoraty lessons
offline-first. Ops ride the same outbox/ledger: `client.upsert`,
`invoice.create`, `invoice.send`, `invoice.pay`, `invoice.remind`.

- **Money/time/search rules** live in `@sahlkit/core` (pure, shared by
  device and server): integer minor units, basis-point percentages,
  milli-quantities, calendar day/month keys in the owner's timezone
  (never UTC slices), Arabic search normalization (ة/ه, hamza, diacritics,
  Arabic-Indic digits), invoice totals + derived `overdue` + dashboard
  buckets. The server recomputes totals from lines; client totals are
  never trusted.
- **Numbering**: offline creates allocate a provisional local number from
  an atomic counter upsert in the same transaction as invoice + outbox op.
  On sync the server allocates the final number the same way (per-user
  counter stamped with the opId inside one D1 batch;
  `UNIQUE(user_id, number)` arbitrates) — parallel creates are unique and
  gapless, replays return the original number.
- **Payments**: idempotent on both sides (`UNIQUE(owner, idempotency_key)`
  locally, `UNIQUE(user_id, idempotency_key)` + the op ledger on the
  server) with the overpay guard inside the insert statement
  (`paid + amount <= total`, status `sent`). Racing payments of 600+600 on
  a 1000 invoice: exactly one applies. A locally rejected payment burns
  no key. A payment the **server** rejects (another device paid first)
  is marked `rejected` locally and retained as an audit row, counted
  nowhere: local payment rows carry `pending | accepted | rejected`, and
  the money invariant is `paid_minor = server_paid_minor + SUM(pending)`
  where `server_paid_minor` is the server-accepted total (other devices
  included; local accepted rows are already inside it). Every verdict,
  pull, discard and retention purge recomputes `paid_minor` from that
  formula — never `MAX()`, which kept a rejected optimistic payment
  counted and showed a wrong remaining balance. The card surfaces the
  rejected amount; month income excludes rejected rows (payments from
  other devices have no local row, so the server dashboard remains the
  cross-device income truth).
- **Status**: `draft -> sent -> paid` stored; `overdue` derived from due
  day + remaining. Push verdicts advance draft->sent and the money state
  is recomputed both ways (an optimistic `paid` whose payment is
  rejected falls back to `sent` with the true remaining); pull upserts
  are version-guarded and set the accepted baseline, then recompute.
- **Invoice list pagination**: cursor pages (50 in the UI, max 200) over
  `invoices_owner_created_idx (owner_id, tombstone, created_at DESC,
  id DESC)`; the `(created_at, id)` cursor is stable under newer inserts
  and timestamp ties. Arabic search scans indexed batches until the page
  fills. `listInvoices` is a bounded first-page snapshot (200).
- **WhatsApp reminder**: one claim per invoice/channel/calendar-day
  (owner timezone) via unique constraint on device and server; only the
  winner gets the ready-to-tap `wa.me` link. No provider account, no bulk
  sending. Honest limit: the device claim gates the tap offline; the
  server claim is the cross-device record, so two devices reminded
  offline on the same day can both open WhatsApp before either syncs.
- **Inbox + preferences**: local-first notifications inbox
  (`UNIQUE(owner, dedupe_key)`, unread count, mark read/all) with
  per-category x channel preferences (inbox/push/whatsapp). Invoice
  created, payment received, reminder claimed, and overdue (deduped per
  invoice+due day) land in the inbox; a disabled preference stops the
  entry or the reminder claim without burning the day. Push delivery
  stays the Expo channel on top; server-side inbox sync across devices
  is not built (documented remaining work, not a silent gap).
- **Dashboard**: month income / due / overdue aggregated in SQL on device
  (offline) and via `invoices.dashboard` oRPC + Effect program on the
  server, both bucketed by owner-timezone day/month keys.

## Operations: health, rate limits, request ids, versions

- **Liveness ≠ readiness**: `GET /health/live` (and `/health` for existing monitors) answers without touching the DB; `GET /health/ready` verifies D1 + migrated core tables (incl. rate-limit tables) and returns 503 with per-check status when not ready. Point restart probes at live, traffic/deploy gates at ready.
- **Rate limits are durable in D1, never per-isolate memory**: Better Auth runs with `rateLimit: { enabled: true, storage: "database", customRules }` (sign-in 10/5min, sign-up 10/h, password-reset 5/h per IP; `rate_limit` table). RPC uses a fixed-window atomic upsert (`rpc_rate_limits`): 300/min per user, 120/min sync-push, 60/min unauthenticated IP (`RPC_RATE_LIMIT_MAX` overrides); 429 carries `Retry-After` + `ratelimit-*` headers. Limiter storage failure fails authenticated work closed (503) and never weakens the 401 path.
- **request-id**: client ids are echoed/logged only if they match `[A-Za-z0-9_-]{8,128}`; anything else is replaced with a fresh UUID, never reflected (log-injection safe). The validated id is merged into oRPC/Better-Auth sub-handler responses too.
- **Release/upgrade contract**: see [RELEASE.md](RELEASE.md) — contract-version window with 426 `upgrade_required`, forward-only migrations, local `PRAGMA user_version` downgrade refusal, runtime-version OTA policy.

## Deploy: wrangler by default, Alchemy optional

Default path is plain **wrangler** — local dev needs no Cloudflare account
(`wrangler dev` + local D1), deploy is `wrangler d1 create` +
`wrangler deploy` (`pnpm --filter @sahlkit/api deploy`). Migrations are
plain SQL in `apps/api/migrations/` applied with
`wrangler d1 migrations apply`.

**Alchemy is optional, documented where it pays off** — it is not a
dependency of this template and nothing blocks running, deploying, or
rebuilding without it. For a single Worker + D1, wrangler is enough.
Alchemy earns its place when a rebuild grows multiple Cloudflare
resources (extra Workers, queues, R2, KV, cron) that benefit from
infrastructure-as-code with typed bindings and per-stage deploys. To
adopt it then: add `alchemy` as a dev dependency of `apps/api`, write an
`alchemy.run.ts` that declares the same Worker + D1 binding names as
`wrangler.toml` (keep the SQL migrations as the schema source of truth),
add a `deploy:alchemy` script next to the wrangler `deploy`, and keep
wrangler working as the fallback. The sahlkit-web template ships a
working reference (`alchemy.run.ts` + `deploy:alchemy`) to copy from.

## Auth & RBAC

Better Auth (email/password) + `@better-auth/expo` server plugin; mobile client stores session cookies in SecureStore. Role (`member`/`admin`) lives on the user row, is never accepted from the client (`input: false`), and is enforced in oRPC middleware (`slots.create` is admin-only) — not by hiding UI. **Fail-closed by default in every environment**: shipped `wrangler.toml` is production + `ALLOW_DEV_USER=false`; the unauthenticated dev user (plain member) exists only behind the triple gate development + `ALLOW_DEV_USER=true` + localhost host, covered by HTTP-level tests. Forgot-password: `sendResetPassword` POSTs `{to,url}` to `RESET_EMAIL_WEBHOOK_URL` (your mailer) or logs in development; the app deep-links `sahlkit://reset-password?token=…`. Push: registration + server sending via Expo Push Service with dead-token pruning and sign-out unregister (`services/push-service.ts`).

## Concurrency test numbers (release gate)

`pnpm test` — see README/CI for the current count; coverage includes:

- Server: 20 simultaneous creates for capacity 5 → exactly 5 confirmed / 15 rejected, `taken = 5`. Last-seat race → 1 winner. Same opId ×10 concurrently → 1 applied, seat claimed once. 30 replays of a rejected op → no seat claimed. Double cancel → seat freed once. Cancel-vs-create race → never over capacity. Cross-user cancel → fail closed, nothing changes. Pull ordering/tombstone/no cross-user leak.
- Client outbox: transaction rollback (entity+op atomic), double-cancel one winner, two runners never claim the same op, expired-lease reclaim, transient failures never terminal (12 failures → still pending + error recorded), manual retry revives, conflict requeues until duplicate resolves, rejected is final, stale pull never overwrites, retry-after-lost-response resends same opId harmlessly, owner isolation + wipe.
- Hardening: atomic-batch rollback under fault injection (seat/booking/change/result all-or-nothing, claim released), stale-claim takeover without double-claim, push send + DeviceNotRegistered pruning + owner-scoped unregister, fail-closed dev-user gate at HTTP level (401 in production / dev-without-opt-in / public host).
- Effect layer: typed `SyncDbError`/`InvoiceDbError`, transient failure retried then succeeds with seat claimed once, permanent failure surfaces typed.
- Invoices (local): 20 parallel creates -> local numbers 1..20 unique; payment replay x10 -> applied once, edited payload conflicts; racing 600+600 on 1000 -> one winner, rejected key reusable to reach paid; reminder claim x10 -> one winner + wa.me link, next day claims again, paid/disabled cannot claim; Arabic search, inbox dedupe/preferences, owner wipe incl. counters.
- Invoices (server): 20 parallel creates -> numbers 1..20 gapless per user; replay x10 -> duplicate with original number; racing payments -> one applied/one rejected; same payment op x10 -> paid once; reminder claim x10 -> one claimed; cross-user pay fails closed; pull carries client/invoice changes owner-scoped.
