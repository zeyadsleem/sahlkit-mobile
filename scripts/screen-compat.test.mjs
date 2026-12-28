/**
 * Screen-compatibility gate (docs/testing.md): automated checks that the
 * mobile UI holds up at 320/360/430px, in RTL (Arabic) and LTR (English),
 * and in light + dark themes — without an emulator.
 *
 * This is a static gate over the real sources (classNames, i18n, tokens),
 * not a screenshot test: it proves no fixed width can overflow the
 * narrowest phone, touch targets and text stay above their floors, every
 * light surface/text token has a dark counterpart, the token pairs the UI
 * actually renders meet WCAG AA contrast (4.5:1 normal text) in BOTH
 * themes, and the RTL/language wiring (forceRTL, restore-before-render,
 * restart note, ar/en key parity) is intact. Pixel-level proof still
 * needs a device — Maestro flows in .maestro/ cover that.
 *
 * Run: node --test scripts/screen-compat.test.mjs  (also part of pnpm test)
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

function tsxFiles(dir) {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) return tsxFiles(rel);
      return entry.name.endsWith(".tsx") ? [rel] : [];
    },
  );
}
const screenFiles = [
  ...tsxFiles("apps/mobile/app"),
  ...tsxFiles("apps/mobile/src"),
];
const sources = new Map(screenFiles.map((f) => [f, read(f)]));
const allSource = [...sources.values()].join("\n");

/** Every quoted string that looks like a NativeWind class list. */
function classStrings() {
  const out = [];
  for (const [file, src] of sources) {
    for (const match of src.matchAll(/"([^"\n]*)"|`([^`\n]*)`/g)) {
      const value = match[1] ?? match[2] ?? "";
      if (/\b(bg|text|border|flex|rounded|min-h|px|py)-/.test(value)) {
        out.push({ file, value });
      }
    }
  }
  return out;
}

const WIDTHS = [320, 360, 430];
const PAGE_PADDING = 32; // px-4 on both sides of every screen

test("widths 320/360/430: no fixed width can overflow the narrowest screen", () => {
  const narrowest = Math.min(...WIDTHS) - PAGE_PADDING; // 288
  for (const { file, value } of classStrings()) {
    for (const m of value.matchAll(/\b(?:min-)?w-\[(\d+)px\]/g)) {
      assert.ok(
        Number(m[1]) <= narrowest,
        `${file}: fixed width ${m[0]} exceeds ${narrowest}px content width at 320px`,
      );
    }
    for (const m of value.matchAll(/\bw-(\d+(?:\.\d+)?)\b/g)) {
      assert.ok(
        Number(m[1]) * 4 <= narrowest,
        `${file}: ${m[0]} (${Number(m[1]) * 4}px) exceeds ${narrowest}px at 320px`,
      );
    }
  }
});

test("widths 320/360/430: multi-column rows share space with flex-1, never fixed columns", () => {
  // The rows that could crush at 320px: 3 dashboard cards, 3 theme
  // buttons, 2 locale buttons, 2 auth modes, qty/price, discount/tax,
  // draft/send. Each child must be flex-1 so columns shrink evenly.
  const contracts = [
    ["apps/mobile/app/(tabs)/invoices.tsx", '<Card key={bucket.label} className="flex-1">'],
    ["apps/mobile/app/(tabs)/settings.tsx", 'testID={`theme-${m}`}'],
    ["apps/mobile/app/(tabs)/settings.tsx", 'testID={`locale-${l}`}'],
  ];
  for (const [file, needle] of contracts) {
    assert.ok(sources.get(file)?.includes(needle), `${file} missing ${needle}`);
  }
  const flexOneWrappers = (allSource.match(/className="flex-1"/g) ?? []).length;
  assert.ok(flexOneWrappers >= 6, `expected >=6 flex-1 row children, got ${flexOneWrappers}`);
  // Arithmetic proof at each width: 3 columns (gap-2) stay >= 72px,
  // 2 columns (gap-2) stay >= 120px — readable, tappable, no overflow.
  for (const width of WIDTHS) {
    const content = width - PAGE_PADDING;
    assert.ok((content - 16) / 3 >= 72, `3-col row too narrow at ${width}px`);
    assert.ok((content - 8) / 2 >= 120, `2-col row too narrow at ${width}px`);
  }
});

