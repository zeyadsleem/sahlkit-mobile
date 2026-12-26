# Image assets — auto-optimized, output-gated

The pipeline never rejects a big source image. It makes the image
suitable automatically (resize + WebP compression), and the gate fails
only if the **output** that would ship is still unsuitable. Policy
constants live in `scripts/assets.config.mjs`; behavior is locked by
`scripts/assets.test.mjs` (run by `pnpm test`).

## Bundled images (in the app binary)

1. Drop the original — any size, png/jpg/webp/avif — into
   `apps/mobile/assets-src/images/` (subfolders are preserved;
   `hero@3x.png` and `hero.png` are treated as the same image).
   Originals are never modified or deleted, and the app never imports
   from `assets-src/`.
2. `pnpm optimize:assets` (sharp, root devDependency) writes WebP
   variants to `apps/mobile/assets/images/`:
   `hero.png` → `hero-400.webp`, `hero-800.webp`, `hero-1200.webp`.
   - Widths 400/800/1200px, never upscaled. 1200 covers a full-width
     hero on a ~400dp phone at 3x; 800/400 cover cards and thumbnails.
   - Each variant encodes at WebP quality 80, stepping down
     (72/64/56/48) and then shrinking in width until it fits the
     **200KB ceiling** — so even a noisy 10MB PNG comes out suitable.
   - EXIF orientation is applied, metadata is stripped.
   - Idempotent: up-to-date variants are skipped; re-encoding the same
     source produces identical bytes. Generated variants are committed.
3. Render with `AppImage` (`apps/mobile/src/components/app-image.tsx`),
   the only image component in the template — never RN `Image` directly:

   ```tsx
   import { AppImage } from "@/components/app-image";

   <AppImage
     source={require("../../assets/images/hero-800.webp")}
     aspectRatio={4 / 3}
     accessibilityLabel="…"
   />
   ```

   `aspectRatio` (or exact `width`+`height`) is required by the types,
   so space is reserved before load and lists never jump.

Automation: lefthook pre-commit runs the optimizer when
`assets-src/**` changes and stages the generated variants; CI runs
`pnpm optimize:assets` before `expo export`. A large image is fixed in
both places, not refused.

## Remote images (API/CDN URLs)

Use `AppImage` with `variants` — the React Native equivalent of
`srcset`. expo-image picks the source that best fits the container size
and screen scale; give `width`/`height` for every variant:

```tsx
<AppImage
  variants={[
    { uri: `${url}?w=400`, width: 400, height: 300 },
    { uri: `${url}?w=800`, width: 800, height: 600 },
    { uri: `${url}?w=1200`, width: 1200, height: 900 },
  ]}
  aspectRatio={4 / 3}
  recyclingKey={item.id} // FlashList rows: no previous-row flash
  placeholder={item.blurhash} // if the API provides one
/>
```

`AppImage` fixes the sane defaults: `cachePolicy="memory-disk"`
(expo-image disk cache survives restarts), `contentFit="cover"`,
200ms cross-fade transition, downscaling to the container. If URLs are
signed/expiring, pass a stable `cacheKey` per variant so the cache
still hits. Ask the API/CDN for sized variants (`?w=`) instead of
downloading originals — the client cannot shrink bytes already sent.

expo-image needs no config plugin for this setup; its plugin only
toggles iOS AVIF decoding (`disableLibdav1d`). Add it to `app.json`
only if a future native dependency conflicts with libdav1d.

## The gate: `pnpm check:assets` (output only)

Runs in CI after optimization and again after `expo export`, and in
lefthook pre-push. It never looks at `assets-src/` originals. It fails
only on unsuitable output, with the fix in the message:

| Check | Limit | Why |
|---|---|---|
| Bundled image in `apps/mobile/assets/**` | 200KB | Catches files dropped into `assets/` bypassing the optimizer |
| Exported image in `apps/mobile/dist/**` (magic-byte sniffed, Metro names may lack extensions) | 200KB | What actually ships, not what we meant to ship |
| Inline `data:image/...;base64,` in app code or exported JS | 8KB decoded | Base64 inflates ~33%, blocks caching, bloats the JS bundle |
| Icon/splash PNG (`icon*`, `adaptive-icon*`, `splash*`, `favicon*`) | 2MB | Exempt from 200KB (see below), still capped against mistakes |

## Icon & splash exception

Store icons must be PNG at store dimensions (1024×1024; splash per
platform, adaptive-icon foreground/background layers) — WebP is not
accepted there, and a detailed 1024px PNG legitimately exceeds 200KB.
Keep them directly in `apps/mobile/assets/` (referenced from
`app.json`), out of `assets-src/images/`, and compress them losslessly
(e.g. `sharp`/`oxipng`) if they approach the 2MB cap. This template
ships no icon yet; adding one needs no pipeline change.

## Fonts and other assets

Fonts stay in `apps/mobile/assets/fonts/` (bundled Noto Kufi Arabic via
the expo-font plugin) and are untouched by this pipeline. SVG icons are
Lucide components, not image files.
