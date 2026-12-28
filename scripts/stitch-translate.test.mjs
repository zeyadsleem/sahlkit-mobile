/**
 * Stitch translator gate (Zeyad, 2026-12-28): the template is an engine,
 * not a look — identity tokens come from the project's DESIGN.md whole.
 * The fixture identity (indigo / Tajawal / 4px radius / 6pt spacing) is
 * deliberately unlike the neutral default; if the output resembles the
 * default, the template is imposing its look again.
 *
 * Run: node --test scripts/stitch-translate.test.mjs (also part of pnpm test)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { toPoints, translateDesignMd } from "./stitch-translate.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = readFileSync(
  path.join(root, "scripts/fixtures/stitch-design.md"),
  "utf8",
);
const { identity, report } = translateDesignMd(fixture, "fixture/DESIGN.md");

test("translator follows the project design, not the template default", () => {
  assert.equal(identity.primary, "#4338ca");
  assert.equal(identity.primaryDark, "#a5b4fc");
  assert.equal(identity.radius, 4);
  assert.equal(identity.radiusCard, 6);
  assert.equal(identity.radiusControl, 2);
  assert.equal(identity.spacing, 6);
  assert.equal(identity.font, "Tajawal");
  assert.equal(identity.fonts.display, "Tajawal");
  assert.match(identity.source, /^stitch:/);
});

test("translation is whole: colors light+dark, type, spacing, rounded", () => {
  assert.equal(identity.colors.light.background, "#f5f5ff");
  assert.equal(identity.colors.dark.background, "#0f0e2a");
  assert.equal(identity.colors.shared.error, "#dc2626");
  assert.equal(identity.typography["body-md"].fontSize, "15px");
  assert.equal(identity.spacingScale.lg, 24);
  assert.equal(identity.rounded.full, "9999px");
  assert.deepEqual(report.fallbacks, []);
});

test("unrecognized design parts are named, never silently dropped", () => {
  assert.ok(
    report.unrecognized.some((u) => u.includes("shadows")),
    `shadows section must be named, got ${report.unrecognized}`,
  );
  assert.equal(report.fonts[0].family, "Tajawal");
  assert.match(report.fonts[0].bundle, /local TTF/);
});

test("a design that names nothing falls back to neutral, and says so", () => {
  const empty = translateDesignMd("# Empty\n\nNo tokens here.\n", "empty.md");
  assert.equal(empty.identity.primary, "#0f766e");
  assert.equal(empty.identity.radius, 16);
  assert.ok(empty.report.fallbacks.length >= 4);
  assert.ok(empty.report.fallbacks.every((f) => f.includes("neutral default")));
});

test("point conversion: px, rem, bare numbers; junk is null", () => {
  assert.equal(toPoints("16px"), 16);
  assert.equal(toPoints("1rem"), 16);
  assert.equal(toPoints("0.25rem"), 4);
  assert.equal(toPoints("6"), 6);
  assert.equal(toPoints("full"), null);
  assert.equal(toPoints(undefined), null);
});