test("touch targets >= 44px and text >= 12px everywhere (floors only)", () => {
  const ui = sources.get("apps/mobile/src/components/ui.tsx");
  assert.match(ui, /min-h-\[44px\]/, "Button must keep its 44px floor");
  for (const { file, value } of classStrings()) {
    for (const m of value.matchAll(/\bmin-h-\[(\d+)px\]/g)) {
      assert.ok(Number(m[1]) >= 44, `${file}: min-h ${m[1]}px below 44px target`);
    }
    for (const m of value.matchAll(/\btext-\[(\d+)px\]/g)) {
      // Floor only: type sizes above it are the project DESIGN.md's call.
      assert.ok(Number(m[1]) >= 12, `${file}: text ${m[1]}px below 12px floor`);
    }
    if (/\bh-11\b/.test(value)) {
      assert.ok(
        /\bw-11\b/.test(value) || /\bmin-w-\[44px\]/.test(value),
        `${file}: h-11 icon button without 44px width: ${value}`,
      );
    }
  }
  // Inputs are 48px tall on every form screen.
  const inputs = (allSource.match(/min-h-\[48px\]/g) ?? []).length;
  assert.ok(inputs >= 5, `expected >=5 48px inputs, got ${inputs}`);
});

test("RTL/LTR: no physical direction utilities (logical layout only)", () => {
  for (const [file, src] of sources) {
    const physical = src.match(
      /\b(?:ml|mr|pl|pr|left|right|border-l|border-r|rounded-l|rounded-r|text-left|text-right)-[^\s"']*/g,
    );
    assert.equal(physical, null, `${file} uses physical direction: ${physical}`);
  }
});

// --- Contrast (WCAG AA, 4.5:1 for normal text) -------------------------
// Brand tokens are parsed from the real tailwind config; the neutral /
// amber / emerald / red scales are Tailwind's defaults (the app does not
// override them — if it ever does, update this map with the config).
// Brand tokens live in identity.json (per-project identity, docs/identity.md);
// tailwind.config.js reads them from there.
const tailwind = read("apps/mobile/tailwind.config.js");
const identity = JSON.parse(read("apps/mobile/src/lib/identity.json"));
const brand = identity.primary;
const brandDark = identity.primaryDark;
assert.ok(brand && brandDark, "brand tokens not found in identity.json");
assert.ok(tailwind.includes("identity.json"), "tailwind must read identity.json");

const PALETTE = {
  white: "#ffffff",
  "neutral-50": "#fafafa", "neutral-100": "#f5f5f5", "neutral-200": "#e5e5e5",
  "neutral-300": "#d4d4d4", "neutral-400": "#a3a3a3", "neutral-500": "#737373",
  "neutral-600": "#525252", "neutral-700": "#404040", "neutral-800": "#262626",
  "neutral-900": "#171717", "neutral-950": "#0a0a0a",
  "amber-50": "#fffbeb", "amber-100": "#fef3c7", "amber-900": "#78350f",
  "amber-950": "#451a03",
  "emerald-100": "#d1fae5", "emerald-300": "#6ee7b7", "emerald-700": "#047857",
  "emerald-900": "#064e3b",
  "red-100": "#fee2e2", "red-400": "#f87171", "red-600": "#dc2626",
  "red-900": "#7f1d1d",
  brand, "brand-dark": brandDark,
};

function luminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(PALETTE[a]), luminance(PALETTE[b])].sort(
    (x, y) => y - x,
  );
  return (hi + 0.05) / (lo + 0.05);
}

