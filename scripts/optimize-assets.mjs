#!/usr/bin/env node
/**
 * Automatic image optimization for bundled assets (docs/assets.md).
 *
 * Reads source images (any size — big originals are welcome, never
 * rejected) from apps/mobile/assets-src/images/** and writes resized,
 * compressed WebP variants to apps/mobile/assets/images/**:
 *   hero.png (4000x3000, 6MB) -> hero-400.webp, hero-800.webp, hero-1200.webp
 *
 * Each variant is encoded at WebP quality 80 and stepped down
 * (72/64/56/48), then shrunk in width if still needed, until it fits the
 * 200KB ceiling in scripts/assets.config.mjs. The source file is never
 * modified or deleted. Re-runs are idempotent: up-to-date variants are
 * skipped, and re-encoding the same source yields identical bytes.
 *
 * Usage: node scripts/optimize-assets.mjs [--src DIR] [--out DIR] [--force]
 * Wired into: lefthook pre-commit (stages generated variants) and CI
 * (before `expo export`), so a large image is fixed, not refused.
 */
import { mkdir, readdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { ASSET_POLICY, formatKb } from "./assets.config.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = { force: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--force") args.force = true;
    else if (argv[i] === "--src") args.src = argv[++i];
    else if (argv[i] === "--out") args.out = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

async function walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else if (
      ASSET_POLICY.sourceExtensions.includes(
        path.extname(entry.name).toLowerCase(),
      )
    )
      files.push(full);
  }
  return files.sort();
}

/** Encode one variant, stepping quality (then width) down until it fits. */
async function encodeVariant(sourcePath, targetWidth) {
  let width = targetWidth;
  for (;;) {
    for (const quality of ASSET_POLICY.qualitySteps) {
      const { data, info } = await sharp(sourcePath)
        .rotate() // honor EXIF orientation before stripping metadata
        .resize({ width, withoutEnlargement: true })
        .webp({ quality, effort: 5 })
        .toBuffer({ resolveWithObject: true });
      if (data.length <= ASSET_POLICY.maxImageBytes || width <= 320) {
        return { data, width: info.width, height: info.height, quality };
      }
    }
    width = Math.max(320, Math.floor(width * 0.85));
  }
}

async function optimizeOne(sourcePath, srcDir, outDir, force) {
  const relative = path.relative(srcDir, sourcePath);
  const base = path
    .basename(relative, path.extname(relative))
    .replace(/@[23]x$/i, ""); // hero@3x.png and hero.png are the same image
  const outSubdir = path.join(outDir, path.dirname(relative));
  const meta = await sharp(sourcePath).metadata();
  const sourceStat = await stat(sourcePath);
  const widths = ASSET_POLICY.variantWidths.filter((w) => w < meta.width);
  if (meta.width <= Math.max(...ASSET_POLICY.variantWidths))
    widths.push(meta.width);
  else widths.push(Math.max(...ASSET_POLICY.variantWidths));
  const targetWidths = [...new Set(widths)].sort((a, b) => a - b);

  await mkdir(outSubdir, { recursive: true });
  const results = [];
  for (const targetWidth of targetWidths) {
    const expected = path.join(outSubdir, `${base}-${targetWidth}.webp`);
    if (!force) {
      const existing = await stat(expected).catch(() => null);
      if (existing && existing.mtimeMs >= sourceStat.mtimeMs) {
        results.push({ file: expected, bytes: existing.size, skipped: true });
        continue;
      }
    }
    const variant = await encodeVariant(sourcePath, targetWidth);
    const file = path.join(outSubdir, `${base}-${variant.width}.webp`);
    const tmp = `${file}.tmp-${process.pid}`;
    await writeFile(tmp, variant.data);
    await rename(tmp, file);
    results.push({ file, ...variant, bytes: variant.data.length });
  }
  return { relative, meta, sourceBytes: sourceStat.size, results };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const srcDir = path.resolve(root, args.src ?? ASSET_POLICY.sourceDir);
  const outDir = path.resolve(root, args.out ?? ASSET_POLICY.outputDir);
  const sources = await walk(srcDir);
  if (sources.length === 0) {
    console.log(
      `optimize-assets: no source images in ${path.relative(root, srcDir) || srcDir} ` +
        `(drop png/jpg/webp originals there; see docs/assets.md)`,
    );
    return;
  }
  for (const sourcePath of sources) {
    const { relative, meta, sourceBytes, results } = await optimizeOne(
      sourcePath,
      srcDir,
      outDir,
      args.force,
    );
    const variants = results
      .map((r) =>
        r.skipped
          ? `${path.basename(r.file)} ${formatKb(r.bytes)} (up to date)`
          : `${path.basename(r.file)} ${r.width}x${r.height} q${r.quality} ${formatKb(r.bytes)}`,
      )
      .join(", ");
    console.log(
      `optimize-assets: ${relative} ${meta.width}x${meta.height} ${meta.format} ` +
        `${formatKb(sourceBytes)} -> ${variants}`,
    );
  }
}

main().catch((error) => {
  console.error(`optimize-assets: ${error.message}`);
  process.exit(1);
});
