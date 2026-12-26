import { Data, Effect } from "effect";
import type { ServerDb } from "../domain/ports";

/**
 * Server-side push sending via the Expo Push Service — the other half of
 * device registration. Registration alone (the old state) delivered
 * nothing; this actually sends.
 *
 * Honest limits: a token only exists after the user opts in on a physical
 * device in a build with an EAS project id (see README). Sending itself
 * needs no account or key; EXPO_ACCESS_TOKEN is optional hardening
 * (Expo "enhanced push security") and is sent as a bearer token if set.
 * Tickets reporting DeviceNotRegistered prune the dead token row so a
 * shared/sold device stops being targeted.
 */

export interface PushMessage {
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

export interface PushSendReport {
  sent: number;
  pruned: number;
}

type FetchFn = typeof fetch;

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const CHUNK = 100; // Expo Push Service per-request limit.

interface ExpoTicket {
  status: "ok" | "error";
  details?: { error?: string };
}

export async function sendPushToUser(
  db: ServerDb,
  userId: string,
  message: PushMessage,
  opts: { fetchFn?: FetchFn; accessToken?: string | undefined } = {},
): Promise<PushSendReport> {
  const fetchFn = opts.fetchFn ?? fetch;
  const rows = await db.all<{ token: string }>(
    "SELECT token FROM push_tokens WHERE user_id = ?",
    [userId],
  );
  const report: PushSendReport = { sent: 0, pruned: 0 };
  if (rows.length === 0) return report;

  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const res = await fetchFn(EXPO_PUSH_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...(opts.accessToken
          ? { authorization: `Bearer ${opts.accessToken}` }
          : {}),
      },
      body: JSON.stringify(
        chunk.map((r) => ({
          to: r.token,
          title: message.title,
          body: message.body,
          data: message.data ?? {},
        })),
      ),
    });
    if (!res.ok) {
      throw new Error(`expo push failed: HTTP ${res.status}`);
    }
    const payload = (await res.json()) as { data?: ExpoTicket[] };
    const tickets = payload.data ?? [];
    for (let j = 0; j < chunk.length; j += 1) {
      const ticket = tickets[j];
      if (ticket?.status === "ok") {
        report.sent += 1;
      } else if (ticket?.details?.error === "DeviceNotRegistered") {
        await db.run("DELETE FROM push_tokens WHERE token = ?", [
          chunk[j]!.token,
        ]);
        report.pruned += 1;
      }
    }
  }
  return report;
}

/**
 * Effect program for push sending (services layer, like every other API
 * service). Deliberately NO retry: a retried send can duplicate a
 * notification the user already saw. A bounded timeout keeps a hung Expo
 * endpoint from hanging the request; the typed error surfaces to the
 * adapter instead of a raw throw.
 */
export class PushSendError extends Data.TaggedError("PushSendError")<{
  readonly cause: unknown;
}> {}

export function sendPushEffect(
  db: ServerDb,
  userId: string,
  message: PushMessage,
  opts: { fetchFn?: FetchFn; accessToken?: string | undefined } = {},
): Effect.Effect<PushSendReport, PushSendError> {
  return Effect.tryPromise({
    try: () => sendPushToUser(db, userId, message, opts),
    catch: (cause) => new PushSendError({ cause }),
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.catchTag("TimeoutError", (cause) =>
      Effect.fail(new PushSendError({ cause })),
    ),
    Effect.tap((report) =>
      Effect.logInfo("push.send", {
        userId,
        sent: report.sent,
        pruned: report.pruned,
      }),
    ),
    Effect.withSpan("push.send"),
  );
}
