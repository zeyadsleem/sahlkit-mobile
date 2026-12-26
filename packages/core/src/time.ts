/**
 * Timezone helpers — the lesson from every Egypt-facing project: a "day"
 * (reminder window, due date, dashboard month) is a calendar day in the
 * user's timezone, never a UTC slice of an ISO string. `new Date()
 * .toISOString().slice(0, 10)` is wrong for Africa/Cairo for 2-3 hours
 * every night, which is exactly when reminders/due checks misfire.
 *
 * Day keys are `YYYY-MM-DD` strings in a named IANA timezone; they compare
 * lexicographically, which is what makes SQL guards (`due_day < ?`) exact.
 */

export const DEFAULT_TIME_ZONE = "Africa/Cairo";

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Fall back to the default instead of throwing on a stale stored value. */
export function resolveTimeZone(timeZone?: string | null): string {
  return timeZone && isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE;
}

const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDayKey(value: string): boolean {
  if (!DAY_KEY_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

/** Calendar day (`YYYY-MM-DD`) containing `timestampMs` in `timeZone`. */
export function dayKeyInTimeZone(
  timestampMs: number,
  timeZone: string = DEFAULT_TIME_ZONE,
): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: resolveTimeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestampMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** `YYYY-MM` bucket containing `timestampMs` in `timeZone` (dashboard). */
export function monthKeyInTimeZone(
  timestampMs: number,
  timeZone: string = DEFAULT_TIME_ZONE,
): string {
  return dayKeyInTimeZone(timestampMs, timeZone).slice(0, 7);
}

export function todayKey(
  timeZone: string = DEFAULT_TIME_ZONE,
  now: number = Date.now(),
): string {
  return dayKeyInTimeZone(now, timeZone);
}

/** Pure calendar arithmetic on day keys (no timezone involved). */
export function addDaysToDayKey(dayKey: string, days: number): string {
  if (!isDayKey(dayKey)) throw new RangeError(`invalid day key: ${dayKey}`);
  const [y, m, d] = dayKey.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d + days));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** Signed whole days from `from` to `to` (positive when `to` is later). */
export function diffDayKeys(from: string, to: string): number {
  if (!isDayKey(from) || !isDayKey(to)) {
    throw new RangeError(`invalid day key: ${from} -> ${to}`);
  }
  const ms = (key: string) => {
    const [y, m, d] = key.split("-").map(Number) as [number, number, number];
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((ms(to) - ms(from)) / 86_400_000);
}

export type DueState = "overdue" | "due-today" | "upcoming";

export function dueState(dueDay: string, today: string): DueState {
  if (dueDay < today) return "overdue";
  if (dueDay === today) return "due-today";
  return "upcoming";
}

/** Human date in a timezone/locale (Intl) — display edge only. */
export function formatDateInTimeZone(
  timestampMs: number,
  opts: { timeZone?: string; locale?: string } = {},
): string {
  return new Intl.DateTimeFormat(opts.locale ?? "ar-EG", {
    timeZone: resolveTimeZone(opts.timeZone),
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(timestampMs));
}
