#!/usr/bin/env node
/**
 * Local smoke check (docs/testing.md) — no emulator, no deploy:
 *
 *   1. app.json identity (android package == ios bundle id == Maestro appId)
 *   2. .maestro flows present
 *   3. Expo export output, IF present (apps/mobile/dist): metadata +
 *      a JS bundle exist and are non-empty. Absent = SKIP with the exact
 *      command to produce it, never a fake pass.
 *   4. API health, IF reachable: GET $API_URL/health/live (default
 *      http://localhost:8787) must be 200 { ok: true }. Unreachable =
 *      SKIP (the app is local-first; a stopped API is not a failure).
 *
 * --strict (or SMOKE_STRICT=1) turns every SKIP into a failure — use it
 * in CI after the export step, or locally with the API running.
 *
 * Run: pnpm smoke   |   API_URL=https://… pnpm smoke -- --strict
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const strict = process.argv.includes("--strict") || process.env.SMOKE_STRICT === "1";
const apiUrl = (process.env.API_URL ?? "http://localhost:8787").replace(/\/$/, "");

let failures = 0;
let skips = 0;
const pass = (label, detail = "") => console.log(`PASS  ${label}${detail ? ` — ${detail}` : ""}`);
const fail = (label, detail) => {
  failures += 1;
  console.log(`FAIL  ${label} — ${detail}`);
};
const skip = (label, detail) => {
  if (strict) return fail(label, `strict mode: ${detail}`);
  skips += 1;
  console.log(`SKIP  ${label} — ${detail}`);
};

// 1. Identity: one appId everywhere Maestro + stores will see.
try {
  const expo = JSON.parse(
    readFileSync(path.join(root, "apps/mobile/app.json"), "utf8"),
  ).expo;
  const androidId = expo.android?.package;
  const iosId = expo.ios?.bundleIdentifier;
  if (androidId && androidId === iosId) pass("app identity", androidId);
  else fail("app identity", `android=${androidId} ios=${iosId}`);

  const smokeFlow = readFileSync(path.join(root, ".maestro/smoke.yaml"), "utf8");
  if (smokeFlow.includes(`appId: ${androidId}`)) pass("maestro appId matches app.json");
  else fail("maestro appId", `.maestro/smoke.yaml does not declare appId: ${androidId}`);
} catch (err) {
  fail("app identity", String(err));
}

// 2. Maestro flows on disk.
for (const flow of [
  "smoke.yaml",
  "auth-signin.yaml",
  "invoice-offline-sync.yaml",
  "rtl-arabic.yaml",
  "notifications.yaml",
]) {
  const file = path.join(root, ".maestro", flow);
  if (existsSync(file) && statSync(file).size > 0) pass(`maestro flow ${flow}`);
  else fail(`maestro flow ${flow}`, "missing or empty");
}

// 3. Expo export output (produced by CI / `expo export`), if present.
const dist = path.join(root, "apps/mobile/dist");
if (!existsSync(dist)) {
  skip(
    "expo export",
    "apps/mobile/dist absent — run: pnpm --filter @sahlkit/mobile exec expo export --platform android",
  );
} else {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(dist);
  const metadata = files.find((f) => path.basename(f) === "metadata.json");
  const bundle = files.find(
    (f) => /\.(hbc|js)$/.test(f) && statSync(f).size > 10_000,
  );
  if (metadata) pass("expo export metadata.json");
  else fail("expo export", "dist/ exists but metadata.json is missing");
  if (bundle) {
    pass(
      "expo export JS bundle",
      `${path.relative(root, bundle)} (${Math.round(statSync(bundle).size / 1024)} KiB)`,
    );
  } else {
    fail("expo export", "dist/ exists but no JS/Hermes bundle >10KiB found");
  }
}

// 4. API health, if an API is actually listening.
try {
  const res = await fetch(`${apiUrl}/health/live`, {
    signal: AbortSignal.timeout(3_000),
  });
  const body = await res.json().catch(() => null);
  if (res.status === 200 && body?.ok === true) {
    pass("api liveness", `${apiUrl}/health/live ok (authEnabled=${body.authEnabled}, contract=${body.contractVersion})`);
  } else {
    fail("api liveness", `${apiUrl}/health/live -> ${res.status} ${JSON.stringify(body)}`);
  }
  const ready = await fetch(`${apiUrl}/health/ready`, {
    signal: AbortSignal.timeout(3_000),
  }).catch(() => null);
  const readyBody = await ready?.json().catch(() => null);
  if (ready?.status === 200 && readyBody?.ok === true) {
    pass("api readiness", `${apiUrl}/health/ready ok (db+schema)`);
  } else if (ready) {
    // Reachable but not ready = DB down or migrations missing. Strict
    // mode fails; otherwise warn loudly without masking liveness.
    const detail = `${apiUrl}/health/ready -> ${ready.status} ${JSON.stringify(readyBody)} (apply migrations: pnpm --filter @sahlkit/api db:migrate:local)`;
    if (strict) fail("api readiness", detail);
    else { skips += 1; console.log(`WARN  api readiness — ${detail}`); }
  }
  // Fail-closed proof: protected RPC without a session must not be 200.
  const rpc = await fetch(`${apiUrl}/rpc/sync/pull`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-sahlkit-contract-version": "1",
    },
    body: JSON.stringify({ json: { sinceSeq: 0 } }),
    signal: AbortSignal.timeout(3_000),
  }).catch(() => null);
  if (rpc && (rpc.status === 401 || rpc.status === 403)) {
    pass("api fail-closed", `unauthenticated /rpc/sync/pull -> ${rpc.status}`);
  } else if (rpc) {
    // 200 = open access; 404 = route gone. Both are failures, not passes.
    fail("api fail-closed", `unauthenticated /rpc/sync/pull -> ${rpc.status} (expected 401/403)`);
  }
} catch {
  skip(
    "api health",
    `${apiUrl}/health/live unreachable — start it with: pnpm dev:api (local-first app does not need it)`,
  );
}

console.log(
  `\nsmoke: ${failures} failure(s), ${skips} skip(s)${strict ? " (strict)" : ""}`,
);
process.exit(failures > 0 ? 1 : 0);
