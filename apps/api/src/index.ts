/**
 * Worker entry point. Onion layout:
 *   domain/    pure rules + ports (imports nobody)
 *   services/  use-cases over domain ports (Effect TS lives here)
 *   infra/     D1 adapter + Drizzle schema
 *   adapters/  Hono HTTP, oRPC router, Better Auth (outer layer)
 */
import { app } from "./adapters/http";

export default app;
