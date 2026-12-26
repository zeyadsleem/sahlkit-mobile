#!/usr/bin/env node
/**
 * Output-only image gate (docs/assets.md).
 *
 * This never inspects source images in assets-src/ — a huge original is
 * fine because scripts/optimize-assets.mjs shrinks it automatically.
 * It fails only when the OUTPUT that would ship is still unsuitable:
 *   1. a bundled image in apps/mobile/assets/** over 200KB
 *      (icon/splash PNGs exempt up to 2MB — store dimensions require PNG),
 *   2. an inline `data:image/...;base64,` payload over 8KB in app code
 *      or in the exported bundle (base64 inflates ~33% and blocks caching),
 *   3. an exported image asset in apps/mobile/dist/** over 200KB
 *      (extensionless Metro asset files are sniffed by magic bytes).
 *
 * Usage: node scripts/check-assets.mjs [--assets DIR] [--code DIR]...
 *        [--dist DIR] [--max-kb N] [--base64-kb N]
 * Runs in CI after optimization and again after `expo export`.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ASSET_POLICY, formatKb } from "./assets.config.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = { code: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--assets") args.assets = argv[++i];
    else if (argv[i] === "--code") args.code.push(argv[++i]);
    else if (argv[i] === "--dist") args.dist = argv[++i];
    else if (argv[i] === "--max-kb") args.maxKb = Number(argv[++i]);
    else if (argv[i] === "--base64-kb") args.base64Kb = Number(argv[++i]);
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
    else files.push(full);
  }
  return files.sort();
}

const display = (file) => {
  const relative = path.relative(root, file);
  return relative && !relative.startsWith("..") ? relative : file;
};
const isImageName = (file) =>
  ASSET_POLICY.imageExtensions.includes(path.extname(file).toLowerCase());

/** Sniff PNG/JPEG/WebP/GIF/AVIF magic bytes (Metro assets may lack extensions). */
async function sniffImage(file) {
  const handle = await readFile(file).catch(() => null);
  if (!handle || handle.length < 12) return null;
  if (handle.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "png";
  if (handle[0] === 0xff && handle[1] === 0xd8) return "jpeg";
  if (handle.toString("ascii", 0, 4) === "RIFF" && handle.toString("ascii", 8, 12) === "WEBP")
    return "webp";
  if (handle.toString("ascii", 0, 3) === "GIF") return "gif";
  if (handle.toString("ascii", 4, 8) === "ftyp" && /avif|avis/.test(handle.toString("ascii", 8, 12)))
    return "avif";
  return null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const maxBytes = (args.maxKb ?? ASSET_POLICY.maxImageBytes / 1024) * 1024;
  const maxBase64Bytes =
    (args.base64Kb ?? ASSET_POLICY.maxInlineBase64Bytes / 1024) * 1024;
  const assetsDir = path.resolve(root, args.assets ?? ASSET_POLICY.bundledDir);
  const codeDirs = (args.code.length ? args.code : ASSET_POLICY.codeDirs).map(
    (dir) => path.resolve(root, dir),
  );
  const distDir = path.resolve(root, args.dist ?? ASSET_POLICY.distDir);
  const failures = [];
  let checkedImages = 0;
  let checkedCodeFiles = 0;

  // 1. Bundled output images.
  for (const file of await walk(assetsDir)) {
    if (!isImageName(file)) continue;
    checkedImages++;
    const { size } = await stat(file);
    const iconSplash = ASSET_POLICY.iconSplashPattern.test(file);
    const limit = iconSplash ? ASSET_POLICY.maxIconSplashBytes : maxBytes;
    if (size > limit) {
      failures.push(
        `${display(file)} is ${formatKb(size)} (limit ${formatKb(limit)}` +
          `${iconSplash ? ", icon/splash" : ""}). Fix: put the original in ` +
          `${ASSET_POLICY.sourceDir}/ and run \`pnpm optimize:assets\` — it ` +
          `resizes/compresses automatically; import the generated .webp instead.`,
      );
    }
  }

  // 2 + 3. Exported output: image assets and inline base64 in bundles.
  const distFiles = await walk(distDir);
  for (const file of distFiles) {
    const { size } = await stat(file);
    if (isImageName(file) || (await sniffImage(file))) {
      checkedImages++;
      if (size <= maxBytes) continue;
      failures.push(
        `${display(file)} exported at ${formatKb(size)} (limit ${formatKb(maxBytes)}). ` +
          `Fix: route the original through ${ASSET_POLICY.sourceDir}/ + ` +
          `\`pnpm optimize:assets\` and import the generated .webp variant.`,
      );
    }
  }

  // Inline base64 in source code and exported JS.
  const codeFiles = [
    ...(await Promise.all(codeDirs.map(walk))).flat(),
    ...distFiles.filter((f) => /\.(js|json|html)$/i.test(f)),
  ].filter((f) => /\.(ts|tsx|js|jsx|json|html)$/i.test(f));
  const base64Pattern = /data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)/gi;
  for (const file of codeFiles) {
    checkedCodeFiles++;
    const text = await readFile(file, "utf8").catch(() => "");
    for (const match of text.matchAll(base64Pattern)) {
      const decodedBytes = Math.floor((match[1].length * 3) / 4);
      if (decodedBytes > maxBase64Bytes) {
        failures.push(
          `${display(file)} inlines a ${formatKb(decodedBytes)} base64 image ` +
            `(limit ${formatKb(maxBase64Bytes)}). Fix: save it under ` +
            `${ASSET_POLICY.sourceDir}/, run \`pnpm optimize:assets\`, and ` +
            `render the generated .webp with AppImage (or a remote URL).`,
        );
      }
    }
  }

  if (failures.length > 0) {
    console.error(`check-assets: ${failures.length} unsuitable output image(s):`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log(
    `check-assets: OK — ${checkedImages} bundled/exported image(s) within ` +
      `${formatKb(maxBytes)}, no inline base64 over ${formatKb(maxBase64Bytes)} ` +
      `in ${checkedCodeFiles} code/bundle file(s).`,
  );
}

main().catch((error) => {
  console.error(`check-assets: ${error.message}`);
  process.exit(1);
});
