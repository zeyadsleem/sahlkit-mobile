import { resolveTimeZone } from "@sahlkit/core";

/**
 * The owner's timezone for calendar-day logic (due dates, reminder
 * windows, dashboard month). Device timezone when the runtime reports
 * one, Africa/Cairo otherwise — never UTC by accident.
 */
export function deviceTimeZone(): string {
  try {
    return resolveTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return resolveTimeZone(null);
  }
}
