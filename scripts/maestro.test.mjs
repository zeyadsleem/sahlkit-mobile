/**
 * Maestro flow gate (docs/testing.md): the .maestro/*.yaml flows are
 * validated in CI without an emulator — structure, appId against
 * app.json, known commands only (typos fail here, not on a device), and
 * every `id:` selector must resolve to a real testID/tabBarButtonTestID
 * in the mobile sources (exact, or a `prefix-.*` regex over a templated
 * testID like `invoice-card-${invoice.id}`).
 *
 * Node has no YAML parser in this repo's deps and CI must not grow one
 * for this: the checks below are deliberately structural (header, `---`
 * separator, 2-space indentation, no tabs, command allowlist). Full YAML
 * parsing happens on the device run itself (`maestro test .maestro/`).
 *
 * Run: node --test scripts/maestro.test.mjs  (also part of pnpm test)
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

const appJson = JSON.parse(read("apps/mobile/app.json")).expo;
const APP_ID = appJson.android.package;
assert.equal(appJson.ios.bundleIdentifier, APP_ID, "android/ios ids must match");

// testIDs that exist in the app: exact strings + templated prefixes.
function collectTestIds() {
  const exact = new Set();
  const prefixes = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith(".tsx")) {
        const src = read(rel);
        for (const m of src.matchAll(/(?:testID|tabBarButtonTestID)[:=]\s*"([^"]+)"/g)) {
          exact.add(m[1]);
        }
        for (const m of src.matchAll(/(?:testID|tabBarButtonTestID)=\{`([^`$]*)\$\{/g)) {
          prefixes.add(m[1]);
        }
      }
    }
  };
  walk("apps/mobile/app");
  walk("apps/mobile/src");
  return { exact, prefixes };
}
const testIds = collectTestIds();

const KNOWN_COMMANDS = new Set([
  "launchApp", "stopApp", "tapOn", "inputText", "eraseText", "hideKeyboard",
  "assertVisible", "assertNotVisible", "extendedWaitUntil", "scrollUntilVisible",
  "scroll", "swipe", "back", "setAirplaneMode", "takeScreenshot", "runFlow",
  "waitForAnimationToEnd", "openLink", "pressKey", "clearState",
]);

const config = read(".maestro/config.yaml");
const flowNames = [...config.matchAll(/-\s*"([^"]+\.yaml)"/g)].map((m) => m[1]);

test("config.yaml lists flows that all exist (and covers every flow file)", () => {
  assert.ok(flowNames.length >= 5, `expected >=5 flows, got ${flowNames.length}`);
  for (const name of flowNames) {
    assert.ok(existsSync(path.join(root, ".maestro", name)), `missing flow ${name}`);
  }
  const onDisk = readdirSync(path.join(root, ".maestro")).filter(
    (f) => f.endsWith(".yaml") && f !== "config.yaml",
  );
  assert.deepEqual(
    onDisk.filter((f) => !flowNames.includes(f)),
    [],
    "flow files on disk but not in config.yaml",
  );
  for (const required of [
    "smoke.yaml",
    "auth-signin.yaml",
    "invoice-offline-sync.yaml",
    "rtl-arabic.yaml",
    "notifications.yaml",
  ]) {
    assert.ok(flowNames.includes(required), `required flow missing: ${required}`);
  }
});

for (const name of flowNames) {
  test(`${name}: valid Maestro structure, known commands, resolvable ids`, () => {
    const src = read(path.join(".maestro", name));
    assert.ok(!src.includes("\t"), "tabs are not valid YAML indentation");
    const [header, ...rest] = src.split(/^---$/m);
    assert.equal(rest.length, 1, "exactly one --- separator (header / commands)");
    assert.match(header, new RegExp(`^appId:\\s*${APP_ID.replaceAll(".", "\\.")}$`, "m"));
    assert.match(header, /^name:\s*\S/m, "flow needs a name");
    assert.match(header, /^tags:/m, "flow needs tags");

    const commands = rest[0];
    for (const line of commands.split("\n")) {
      if (!line.trim() || line.trimStart().startsWith("#")) continue;
      const indent = line.length - line.trimStart().length;
      assert.equal(indent % 2, 0, `odd indentation: ${JSON.stringify(line)}`);
    }
    // Top-level and nested command keys (list items ending with ':').
    const used = [...commands.matchAll(/^\s*-\s*([A-Za-z]+)(?::|$)/gm)].map(
      (m) => m[1],
    );
    assert.ok(used.length > 0, "flow has no commands");
    for (const command of used) {
      assert.ok(KNOWN_COMMANDS.has(command), `unknown Maestro command: ${command}`);
    }
    assert.ok(used.includes("launchApp"), "flow must launch the app");

    // Every id selector resolves to a real testID in the app.
    const ids = [...commands.matchAll(/^\s*id:\s*"([^"]+)"/gm)].map((m) => m[1]);
    assert.ok(ids.length > 0, "flow must select by testID, not fragile text");
    for (const id of ids) {
      if (testIds.exact.has(id)) continue;
      const prefix = id.replace(/\.\*$/, "");
      const templated = [...testIds.prefixes].some(
        (p) => id.startsWith(p) || prefix.startsWith(p),
      );
      assert.ok(
        templated,
        `id "${id}" matches no testID in apps/mobile (exact: ${[...testIds.exact].join(", ")})`,
      );
    }
  });
}

test("auth flow takes credentials from --env, never hardcoded", () => {
  const src = read(".maestro/auth-signin.yaml");
  assert.match(src, /inputText:\s*\$\{EMAIL\}/);
  assert.match(src, /inputText:\s*\$\{PASSWORD\}/);
  assert.doesNotMatch(src, /inputText:\s*"[^"]*@/);
});

test("offline invoice flow really toggles airplane mode both ways", () => {
  const src = read(".maestro/invoice-offline-sync.yaml");
  assert.match(src, /setAirplaneMode:\s*enabled/);
  assert.match(src, /setAirplaneMode:\s*disabled/);
  // Local-first proof happens while offline: card + provisional note.
  assert.match(src, /invoice-local-note-\.\*/);
});
