# Testing — SahlKit Mobile

Four layers. The first three run anywhere with Node (no emulator, no
account, no network) and gate every push in CI. The fourth needs a real
device/emulator and is a manual/local gate — stated plainly, not faked.

| Layer | What it proves | Command |
|---|---|---|
| Unit + concurrency (vitest) | Guards inside SQL, idempotency, races (two simultaneous requests), money/time/Arabic rules, server numbering | `pnpm test` |
| Acceptance (vitest) | Product promises end to end over the real local store | `pnpm test:acceptance` |
| Screen compatibility + flow validation (node:test) | 320/360/430px, RTL/LTR, light/dark contrast, Maestro selectors resolve | `pnpm test:screens`, `pnpm test:maestro-flows` |
| Smoke (node) | Export output exists, API `/health` answers and fails closed | `pnpm smoke` / `pnpm smoke:strict` |
| Maestro E2E (device/emulator) | The real app, tapped through | `pnpm maestro` |

`pnpm check` runs arch + typecheck + all of `pnpm test` + asset gate +
smoke. CI (`.github/workflows/ci.yml`, Vite+ `setup-vp`, no Corepack)
runs the same, then the Expo export, then `smoke:strict` against a
locally booted API.

## Acceptance tests — `packages/sync-core/test/acceptance.test.ts`

Each test is one promise from `AGENTS.md`, exercised through the real
local store (`node:sqlite` behind the same `SqlDb` surface expo-sqlite
backs on device) with a fake transport:

- **Local-first**: invoice created + sent offline is usable with a
  provisional local number; a failed sync loses nothing; on reconnect
  one round drains the outbox and the server number replaces the local
  one. Same for an offline booking confirming later.
- **Outbox never dies**: 25 consecutive transport failures — ops stay
  pending, backoff is capped (≤ 5 min), the error is surfaced for the
  UI, manual retry revives, and discard never touches live pending ops.
- **Account isolation + retention**: a second account sees no
  rows/inbox/outbox of the first and its numbering starts at 1;
  sign-out wipe removes the previous owner's synced rows/inbox/cursor
  but **retains unsynced outbox ops in-namespace for 30 days**
  (unclaimable by others, restored on same-account return, purged
  after the deadline), leaving the other owner intact.
- **Ops** (`apps/api/test/ops.test.ts`): request-id validation
  (valid echoed, invalid replaced), liveness 200 with DB down vs
  readiness 503/200 + missing-table names, contract-version 426
  window, RPC rate limit (10 parallel vs limit 5 → exactly 5 allowed;
  HTTP 429 + Retry-After), auth rate limit (10 sign-ins then 429).
- **Gapless numbering**: 30 parallel creates get exactly 1..30; replaying
  an invoice id consumes no number. (Server side: 20 parallel creates
  get gapless 1..20 in `apps/api/test/invoices-sync.test.ts`.)
