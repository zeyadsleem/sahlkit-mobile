/**
 * Shared image-asset policy (docs/assets.md).
 *
 * Principle: the pipeline never rejects a big SOURCE image. It makes the
 * image suitable automatically (resize + WebP + quality step-down), and
 * the gate (scripts/check-assets.mjs) only fails on OUTPUT that is still
 * unsuitable after optimization — e.g. a file dropped straight into
 * assets/ bypassing the optimizer, or a huge inline base64 image.
 */
export const ASSET_POLICY = {
  /** Source images live here (any size/format); never imported by the app. */
  sourceDir: "apps/mobile/assets-src/images",
  /** Optimized variants land here; this is what the app imports. */
  outputDir: "apps/mobile/assets/images",
  /** Bundled assets the gate scans (fonts are not images and are ignored). */
  bundledDir: "apps/mobile/assets",
  codeDirs: ["apps/mobile/app", "apps/mobile/src"],
  distDir: "apps/mobile/dist",
  /**
   * Variant widths in px. 1200 covers a full-width hero on a ~400dp phone
   * at 3x; 800/400 cover cards/thumbnails. Never upscales.
   */
  variantWidths: [400, 800, 1200],
  /** WebP quality ladder: start here, step down until the file fits. */
  qualitySteps: [80, 72, 64, 56, 48],
  /** Hard ceiling for one optimized/bundled image. */
  maxImageBytes: 200 * 1024,
  /** Inline `data:image/...;base64,` payloads above this bloat the JS bundle. */
  maxInlineBase64Bytes: 8 * 1024,
  /**
   * Store icon/splash must stay PNG at store dimensions (1024x1024 icon,
   * splash per platform), so they are exempt from the 200KB ceiling but
   * still capped — a multi-MB icon is a mistake, not a requirement.
   */
  maxIconSplashBytes: 2 * 1024 * 1024,
  iconSplashPattern: /(^|\/)(icon|adaptive-icon|splash|favicon)[^/]*$/i,
  sourceExtensions: [".png", ".jpg", ".jpeg", ".webp", ".avif"],
  imageExtensions: [".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif"],
};

export function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)}KB`;
}
