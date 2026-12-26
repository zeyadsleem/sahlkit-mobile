import type { Contract } from "@sahlkit/contract";
import { syncOnce, type SyncReport } from "@sahlkit/sync-core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { store } from "./db";
import { env } from "./env";
import { getAuthCookie } from "./auth";

/**
 * Typed oRPC client against the shared contract — no ad-hoc fetch.
 * The Better Auth session cookie (kept in SecureStore) rides along.
 */
const link = new RPCLink({
  url: `${env.apiUrl}/rpc`,
  headers: async () => {
    const cookie = await getAuthCookie();
    return cookie ? { cookie } : {};
  },
});

export const api: ContractRouterClient<Contract> = createORPCClient(link);

export type SyncNowReport = SyncReport & { skippedNoAuth: boolean };

const emptyReport = (skippedNoAuth: boolean): SyncNowReport => ({
  pushed: 0,
  applied: 0,
  rejected: 0,
  duplicates: 0,
  conflicts: 0,
  pulled: 0,
  transportFailed: false,
  skippedNoAuth,
});

/**
 * One outbox push+pull round; safe to call from anywhere, any time.
 * Signed out (no session cookie) the round is SKIPPED — ops stay pending
 * untouched instead of burning attempts against a fail-closed API —
 * unless EXPO_PUBLIC_DEV_USER=true for the explicit localhost dev user.
 * The public slot catalog still refreshes either way.
 */
export async function syncNow(): Promise<SyncNowReport> {
  const cookie = await getAuthCookie();
  if (!cookie && !env.devUserSync) {
    try {
      const { slots } = await api.slots.list({});
      store.seedSlots(slots);
    } catch {
      // Offline: local catalog stays authoritative.
    }
    return emptyReport(true);
  }
  const report = await syncOnce(store, {
    push: async (ops) => (await api.sync.push({ ops })).results,
    pull: async (sinceSeq) => api.sync.pull({ sinceSeq }),
  });
  try {
    const { slots } = await api.slots.list({});
    store.seedSlots(slots);
  } catch {
    // Offline or API down: local data stays authoritative, sync retries later.
  }
  return { ...report, skippedNoAuth: false };
}
