# SahlKit Mobile

Expo full-stack template: local-first mobile app + its own backend, Arabic/English RTL from day one. Runs with **zero external signup** — every optional integration degrades to a declared mode instead of blocking startup. MIT licensed (see [LICENSE](LICENSE)).

## Stack (ready libraries, actually imported)

| Layer | Choice |
|---|---|
| App | Expo SDK 58 + Expo Router (typed routes) + TypeScript strict |
| Styling | NativeWind 4.2.7 (stable line; Tailwind 3.4) + clsx/tailwind-merge |
| Lists/animation/icons | FlashList v2, Reanimated 4, Lucide |
| Server state / forms | TanStack Query + TanStack Form (Zod validators) |
| Local-first | expo-sqlite + Drizzle schema + MMKV (settings) + SecureStore (secrets) + outbox sync |
| Fonts | Bundled local TTFs via expo-font (neutral default Noto Kufi Arabic, OFL; a project's design may name another family — no webfonts) |
| Contract | oRPC + Zod shared package — no ad-hoc fetch |
| Backend | Hono + oRPC + Drizzle + D1 on Cloudflare Workers (**wrangler by default**) |
| Auth | Better Auth + `@better-auth/expo`, RBAC enforced in the API |
| Services | Effect TS core package only (server services layer — never in the mobile bundle; audit in [docs/EFFECT.md](docs/EFFECT.md)) |
| Shared rules | `@sahlkit/core` pure helpers: money (minor units/bps), timezone day keys, Arabic search, invoice totals |
| Quality | dependency-cruiser layer gate, Vitest unit+concurrency, Lefthook, GitHub Actions |

Peer dependencies that look unused but are required by the libraries above (do not delete): `expo-constants`, `expo-linking`, `expo-web-browser` (Better Auth Expo / Router peers), `react-native-svg` (Lucide peer), `react-native-screens` + `react-native-worklets` (Router/Reanimated peers).

## Layout

```
apps/mobile   Expo app — app/ = pages (thin), src/features/*, src/components, src/lib
apps/api      Worker — src/domain (pure) → src/services (Effect) → src/infra → src/adapters
packages/contract   oRPC contract + Zod schemas (single source of truth)
packages/core       pure money/timezone/Arabic-search/invoice rules (device + server)
packages/sync-core  platform-agnostic outbox engine + local invoice/inbox stores
```

Architecture rules and boundaries: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Design: the template is an engine, not a look

Design authority is each project's Stitch design (`DESIGN.md` + exported
screens), not a catalog inside this template. Shared components are only
the few used primitives; project components live in
`src/features/*/components` and join the template only after succeeding
in a real project and being approved on a real phone. The shipped
identity (`apps/mobile/src/lib/identity.json`) is a neutral starting
point and the 8 presets are optional examples.

```bash
pnpm stitch:translate path/to/DESIGN.md
# regenerates identity.json whole (colors light+dark, fonts, type,
# radius, spacing) + docs/design/stitch-tokens.json naming fallbacks
# and anything unrecognized
```

Pipeline (MCP pull in batches of 16 → translate → extract project
components → visual gate on device/emulator; Figma optional):
[docs/stitch-workflow.md](docs/stitch-workflow.md). UI UX Pro Max runs
before design (proposed design system into Stitch) and after it
(critical review of screens and implementation):
[docs/ui-ux-pro-max.md](docs/ui-ux-pro-max.md). Floors vs ceilings:
[docs/identity.md](docs/identity.md).

## Run it

```bash
pnpm install
# API (local D1, no Cloudflare account needed)
pnpm --filter @sahlkit/api db:migrate:local
pnpm dev:api            # http://localhost:8787
# Mobile (separate terminal)
pnpm dev:mobile
```

## Auth is fail-closed by default

The shipped `apps/api/wrangler.toml` has `ENVIRONMENT = "production"` and `ALLOW_DEV_USER = "false"`. Deploying it as-is can **never** open an unauthenticated user: protected routes require a real Better Auth session, and without `BETTER_AUTH_SECRET` they return 401/503.

For local development you have two options:

1. **Real auth (recommended):** generate a secret locally — no signup:
   ```bash
   echo "BETTER_AUTH_SECRET=$(openssl rand -base64 32)" > apps/api/.dev.vars
   ```
   Sign up in the app (Settings tab). To make a user admin:
   ```sql
   UPDATE user SET role = 'admin' WHERE email = 'you@example.com';
   ```
2. **Explicit dev user (localhost only):** in `apps/api/.dev.vars` set `ENVIRONMENT=development` and `ALLOW_DEV_USER=true`, and in `apps/mobile/.env` set `EXPO_PUBLIC_DEV_USER=true`. Even then the dev user is a plain `member` and only answers requests whose host is `localhost`/`127.0.0.1` — a deployed worker stays closed.

Sign-in, sign-up, and forgot-password are separate explicit modes in Settings. Password reset emails are sent through your own mailer: set `RESET_EMAIL_WEBHOOK_URL` and the API POSTs `{ to, url }` to it (the link deep-links to `sahlkit://reset-password?token=…`). Without it, reset links are logged in development only and reset is a declared degraded mode in production — the template forces no email-provider signup.

## Account isolation on the device