- **Two devices, one shared server**
  (`apps/api/test/two-device-payments.test.ts`, real `pushOps`/
  `pullChanges` + two real local stores, same account): invoice 1000
  synced to both; A records 600 offline (pending), B records 600 and
  syncs first (accepted), A syncs and is **rejected** — A then shows
  paid 600 (B's, accepted) / remaining 400, its own 600 retained as a
  `rejected` audit row counted nowhere (month income included), server
  holds exactly 1 payment; A pays the true remaining 400 and both
  devices converge on paid-in-full. Unit companions in
  `packages/sync-core/test/invoices.test.ts`: rejected 600 vs accepted
  500 (balance from accepted only), optimistic-paid fallback to sent,
  still-pending survival, pull reconciliation, v2->v3 migration
  backfill, and cursor pagination (25 invoices 10/10/5, searched pages,
  index column order + `EXPLAIN QUERY PLAN` uses the index).
- **Arabic-first**: Arabic-Indic digits parse to minor units, EGP formats
  in `ar-EG`/`en-EG`, instant search ignores ة/ه and hamza variants.
- **Notifications**: dedupe by key, unread count, mark-all-read,
  preference off stops new inbox entries, 5×3 preference matrix present.

## Screen compatibility — `scripts/screen-compat.test.mjs`

A static gate over the real sources (not screenshots — pixel proof is
Maestro's job):

- **Widths 320/360/430**: no fixed width can overflow the 288px content
  width at 320px; multi-column rows (dashboard cards, theme/locale/auth
  buttons, qty/price, draft/send) share space via `flex-1`, with the
  column arithmetic asserted at each width.
- **Floors**: touch targets ≥ 44px (buttons/inputs/icon buttons),
  text ≥ 13px.
- **RTL/LTR**: no physical direction utilities (`ml-`, `left-`,
  `text-left`, …) anywhere in `app/`+`src/`; ar/en key parity (≥ 80
  keys); Arabic is the default locale; `I18nManager.forceRTL(locale ===
  "ar")`; locale/theme restored before first render; the restart
  requirement is stated in both languages; language toggle is text-only
  (العربية / English), never an icon.
- **Light/dark contrast**: every text/background token pair the UI
  renders meets WCAG AA 4.5:1 in **both** themes (brand tokens parsed
  from `tailwind.config.js`), and every light surface/text token carries
  a `dark:` counterpart. This gate caught real bugs when added: white
  text on `brand-dark` was 1.86:1 (now `neutral-950`, 10.6:1), red-600
  error text on dark was 4.10:1 (now `dark:text-red-400`), and the
  storage footer was 2.42:1.
- **Fonts**: bundled Noto Kufi Arabic files exist and are wired in
  `app.json`; no webfont anywhere.

## Maestro flows — `.maestro/`

Selectors are `testID`s (stable across languages), never visible text,
except where the text itself is the assertion (Arabic tab labels after
an RTL restart). `scripts/maestro.test.mjs` gates the flows in CI
without an emulator: structure, `appId` matching `app.json`, known
commands only, and every `id:` resolving to a real
`testID`/`tabBarButtonTestID` in the app (exact, or `prefix-.*` over a
templated testID like `invoice-card-${invoice.id}`).

| Flow | Covers | Needs |
|---|---|---|
| `smoke.yaml` | Cold open (clearState), every tab renders, signed-out auth form | Dev build |
| `auth-signin.yaml` | Sign-in form → signed-in state (idempotent if already in) | `--env EMAIL=… --env PASSWORD=…`, reachable API, existing account |
| `invoice-offline-sync.yaml` | Airplane mode on → client + invoice created/sent offline with provisional number → airplane off → sync | **Android** device/emulator (`setAirplaneMode`); signed-in + API for the server-number assertion to bite (optional signed-out) |
| `rtl-arabic.yaml` | Switch to Arabic, restart, Arabic UI asserted, restore English + restart | Dev build |
| `notifications.yaml` | Inbox from the bell, mark-all-read, preference toggle off/on | Dev build (works signed out) |

Run them:

```bash
# 1. Dev build on a device/emulator (Expo Go cannot run the native
#    modules: MMKV, expo-sqlite, notifications).
pnpm --filter @sahlkit/mobile exec expo run:android   # or run:ios
# 2. API for the auth/sync flows (optional for smoke/rtl/notifications):
pnpm dev:api
# 3. Flows:
pnpm maestro                                   # everything in config.yaml
maestro test .maestro/smoke.yaml               # one flow
maestro test .maestro/auth-signin.yaml --env EMAIL=test@example.com --env PASSWORD='…'
```

Maestro itself: <https://maestro.mobile.dev> (`curl -Ls
"https://get.maestro.mobile.dev" | bash`). It is **not** a CI job: an
emulator boot + native build per push is slow and flaky, and iOS E2E on
EAS is paid. The commented-out optional job in `ci.yml` shows the
`workflow_dispatch` + Android-emulator wiring if that trade-off changes.
What CI gates instead is that the flows are structurally valid and every
selector still exists — a renamed testID fails CI, not a manual run.

### Emulator run: free path, and why it did not run in the agent VM

The Android path is free (no account, no paid tier): Maestro CLI +
Android SDK command-line tools + a system image + a local dev build.
On a developer machine:

```bash
# JDK 17 + Android cmdline-tools, then:
sdkmanager "platform-tools" "emulator" \
  "system-images;android-35;google_apis;x86_64"
avdmanager create avd -n sahlkit -k "system-images;android-35;google_apis;x86_64"
emulator -avd sahlkit &            # needs KVM (Linux) / Hypervisor (macOS)
curl -Ls "https://get.maestro.mobile.dev" | bash
pnpm --filter @sahlkit/mobile exec expo run:android   # dev build, not Expo Go
pnpm maestro
```

Verified 2026-12-26 in the agent VM that produced the rejected-payment
fix: `maestro`, `adb`, `emulator`, `java` and `sdkmanager` are all
absent, `ANDROID_HOME` is unset, and `/dev/kvm` does not exist — so an
emulator cannot boot there at any price, and installing the SDK/JDK/
system image (several GB) still would not yield a runnable emulator
without hardware virtualization. iOS simulator requires macOS; EAS
device E2E is a paid tier. Conclusion: Maestro stays a documented
manual/local gate on a machine with KVM (or a physical Android phone +
dev build); CI keeps the structural flow gate above. Do not claim a
Maestro pass that did not happen.

### testID conventions

- Screens: `screen-bookings`, `screen-new-booking`, `screen-invoices`,
  `screen-settings`, `screen-notifications`; tabs: `tab-*`.
- Actions/inputs: kebab-case of the control (`sync-now`, `add-client`,
  `create-and-send`, `auth-email`, `locale-ar`, `theme-dark`,
  `mark-all-read`, `notifications-button`).
- Per-entity: `invoice-card-${id}`, `invoice-send-${id}`,
  `invoice-local-note-${id}`, `booking-cancel-${id}`,
  `client-option-${id}`, `slot-option-${id}`, `notification-${id}`,
  `pref-${category}-${channel}`, line fields `line-description-${i}` /
  `line-qty-${i}` / `line-price-${i}`.
- `Button`/`Card` accept a `testID` prop; don't add raw `Pressable`s
  without one if a flow might need them.

## Smoke — `scripts/smoke.mjs`

```bash
pnpm smoke            # SKIP (with the fix command) when export/API absent
pnpm smoke:strict     # SKIPs become failures — CI, or local with API up
API_URL=https://your-api.example pnpm smoke -- --strict
```

Checks: app identity (`android.package` == `ios.bundleIdentifier` ==
Maestro `appId`), all five flows present, Expo export output
(`apps/mobile/dist`: `metadata.json` + a real JS/Hermes bundle) when
present, and `GET $API_URL/health` (default `http://localhost:8787`)
returning `200 { ok: true }` plus unauthenticated `/rpc/*` **not**
returning 200 (fail-closed proof). A stopped API is a SKIP locally —
the app is local-first — and a failure only in strict mode.

## What is NOT covered here (honest limits)

- No emulator/device run is part of CI; Maestro flows are validated
  structurally in CI and must be run on a device before a release.
- Push notifications need a physical device + EAS project id; the inbox
  and preferences are covered, delivery is not.
- Screen compatibility is a static/token gate, not visual regression:
  it cannot catch a misaligned icon or an ugly wrap. Check 320px +
  Arabic + dark on a real phone (the flows' screenshots help).

## Observability — evlog + Axiom (core, degraded-safe)

`apps/api/src/adapters/observability.ts`: evlog wide events are the
API's observability core, Axiom (`evlog/axiom`) the standard drain.
Without `AXIOM_API_KEY` + `AXIOM_DATASET` it is console-only
structured JSON (Workers Logs, `[observability] enabled` in
wrangler.toml) and never breaks boot; with both, events also drain
to Axiom. No secrets/PII/bodies; error names only. Mode resolution
is unit-tested (`apps/api/test/observability.test.ts`).
