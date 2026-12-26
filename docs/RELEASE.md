# Release / upgrade contract — SahlKit Mobile

The contract between a shipped mobile build and the API. Breaking it is
a deliberate, documented act — never a silent misparse.

## Versions in play

| Version | Source of truth | Meaning |
|---|---|---|
| App version (semver) | `apps/mobile/app.json` `expo.version` | Store/OTA release identity; sent as `x-sahlkit-client-version` |
| Contract version (integer) | `packages/contract` `API_CONTRACT_VERSION` / `MIN_SUPPORTED_CONTRACT_VERSION` | Wire compatibility window the API serves |
| Local schema version | `PRAGMA user_version` (`LOCAL_SCHEMA_VERSION` in sync-core) | On-device SQLite shape |
| Server schema | `apps/api/migrations/NNNN_*.sql` (forward-only) | D1 shape; `/health/ready` verifies core tables |
| Runtime version | `app.json` `runtimeVersion: { policy: "appVersion" }` | OTA updates only reach builds with the same app version |

## Wire contract (426 upgrade_required)

- The mobile client sends `x-sahlkit-contract-version` +
  `x-sahlkit-client-version` + a fresh validated `x-request-id` on
  every RPC. The API echoes its contract version on every response.
- The API serves contract versions in
  `[MIN_SUPPORTED_CONTRACT_VERSION, API_CONTRACT_VERSION]`. Outside
  that window (including a missing header = pre-contract client) RPC
  answers **426 `{ error: "upgrade_required", contractVersion,
  minContractVersion }`** before auth/DB work. Health and auth routes
  stay reachable so an old client can still diagnose/sign in.
- An old client that gets 426 keeps working **local-first**: writes
  queue in the outbox (never lost), sync resumes after upgrade.
- Bump `API_CONTRACT_VERSION` only on a breaking wire change. Raise
  `MIN_SUPPORTED_CONTRACT_VERSION` only when old clients may no longer
  sync, and announce it in the release notes of the API deploy.

## Database upgrades

- Server: migrations are **forward-only**, numbered, additive where
  possible (new tables/columns/indexes; no destructive rewrites in the
  same release that stops reading the old shape). Apply migrations
  **before** deploying code that needs them:
  `wrangler d1 migrations apply … --remote && pnpm --filter @sahlkit/api deploy`,
  then verify `GET /health/ready` is 200 (it names missing tables).
  Rollback = deploy the previous Worker; the schema stays (additive
  migrations are backward-compatible by construction).
- Device: `init()` runs guarded additive migrations and stamps
  `PRAGMA user_version`. A database written by a **newer** app version
  is refused with a clear error — downgrade is not supported; update
  the app. Unsynced outbox ops survive upgrades and account wipes
  (30-day in-namespace retention, see ARCHITECTURE.md).

## Release checklist

1. `pnpm check` green (arch, perf, typecheck, tests, assets, smoke).
2. Bump `expo.version` for any store/OTA release; bump contract
   version only per above. Keep `package.json` versions in step.
3. API first when the contract window moves: migrate → deploy →
   `/health/live` 200 → `/health/ready` 200 → smoke with
   `API_URL=https://… pnpm smoke -- --strict`.
4. Mobile: OTA (`eas update`) only for JS-only changes within the same
   runtime version; native changes (plugins, permissions, SDK) need a
   store build. OTA needs your own EAS project id
   (`EXPO_PUBLIC_EAS_PROJECT_ID`) — the template ships none.
5. Never raise `MIN_SUPPORTED_CONTRACT_VERSION` in the same release
   that introduces the new contract; give shipped clients one release
   cycle inside the window first.
