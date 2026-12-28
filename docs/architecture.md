# Architecture — modular monolith

One app + its API in one project/deploy; no microservices by default.
Mobile modules live in `apps/mobile/src/features/<module>/` and are
imported only through their public `index.ts` (hooks + components);
inside a module, components/hooks/domain stay private. The API side
mirrors this: service modules share only the kernel (auth/owner context)
and the outbox/event path, composed in the router; one database, each
module owns its tables and writes only its own.

Add a module: feature folder + `index.ts`, API service + tables +
contract procedures, unit + simultaneous-request tests for scarce/money
flows. Extracting later = move folder/service/tables behind the same
interface. Floors: AGENTS.md.
