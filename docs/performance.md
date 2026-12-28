# Performance

Floors (gate: `pnpm check:perf`, exceptions `// perf-allow: <reason>`):
index led by FK + user_id/owner_id on every table; every list SELECT
carries a LIMIT (change-feed cursor 500); no awaited SELECT in a loop
(claim writes exempt); images via the asset pipeline (docs/assets.md);
money never cached; loading/empty/error part of done; no layout shift.

Suggestions: TanStack Query staleTime per data class, FlashList
recycling, virtualize long lists. Measure first; technique is a choice.
