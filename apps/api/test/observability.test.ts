import { describe, expect, it } from "vitest";
import { errorName, logLine } from "../src/adapters/observability";

describe("free observability", () => {
  it("emits queryable structured JSON without bodies or secrets", () => {
    const parsed = JSON.parse(
      logLine("warn", {
        event: "http.request",
        request_id: "req-1",
        method: "POST",
        path: "/rpc/sync/push",
        status: 409,
        ms: 12,
      }),
    );
    expect(parsed).toMatchObject({
      level: "warn",
      service: "sahlkit-mobile-api",
      event: "http.request",
      request_id: "req-1",
      status: 409,
    });
    expect(JSON.stringify(parsed)).not.toMatch(/password|token|secret|@/i);
  });
  it("logs error names only, never messages", () => {
    expect(errorName(new TypeError("user@example.com secret"))).toBe("TypeError");
    expect(errorName("boom")).toBe("UnknownError");
  });
});

import { resolveObservabilityMode } from "../src/adapters/observability";
describe("evlog Axiom mode", () => {
  it("console degraded without both keys, axiom with both", () => {
    expect(resolveObservabilityMode({})).toBe("console");
    expect(resolveObservabilityMode({ AXIOM_API_KEY: "k" })).toBe("console");
    expect(resolveObservabilityMode({ AXIOM_API_KEY: "k", AXIOM_DATASET: "d" })).toBe("axiom");
  });
});
