# AGENTS.md — SahlKit Mobile

Rules for agents working in this template (inherited from the workspace AGENTS.md):

- **Ready libraries only, actually imported.** A dependency in package.json that nothing imports does not count; delete hand-rolled equivalents.
- **No service requiring manual signup/keys in the core.** Optional integrations (push/EAS, Alchemy, payments) degrade to a declared mode, never block startup. Deploy default is wrangler; Alchemy is optional and documented (docs/ARCHITECTURE.md) for infrastructure-as-code where it pays off — no Alchemy dependency, never a requirement to run/rebuild.
- **Architecture**: backend onion (domain pure → services → infra → adapters), frontend feature architecture (pages compose features). `pnpm check:arch` must stay green.
- **Effect TS is essential/core in server services** (typed errors, bounded retry, structured logging; `apps/api/src/services/effect-sync.ts` is the reference) — every new or rebuilt API service goes through Effect. Server only: Zod/oRPC at wire boundaries; never import effect from mobile/sync-core/contract/core (bundle guard in CI). Only the `effect` core package is installed; adding any `@effect/*` package needs the audit test in docs/EFFECT.md (replaces a library or unlocks a capability, imported in the same change). Retry only idempotent/read programs; sends that can duplicate get timeout, not retry.
- **Money/time/search rules live in `@sahlkit/core`** (pure, shared device+server): integer minor units, basis points, milli-quantities, owner-timezone day/month keys (never UTC slices), Arabic search normalization. Server recomputes totals from lines; invoice numbering is an atomic counter (local provisional, server final gapless); payments/reminder claims are unique-constraint claims with guards inside SQL on both sides.
- **Concurrency designed in, not audited later**: guards inside single SQL statements, conditional versioned transitions, idempotency keys claimed before acting, atomic counters, bounded retries with backoff+jitter, auth fail-closed, no business data in memory/localStorage, no UI success before server confirmation. Two-simultaneous-request tests are a release gate — report numbers.
- **RTL**: Arabic-first; direction flips need app restart (I18nManager) and the UI must say so. Logical layout, no hardcoded left/right assumptions.
- **Secrets**: never in the mobile bundle, never in MMKV; SecureStore on device, `.dev.vars`/wrangler secrets on the server. `.env.example` documents names only.
- **Honesty**: demo data is labeled demo; limits (Expo Go vs dev build, EAS paid tiers, D1 no RLS) are documented, not hidden. Verify before claiming done: `pnpm check` + a live API smoke.
- **Fail-closed defaults**: shipped config must never open unauthenticated access (production + `ALLOW_DEV_USER=false` in wrangler.toml; dev user only behind development + explicit opt-in + localhost, as member). Any new dev bypass needs the same triple gate and an HTTP-level test.
- **Account isolation**: local rows carry `owner_id`; sign-out/switch/expiry wipe the previous owner's synced data and unregister push, but **unsynced outbox ops are retained in-namespace for 30 days** (invisible/unclaimable by others, restored on same-account return, purged only after the deadline) — a wipe must never lose an unconfirmed write. Never list/claim/sync another owner's rows.
- **Ops contract**: `/health/live` (no DB) ≠ `/health/ready` (DB + schema); auth+RPC rate limits durable in D1 (never in-memory); request-ids validated before echo/log; contract-version window answers 426 outside it (docs/RELEASE.md).
- **Outbox never dies**: transient failures requeue with capped backoff + recorded error + manual retry; terminal `failed` is legacy-only, discard is an explicit user action.
- **Atomic server writes**: multi-write ops are one D1 batch; derive cross-statement values in SQL (claim stamps/tokens, json_object), never read-then-write in JS.
- **UX states are part of done**: loading/empty/error, pull-to-refresh, sync on reconnect, theme/locale/RTL restored before first render, bundled Arabic font, 44px touch targets, separate sign-in/sign-up/forgot modes.
- **Images auto-optimize, never reject the source** (docs/assets.md): originals go in `apps/mobile/assets-src/images/` (any size), `pnpm optimize:assets` (sharp) generates ≤200KB WebP variants in `assets/images/`, render only via `AppImage` (expo-image, required aspectRatio, memory-disk cache, recyclingKey in FlashList). `pnpm check:assets` gates output only (bundled/exported >200KB, inline base64 >8KB; icon/splash PNG exempt to 2MB).
- **Performance (speed-engineer, essential 2026-12-26)**: profile in
  docs/performance.md (tier S default); FK + user_id/owner_id lead an
  index on every table, every list SELECT carries a LIMIT (change feed
  cursor 500), no awaited SELECT in a loop (claim writes exempt), images
  via asset pipeline, TanStack Query staleTime per data class (money
  never cached), loading/empty/error part of done. `pnpm check:perf`
  is a CI gate; exceptions need `// perf-allow: <reason>`.
