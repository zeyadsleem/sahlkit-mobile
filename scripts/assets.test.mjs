/**
 * Permanent tests for the image pipeline (docs/assets.md), run by
 * `pnpm test` via node:test — no extra test framework for two scripts.
 * Fixtures are generated in a temp dir; nothing is committed.
 *
 * Proves the contract: a large source is auto-fixed (never rejected),
 * optimization is idempotent, and the gate fails only on unsuitable
 * OUTPUT (oversized bundled file, huge inline base64).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import sharp from "sharp";
import { ASSET_POLICY } from "./assets.config.mjs";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const run = (script, args) =>
  spawnSync(process.execPath, [path.join(scriptsDir, script), ...args], {
    encoding: "utf8",
  });

/** Photo-like 2400x1600 PNG: smooth gradient + deterministic grain. */
async function makeLargePng(file) {
  const width = 2400;
  const height = 1600;
  const raw = Buffer.alloc(width * height * 3);
  let seed = 42;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const grain = (rand() - 0.5) * 36;
      raw[i] = Math.min(255, Math.max(0, (x / width) * 200 + 30 + grain));
      raw[i + 1] = Math.min(255, Math.max(0, (y / height) * 180 + 40 + grain));
      raw[i + 2] = Math.min(255, Math.max(0, 160 - (x / width) * 90 + grain));
    }
  }
  await sharp(raw, { raw: { width, height, channels: 3 } })
    .png()
    .toFile(file);
}

test("large source is auto-optimized to fitting WebP variants, idempotently", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sahlkit-assets-"));
  const src = path.join(dir, "src");
  const out = path.join(dir, "out");
  await import("node:fs/promises").then((fs) => fs.mkdir(src, { recursive: true }));
  const source = path.join(src, "hero.png");
  await makeLargePng(source);
  const sourceBytes = (await stat(source)).size;
  assert.ok(sourceBytes > ASSET_POLICY.maxImageBytes, "fixture must start oversized");

  const first = run("optimize-assets.mjs", ["--src", src, "--out", out]);
  assert.equal(first.status, 0, first.stderr);
  const variants = (await readdir(out)).sort();
  assert.deepEqual(variants, ["hero-1200.webp", "hero-400.webp", "hero-800.webp"]);
  let total = 0;
  const hashes = {};
  for (const variant of variants) {
    const file = path.join(out, variant);
    const bytes = await readFile(file);
    total += bytes.length;
    hashes[variant] = createHash("sha256").update(bytes).digest("hex");
    assert.ok(bytes.length <= ASSET_POLICY.maxImageBytes, `${variant} fits ceiling`);
    const meta = await sharp(file).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.width, Number(variant.match(/-(\d+)\.webp$/)[1]));
  }
  assert.ok(total < sourceBytes / 4, `variants ${total}B << source ${sourceBytes}B`);
  // Source untouched.
  assert.equal((await stat(source)).size, sourceBytes);

  // Idempotent: second run skips up-to-date variants, bytes unchanged.
  const second = run("optimize-assets.mjs", ["--src", src, "--out", out]);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /up to date/);
  for (const variant of variants) {
    const bytes = await readFile(path.join(out, variant));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hashes[variant]);
  }

  // Gate passes on the optimized output.
  const gate = run("check-assets.mjs", [
    "--assets", out, "--code", dir, "--dist", path.join(dir, "no-dist"),
  ]);
  assert.equal(gate.status, 0, gate.stderr);
  assert.match(gate.stdout, /check-assets: OK/);
});

test("gate fails on unsuitable output only: oversized bundled file + inline base64", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sahlkit-assets-gate-"));
  const assets = path.join(dir, "assets");
  const code = path.join(dir, "code");
  const fs = await import("node:fs/promises");
  await fs.mkdir(assets, { recursive: true });
  await fs.mkdir(code, { recursive: true });
  // Bypass the optimizer: drop the huge original straight into assets/.
  await makeLargePng(path.join(assets, "hero.png"));
  await writeFile(
    path.join(code, "screen.tsx"),
    `export const img = "data:image/png;base64,${"A".repeat(40_000)}";\n`,
  );
  const gate = run("check-assets.mjs", [
    "--assets", assets, "--code", code, "--dist", path.join(dir, "no-dist"),
  ]);
  assert.equal(gate.status, 1);
  assert.match(gate.stderr, /hero\.png is .*limit 200\.0KB/);
  assert.match(gate.stderr, /base64 image \(limit 8\.0KB\)/);
  assert.match(gate.stderr, /pnpm optimize:assets/);
});

test("gate exempts icon/splash PNG up to 2MB but still caps them", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sahlkit-assets-icon-"));
  const assets = path.join(dir, "assets");
  const fs = await import("node:fs/promises");
  await fs.mkdir(assets, { recursive: true });
  // Gate checks size/name only; a 500KB buffer stands in for a store PNG.
  await writeFile(path.join(assets, "icon.png"), Buffer.alloc(500 * 1024));
  const ok = run("check-assets.mjs", [
    "--assets", assets, "--code", dir, "--dist", path.join(dir, "no-dist"),
  ]);
  assert.equal(ok.status, 0, ok.stderr);
  await writeFile(path.join(assets, "splash.png"), Buffer.alloc(3 * 1024 * 1024));
  const fail = run("check-assets.mjs", [
    "--assets", assets, "--code", dir, "--dist", path.join(dir, "no-dist"),
  ]);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /splash\.png is .*icon\/splash/);
});
