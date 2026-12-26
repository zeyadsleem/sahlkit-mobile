# Performance — speed-engineer rules

Adopted 2026-12-26 (Zeyad): the `speed_engineer` skill is essential in
SahlKit and every project built on it. Five areas AI usually forgets —
indexes/N+1, pagination, images, caching, skeleton loading — sized to the
project tier, evidence before/after, no over-engineering.

## Performance profile

- Tier: **S** (template default, decided 2026-12-26)
- Expected users (6 months): < 1,000 per deployment; local-first device DB
- Biggest growing tables: `changes` (append-only feed), `applied_ops`,
  `invoices`, `payments`, local `outbox` (~< 100k rows/year at tier S)
- Freshness needs: money/invoice state exact (never cached); sync pull is
  cursor-based (`seq > ? LIMIT 500`); lists within a minute is fine
- Images: some (asset pipeline mandatory, `docs/assets.md`)
- Infra budget: free tier only (Cloudflare D1/Workers + Expo); no Redis,
  no paid image CDN, no service requiring manual signup/keys in the core
- Always use the `speed_engineer` skill when touching DB queries/schema,
  lists, data fetching, images or loading states.

A project that outgrows tier S updates this profile in the same change
that adds M-tier machinery (keyset pagination everywhere, composite
indexes from `EXPLAIN QUERY PLAN`). FlashList virtualization is already
the list default on device.

## Rules (tier S baseline, always)

1. **Indexes/N+1** — SQLite/D1 does not index FKs automatically: every FK
   and filtered/sorted column gets an index via migration, and the owner
   column (`user_id` server / `owner_id` device) leads an index on every
   app table. Batch related reads; no awaited SELECT inside a loop.
   Conditional-claim writes in loops are the concurrency pattern, not N+1.
2. **Pagination** — every list SELECT carries a LIMIT (slots/bookings/
   payments 500, clients 1000 tier-S cap for JS Arabic search over the
   owner-scoped set, change feed cursor `LIMIT 500`). The invoice list is
   cursor-paginated (`listInvoicesPage`, 50/page in the UI, max 200) over
   `invoices_owner_created_idx (owner_id, tombstone, created_at DESC,
   id DESC)`; searched pages scan indexed 200-row batches until filled.
   Never load a whole table to filter in JS beyond the documented cap.
3. **Images** — asset pipeline (`docs/assets.md`): originals auto-optimize
   to ≤200KB WebP variants, `AppImage` with required aspectRatio and
   memory-disk cache. Never reject a source image.
4. **Caching** — TanStack Query `staleTime` per data class; local SQLite
   is the offline source of truth; money/invoice state never cached
   beyond it. Mutation → invalidation/sync is the default path.
5. **Loading UX** — loading/empty/error, pull-to-refresh, sync on
   reconnect are part of done; mutation buttons pending + disabled; no
   UI success before server confirmation (outbox shows pending).

## Gate

`pnpm check:perf` (CI) statically fails on: FK or owner column without a
leading index/unique/PK in SQL DDL; list SELECT (ORDER BY) with no LIMIT;
awaited SELECT inside a loop body. Justified exceptions carry
`// perf-allow: <reason>`.

First run (2026-12-26) found and fixed 10: 5 missing owner indexes
(migration `0004_perf_indexes.sql` + local `clients_owner_idx`) and 5
unlimited list SELECTs (now capped).
