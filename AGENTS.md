# SahlKit Mobile — floors, not ceilings

Principle (Zeyad, 2026-12-28): rules prevent harm, lying, or breakage only.
Taste and creative choices belong to the project; the rest is suggestion.

## Floors (mandatory)
- Ready libraries, actually imported; delete hand-rolled equivalents.
  No manual-signup service in the core; optional adapters degrade declared.
- Modular monolith, one deploy: feature modules import only via public
  `index.ts`; API service modules meet only in the router (docs/
  architecture.md). `pnpm check:arch` green. No microservices by default. Effect core in server services only,
  never in the mobile bundle (docs/EFFECT.md).
- Security: fail closed (dev user only behind development + opt-in +
  localhost), secrets in SecureStore/server secrets only, account
  isolation by owner_id, sign-out wipes synced data but keeps unsynced
  outbox 30 days in-namespace. Rate limits durable, never in-memory.
- Concurrency: guards inside SQL, conditional versioned transitions,
  idempotency claimed before acting, atomic counters/numbering, bounded
  retry with backoff, outbox requeues transient failures. No UI success
  before server confirmation. Two-simultaneous-request tests, with numbers.
- Money/time in `@sahlkit/core`: integer minor units, owner-timezone keys,
  server recomputes totals; paid = server_paid + SUM(pending).
- Honesty: demo labeled demo, platform limits documented, not hidden.
- Arabic/English complete, RTL logical layout (direction flip needs
  restart; say so in UI), bundled local fonts, text-only language toggle.
- UI floors only: contrast AA light+dark, touch ≥44px, text ≥12px,
  loading/empty/error states, zero overflow at 320/360/430.
- Verify before "done": `pnpm check` + tests + live API smoke + device/
  emulator screenshots. No cutover without Zeyad's phone approval.

## Design workflow (short)
PRD + flows → UI UX Pro Max before design (`--rtl`, saved; docs/
ui-ux-pro-max.md) → assets (mobile/desktop separate) → Stitch all pages/
states ar+en light+dark → DESIGN.md verbatim in repo, exported code as
base, `pnpm stitch:translate` to identity.json → UI UX Pro Max after
design + unslop checklist on screenshots → implement. Project DESIGN.md
wins every conflict. Template = engine, not a look; shared components
stay the few used primitives.

## Suggestions (not rules)
Identity presets, radius/type scale above floors, animation, component
promotion after real-project success + phone approval, image pipeline
defaults (docs/assets.md), performance tiers (docs/performance.md).