test("contrast: every rendered text/background token pair meets WCAG AA in light AND dark", () => {
  // [foreground, background, where] — pairs the screens actually render.
  const pairs = [
    // Light
    ["neutral-900", "white", "card/input text"],
    ["neutral-900", "neutral-50", "screen headings"],
    ["neutral-700", "white", "labels"],
    ["neutral-600", "white", "invoice lines"],
    ["neutral-500", "neutral-50", "secondary text on screen bg"],
    ["neutral-500", "white", "secondary text on card"],
    ["white", "brand", "primary button / selected client chip"],
    ["white", "red-600", "danger button"],
    ["brand", "neutral-50", "forgot-password link"],
    ["red-600", "neutral-50", "form errors"],
    ["red-600", "white", "form errors on card"],
    ["amber-900", "amber-50", "sync-stuck banner"],
    ["emerald-700", "neutral-50", "auth success notice"],
    ["neutral-800", "amber-100", "amber badge"],
    ["neutral-800", "emerald-100", "green badge"],
    ["neutral-800", "red-100", "red badge"],
    ["neutral-800", "neutral-200", "neutral badge"],
    // Dark (fully customized, not inverted)
    ["neutral-50", "neutral-950", "screen headings"],
    ["neutral-50", "neutral-900", "card/input text"],
    ["neutral-300", "neutral-900", "labels / invoice lines"],
    ["neutral-400", "neutral-950", "secondary text on screen bg"],
    ["neutral-400", "neutral-900", "secondary text on card"],
    ["neutral-950", "brand-dark", "primary button / selected chip (dark)"],
    ["brand-dark", "neutral-950", "forgot-password link (dark)"],
    ["red-400", "neutral-950", "form errors (dark)"],
    ["red-400", "neutral-900", "form errors on card (dark)"],
    ["amber-100", "amber-950", "sync-stuck banner (dark)"],
    ["emerald-300", "neutral-950", "auth success notice (dark)"],
    ["neutral-100", "amber-900", "amber badge (dark)"],
    ["neutral-100", "emerald-900", "green badge (dark)"],
    ["neutral-100", "red-900", "red badge (dark)"],
    ["neutral-100", "neutral-800", "neutral badge (dark)"],
  ];
  for (const [fg, bg, where] of pairs) {
    const ratio = contrast(fg, bg);
    assert.ok(
      ratio >= 4.5,
      `${where}: ${fg} on ${bg} is ${ratio.toFixed(2)}:1 (< 4.5:1 AA)`,
    );
  }
});

test("dark theme: light surface/text tokens always carry a dark counterpart", () => {
  for (const { file, value } of classStrings()) {
    if (/\bbg-white\b/.test(value)) {
      assert.match(value, /\bdark:bg-/, `${file}: bg-white without dark:bg- : ${value}`);
    }
    if (/\bbg-neutral-50\b/.test(value)) {
      assert.match(value, /\bdark:bg-/, `${file}: bg-neutral-50 without dark:bg- : ${value}`);
    }
    if (/\btext-neutral-(?:700|800|900)\b/.test(value)) {
      assert.match(value, /\bdark:text-/, `${file}: dark text token without dark:text- : ${value}`);
    }
    if (/\btext-red-600\b/.test(value)) {
      assert.match(value, /\bdark:text-red-400\b/, `${file}: red-600 error text fails AA on dark bg: ${value}`);
    }
    if (/\bbg-brand\b/.test(value)) {
      assert.match(value, /\bdark:bg-brand-dark\b/, `${file}: bg-brand without dark:bg-brand-dark: ${value}`);
    }
  }
  assert.match(tailwind, /darkMode:\s*"class"/, "NativeWind dark mode must stay class-based");
  const appJson = JSON.parse(read("apps/mobile/app.json"));
  assert.equal(appJson.expo.userInterfaceStyle, "automatic");
});

