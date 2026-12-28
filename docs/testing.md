# Testing

- `pnpm test` — unit + concurrency: SQL guards, idempotency, two
  simultaneous requests → one winner, money/time/Arabic rules, atomic
  numbering, outbox/account-isolation behavior.
- `pnpm test:acceptance` — product promises over the real local store.
- `pnpm test:screens` + `pnpm test:maestro-flows` — 320/360/430, RTL/LTR,
  light/dark contrast, Maestro selectors resolve.
- `pnpm check` — arch + typecheck + tests + asset/perf gates.
- `pnpm smoke` / `pnpm smoke:strict` — export exists, API `/health`
  answers and fails closed. `pnpm maestro` — real app on device/emulator
  (dev build: `pnpm --filter @sahlkit/mobile exec expo run:android`).

Verify before "done" with numbers; screenshots from a real device or
emulator for UI changes. Honest limits (Expo Go vs dev build, EAS tiers)
are documented, not hidden.
