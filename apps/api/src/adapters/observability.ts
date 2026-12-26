/**
 * Free observability (Steve Kinney Enterprise UI lesson, adapted):
 * structured JSON log lines that Cloudflare Workers Logs can query,
 * with level/event/request_id/duration — no paid service, no signup,
 * and never secrets, tokens, emails, or request bodies.
 */
export type LogLevel = "info" | "warn" | "error";

export interface LogFields {
  event: string;
  request_id?: string | undefined;
  method?: string;
  path?: string;
  status?: number;
  ms?: number;
  error_name?: string;
}

export function logLine(level: LogLevel, fields: LogFields): string {
  return JSON.stringify({
    level,
    service: "sahlkit-mobile-api",
    ts: new Date().toISOString(),
    ...fields,
  });
}

export function log(level: LogLevel, fields: LogFields): void {
  const line = logLine(level, fields);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

/** Error name only — messages can carry PII/secrets, so they never log. */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}