test("RTL/language: ar/en parity, forceRTL wiring, restore before first render", () => {
  const i18n = read("apps/mobile/src/lib/i18n.ts");
  const arBlock = i18n.slice(i18n.indexOf("const ar = {"), i18n.indexOf("const en"));
  const enBlock = i18n.slice(i18n.indexOf("const en"), i18n.indexOf("export function getLocale"));
  const keys = (block) =>
    new Set([...block.matchAll(/(\w+):\s*"/g)].map((m) => m[1]));
  const [arKeys, enKeys] = [keys(arBlock), keys(enBlock)];
  assert.ok(arKeys.size >= 80, `expected >=80 i18n keys, got ${arKeys.size}`);
  assert.deepEqual(
    [...arKeys].filter((k) => !enKeys.has(k)),
    [],
    "Arabic keys missing in English",
  );
  assert.deepEqual(
    [...enKeys].filter((k) => !arKeys.has(k)),
    [],
    "English keys missing in Arabic",
  );
  // Arabic is the default; English only when explicitly stored.
  assert.match(i18n, /settings\.get\("locale"\) === "en" \? "en" : "ar"/);
  assert.match(i18n, /I18nManager\.allowRTL\(true\)/);
  assert.match(i18n, /I18nManager\.forceRTL\(locale === "ar"\)/);
  // The restart requirement is user-visible in both languages.
  assert.match(arBlock, /restartNote: "[^"]*إعادة تشغيل[^"]*"/);
  assert.match(enBlock, /restartNote: "[^"]*restarting[^"]*"/);
  // Locale/theme restored before first render (module scope in _layout).
  const layout = read("apps/mobile/app/_layout.tsx");
  assert.ok(
    layout.indexOf("applyPersistedPreferences();") <
      layout.indexOf("export default function RootLayout"),
    "applyPersistedPreferences must run before RootLayout renders",
  );
  assert.match(i18n, /applyDirection\(getLocale\(\)\)/);
  assert.match(i18n, /colorScheme\.set\(getTheme\(\)\)/);
  // Language toggle is text-only (العربية / English), never an icon.
  const settings = sources.get("apps/mobile/app/(tabs)/settings.tsx");
  assert.match(settings, /label=\{l === "ar" \? "العربية" : "English"\}/);
});

test("bundled font: local files, no webfont, wired in app.json", () => {
  // Floor only: a local bundled family must exist and be wired. WHICH
  // family is the project DESIGN.md's decision (docs/stitch-workflow.md)
  // — the shipped Noto Kufi Arabic is a neutral default, not a law, so
  // this gate follows identity.font instead of naming a family.
  const fontsTs = read("apps/mobile/src/lib/fonts.ts");
  const requires = [...fontsTs.matchAll(/require\("([^"]+\.ttf)"\)/g)].map(
    (m) => m[1],
  );
  assert.ok(requires.length >= 1, "fonts.ts must bundle local TTF files");
  for (const req of requires) {
    const rel = path.normalize(path.join("apps/mobile/src/lib", req));
    assert.ok(existsSync(path.join(root, rel)), `missing bundled font ${rel}`);
  }
  assert.doesNotMatch(allSource, /fonts\.googleapis|@import\s+url\(http/);
  const appJson = read("apps/mobile/app.json");
  assert.match(appJson, /\.ttf/, "app.json must register the bundled font");
  assert.ok(identity.font, "identity.json must name the project font");
});

test("engine, not a look: no component catalog creeps back in", () => {
  // Zeyad, 2026-12-28: the in-template design system/catalog created
  // limits and ruined results. Shared components stay the few used
  // primitives; project components live in features and join the
  // template only via the promotion rule (docs/identity.md).
  const shared = readdirSync(path.join(root, "apps/mobile/src/components"));
  assert.ok(
    shared.length <= 6,
    `shared components grew to ${shared.length} (${shared}) — catalog creep`,
  );
  for (const banned of ["patterns", "gallery", "catalog", "storybook"]) {
    assert.ok(
      !existsSync(path.join(root, "apps/mobile/src/components", banned)),
      `components/${banned} must not exist in the template`,
    );
    assert.ok(
      !existsSync(path.join(root, "apps/mobile/src", banned)),
      `src/${banned} must not exist in the template`,
    );
  }
  // Identity tokens are the design surface, and radius actually drives
  // the primitives (it was a dead token before the restructure).
  assert.ok(identity.source, "identity.json must declare its source");
  assert.equal(typeof identity.radiusCard, "number");
  assert.equal(typeof identity.radiusControl, "number");
  const ui = sources.get("apps/mobile/src/components/ui.tsx");
  assert.match(ui, /identity\.radiusCard/);
  assert.match(ui, /identity\.radiusControl/);
});

test("every screen exposes a stable testID root for Maestro", () => {
  for (const id of [
    "screen-bookings", "screen-new-booking", "screen-invoices",
    "screen-settings", "screen-notifications",
    "tab-bookings", "tab-new-booking", "tab-invoices", "tab-settings",
  ]) {
    assert.ok(allSource.includes(`"${id}"`), `missing testID ${id}`);
  }
});