Local rows belong to one owner (signed-in user id, or `local` before sign-in). Sign-out, account switch, and session expiry **wipe** the previous owner's synced bookings/invoices/inbox/pull cursor and clear the query cache before adopting the next account; push tokens are unregistered server-side on sign-out. **Unsynced outbox ops are never wiped**: they stay in the previous owner's namespace for 30 days (invisible/unclaimable by anyone else) and resume syncing when the same account returns; only the retention deadline purges them. Consequence by design: bookings made signed-out do not carry into an account — sign in first, then book, to sync. Signed-out sync is skipped entirely (ops stay pending, attempts untouched).

## The example: bookings with atomic claims

One working example, deletable without breaking the template: bookable slots with capacity. Creating a booking writes the row **and** an outbox op in one local transaction (status `pending`); sync pushes ops with client-generated idempotency keys; the server claims seats with a conditional `UPDATE ... WHERE taken < capacity` inside **one atomic D1 batch** (booking + seat counter + change feed + idempotency result commit together or not at all) — exactly one racer wins the last seat, losers get a final `rejected`, never last-write-wins. Cancels are conditional transitions that free the seat exactly once. Pull uses a `server_seq` cursor with version/tombstone guards so stale responses never overwrite newer state.

**Outbox ops never die from transient failures.** Offline/server-down/conflict requeues with capped backoff (≤5 min) and records the last error; the bookings screen shows a stuck-sync banner with **manual retry** (and explicit discard for legacy stuck ops). The only unsent exit is a user action. Sync also runs on app foreground and the moment connectivity returns; pull-to-refresh is wired on both list screens.

Demo slots are seeded and labeled demo in both the migration and the app.

## The example: invoices, clients, dashboard, WhatsApp reminders

A second deletable example applying the Fatoraty lessons local-first:
clients, invoices with line items + discount/tax (integer minor units,
basis points, milli-quantities), draft -> sent -> paid with derived
overdue, a month-income/due/overdue dashboard, Arabic instant search,
and one-per-day WhatsApp reminder claims (ready-to-tap `wa.me` link, no
provider account). Creating works fully offline with an atomically
allocated local number; the server assigns the final gapless number on
sync. Payments are idempotent with the overpay guard inside SQL on both
sides — racing payments can never overpay or double-apply; a payment the
server rejects (another device paid first) is kept locally as an
uncounted audit record and the balance is recomputed from accepted
payments only. The invoice list is cursor-paginated over a local index.
A local
notifications inbox (dedupe keys, unread count) with per-category x
channel preferences (inbox/push/WhatsApp) surfaces invoice/payment/
reminder/overdue events. Details and honest limits (offline two-device
reminder race, no server inbox sync yet): [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Push notifications (registration AND sending)

Settings → Enable notifications registers the device token with the API; Settings → Send test push asks the server to actually send via the Expo Push Service (`apps/api/src/services/push-service.ts`), pruning `DeviceNotRegistered` tokens. Sign-out unregisters the device. Honest limits: a token only exists on a **physical device** in a build with an EAS project id (`EXPO_PUBLIC_EAS_PROJECT_ID`); without them the opt-in returns a declared, localized status. Server sending needs no account/key; `EXPO_ACCESS_TOKEN` is optional hardening.

## Verify

```bash
pnpm check        # arch + typecheck + tests + asset gate + smoke
pnpm check:arch   # dependency-cruiser: onion, feature, bundle guards
pnpm test         # unit + concurrency + acceptance + screen-compat + Maestro-flow gates
pnpm test:acceptance  # product rules: local-first, outbox, isolation, numbering, RTL/Arabic
pnpm smoke        # export output + API /health (SKIP with fix command when absent)
pnpm maestro      # E2E flows in .maestro/ — needs a dev build on device/emulator
cd apps/mobile && npx expo export --platform android   # bundle proof
```

Full testing guide (layers, Maestro prerequisites, testID conventions,
honest limits): [docs/testing.md](docs/testing.md).

## Honest limits

- **MMKV needs a dev build** (not Expo Go). In Expo Go settings fall back to memory and the settings screen declares the backend. Build a dev client for real use: `npx expo run:android` / EAS dev build.
- **Push** needs an EAS project id and a physical device (above). No Expo account is required to run everything else.
- **RTL direction flips require an app restart** (React Native `I18nManager`); the choice is persisted, applied at startup, and the UI says so. Theme and language are restored before first render.
- **Password-reset email** needs your mailer webhook in production (above); no provider is bundled.
- **EAS / iOS E2E are paid** beyond free limits; Maestro flows in `.maestro/` are local/manual (device/emulator + dev build), validated structurally in CI — see [docs/testing.md](docs/testing.md).
- **Alchemy is optional, not required.** The default deploy path is plain `wrangler` (`pnpm --filter @sahlkit/api deploy` after `wrangler d1 create` and setting `BETTER_AUTH_URL` + the `BETTER_AUTH_SECRET` secret). If you prefer Alchemy for infrastructure-as-code when resources multiply, add it yourself — steps and boundaries in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); nothing in the template depends on it.
- **Effect packages**: only the `effect` core package is installed; every official `@effect/*` package was audited and rejected with a reason in [docs/EFFECT.md](docs/EFFECT.md) — no sleeping dependencies.
- D1 has no RLS; tenant/user isolation is application-level with cross-user tests in CI.
- The password policy is duplicated in `apps/api/src/domain/` and `apps/mobile/src/lib/` (domain purity forbids a shared import); keep both copies in sync — they are identical and tested on the server side.
