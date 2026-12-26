import type { QueryClient } from "@tanstack/react-query";
import { signOut } from "./auth";
import { store } from "./db";
import { unregisterPush } from "./notifications";
import { settings } from "./storage";

/**
 * Account isolation on a shared device.
 *
 * Local rows belong to exactly one owner (the signed-in user id, or
 * "local" before sign-in). Whenever the active account changes — sign-in,
 * sign-out, session expiry, switching accounts — the previous owner's
 * synced bookings/invoices/clients/payments, inbox, preferences and pull
 * cursor are WIPED before the new owner is adopted, and the query cache
 * is cleared so no screen can render the previous account's data. The
 * next person sees nothing of the last one.
 *
 * Unsynced writes are the one explicit exception (retention contract in
 * @sahlkit/sync-core): pending outbox ops stay in the previous owner's
 * namespace for 30 days, invisible and unclaimable by anyone else, and
 * resume syncing when the SAME account signs back in. A wipe must never
 * silently lose a write the server has not confirmed.
 *
 * Consequence, by design: bookings/invoices made signed-out ("local") do not
 * carry into an account. Sign in first, then write, to sync.
 */

export const LOCAL_OWNER = "local";

export function currentOwner(): string {
  return settings.get("ownerId") ?? LOCAL_OWNER;
}

/**
 * Adopt `nextOwner` (user id, or LOCAL_OWNER when signed out). No-op if
 * already active. Returns true when a switch (and wipe) happened.
 */
export function adoptOwner(
  nextOwner: string,
  queryClient?: QueryClient,
): boolean {
  const prev = currentOwner();
  if (prev === nextOwner) {
    store.setOwner(nextOwner);
    return false;
  }
  store.purgeExpiredRetainedOutbox();
  store.wipeOwnerData(prev);
  settings.set("ownerId", nextOwner);
  store.setOwner(nextOwner);
  // Same account returning within the retention window: its unsynced
  // ops become claimable again (expired ones were purged above).
  store.restoreOwnerOutbox(nextOwner);
  queryClient?.clear();
  return true;
}

/**
 * Full sign-out: unregister push while the session is still valid, end
 * the session, then wipe local data and return to the local owner
 * (unsynced ops retained in-namespace for 30 days, see above).
 * Local wipe happens even if the network calls fail.
 */
export async function signOutAndWipe(
  queryClient?: QueryClient,
): Promise<void> {
  await unregisterPush();
  try {
    await signOut();
  } catch {
    // Offline: the server session expires on its own; local data is
    // wiped below regardless — that is the isolation guarantee.
  }
  adoptOwner(LOCAL_OWNER, queryClient);
}
