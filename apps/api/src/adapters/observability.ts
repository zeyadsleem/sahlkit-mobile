/**
 * Observability core: evlog wide events + Axiom drain adapter.
 * Degraded-safe: without AXIOM_API_KEY + AXIOM_DATASET it is
 * console-only structured JSON (Workers Logs) and never breaks boot;
 * with both, events also drain to Axiom. Never log secrets/PII/bodies.
 */
import { createLogger, initLogger } from "evlog";
import { createAxiomDrain } from "evlog/axiom";

export type LogLevel = "info" | "warn" | "error";
export type ObservabilityMode = "axiom" | "console";

export interface AxiomEnv {
  AXIOM_API_KEY?: string;
  AXIOM_DATASET?: string;
  AXIOM_ORG_ID?: string;
}

export interface LogFields {
  event: string;
  request_id?: string | undefined;
  method?: string;
  path?: string;
  status?: number;
  ms?: number;
  error_name?: string;
}

export function resolveObservabilityMode(env: AxiomEnv): ObservabilityMode {
  return env.AXIOM_API_KEY && env.AXIOM_DATASET ? "axiom" : "console";
}

export function logLine(level: LogLevel, fields: LogFields): string {
  return JSON.stringify({
    level,
    service: "sahlkit-mobile-api",
    ts: new Date().toISOString(),
    ...fields,
  });
}

let initialized = false;
let mode: ObservabilityMode = "console";
export function observabilityMode(): ObservabilityMode {
  return mode;
}

function ensureInitialized(env: AxiomEnv): void {
  if (initialized) return;
  initialized = true;
  try {
    mode = resolveObservabilityMode(env);
    const axiomDrain =
      mode === "axiom"
        ? createAxiomDrain({
            apiKey: env.AXIOM_API_KEY as string,
            dataset: env.AXIOM_DATASET as string,
            ...(env.AXIOM_ORG_ID ? { orgId: env.AXIOM_ORG_ID } : {}),
          })
        : null;
    initLogger({
      pretty: false,
      redact: true,
      env: { service: "sahlkit-mobile-api" },
      drain: (ctx) => axiomDrain?.(ctx),
    });
  } catch {
    mode = "console"; // observability must never break the app
  }
}

export function log(level: LogLevel, fields: LogFields, env: AxiomEnv = {}): void {
  ensureInitialized(env);
  try {
    const logger = createLogger({ ...fields });
    logger.setLevel(level);
    logger.emit();
  } catch {
    const line = logLine(level, fields);
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  }
}

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}
