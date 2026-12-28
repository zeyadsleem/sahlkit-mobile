#!/usr/bin/env node
// Plain Node script, checked by scripts/stitch-translate.test.mjs.
/**
 * Stitch DESIGN.md → mobile identity tokens translator (Zeyad, 2026-12-28).
 *
 * The template is an engine, not a look: design authority is each
 * project's Stitch DESIGN.md. This is the mobile half of the connector —
 * screens are pulled through the Stitch MCP (batches of 16, see
 * docs/stitch-workflow.md), this turns the design system into the
 * project's apps/mobile/src/lib/identity.json tokens, whole (colors
 * light+dark, fonts, type scale, radius, spacing), never colors-only.
 *
 * Usage:
 *   node scripts/stitch-translate.mjs <path/to/DESIGN.md>
 *     [--out apps/mobile/src/lib/identity.json]
 *     [--report docs/design/stitch-tokens.json] [--dry-run]
 *
 * The JSON report lists every extracted token, every fallback to the
 * neutral default, and everything the parser did not recognize, so a
 * silent loss is impossible: unrecognized items are named, not dropped.
 * Font families are reported with the local font files to bundle —
 * fonts stay local TTFs, never a network webfont.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** Extract ```yaml fenced blocks and parse the small subset Stitch emits:
 *  nested maps by indentation, scalar values (quoted or bare). */
export function parseYamlBlocks(markdown) {
  const blocks = [];
  const unrecognized = [];
  for (const match of markdown.matchAll(/```ya?ml\n([\s\S]*?)```/g)) {
    const root = {};
    const stack = [{ indent: -1, node: root }];
    for (const rawLine of match[1].split("\n")) {
      if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;
      const indent = rawLine.length - rawLine.trimStart().length;
      const line = rawLine.trim();
      const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (!kv) {
        unrecognized.push(`yaml line: ${line}`);
        continue;
      }
      const [, key, rawValue] = kv;
      while (stack.length > 1 && indent <= stack[stack.length - 1].indent)
        stack.pop();
      const parent = stack[stack.length - 1].node;
      if (rawValue === "") {
        parent[key] = {};
        stack.push({ indent, node: parent[key] });
      } else {
        parent[key] = rawValue.replace(/^["']|["']$/g, "");
      }
    }
    blocks.push(root);
  }
  return { blocks, unrecognized };
}

const KNOWN_SECTIONS = new Set([
  "colors",
  "typography",
  "spacing",
  "rounded",
  "name",
  "description",
]);

/** Parse a Stitch DESIGN.md into design tokens + an unrecognized list. */
export function parseDesignMd(markdown) {
  const { blocks, unrecognized } = parseYamlBlocks(markdown);
  const tokens = {
    colors: { shared: {}, light: {}, dark: {} },
    typography: {},
    spacing: {},
    rounded: {},
  };
  for (const block of blocks) {
    for (const [section, value] of Object.entries(block)) {
      if (!KNOWN_SECTIONS.has(section)) {
        unrecognized.push(`section: ${section}`);
        continue;
      }
      if (section === "colors" && value && typeof value === "object") {
        for (const [name, v] of Object.entries(value)) {
          if ((name === "light" || name === "dark") && v && typeof v === "object") {
            Object.assign(tokens.colors[name], v);
          } else if (typeof v === "string") {
            tokens.colors.shared[name] = v;
          } else {
            unrecognized.push(`colors.${name}`);
          }
        }
      } else if (["typography", "spacing", "rounded"].includes(section)) {
        Object.assign(tokens[section], value);
      }
    }
  }
  for (const heading of markdown.matchAll(/^##\s+(.+)$/gm)) {
    const name = heading[1].trim();
    if (
      !/overview|colors|typography|layout|spacing|elevation|depth|shapes|motion|voice|components|do/i.test(
        name,
      )
    )
      unrecognized.push(`prose section: ${name}`);
  }
  return { tokens, unrecognized };
}

/** Neutral starting point only — a project's DESIGN.md replaces it whole.
 *  It is a fallback for tokens a design does not name, never a law. */
export const NEUTRAL_DEFAULTS = {
  primary: "#0f766e",
  primaryDark: "#2dd4bf",
  radius: 16,
  spacing: 4,
  font: "NotoKufiArabic",
};

/** "16px" / "1rem" / "16" → 16 (React Native points). Null if unparsable. */
export function toPoints(value) {
  if (value == null) return null;
  const m = String(value).trim().match(/^([\d.]+)(px|rem|pt)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === "rem" ? Math.round(n * 16) : n;
}

const cleanFont = (f) => (f ? String(f).replace(/^["']|["']$/g, "").trim() : null);

/** Translate parsed tokens into the mobile identity.json object. */
export function translateToIdentity({ tokens }, sourceName = "DESIGN.md") {
  const { colors, typography, spacing, rounded } = tokens;
  const fallbacks = [];
  const pick = (label, value, fallback) => {
    if (value == null || value === "") {
      fallbacks.push(`${label}: design does not name it, neutral default kept`);
      return fallback;
    }
    return value;
  };

  const primary = pick(
    "primary",
    colors.light.primary ?? colors.shared.primary,
    NEUTRAL_DEFAULTS.primary,
  );
  const primaryDark = pick(
    "primaryDark",
    colors.dark.primary ?? colors.shared["primary-dark"],
    NEUTRAL_DEFAULTS.primaryDark,
  );

  const radius = pick(
    "radius",
    toPoints(rounded.DEFAULT ?? rounded.md),
    NEUTRAL_DEFAULTS.radius,
  );
  const radiusCard = toPoints(rounded.lg ?? rounded.xl) ?? radius;
  const radiusControl = toPoints(rounded.sm ?? rounded.md) ?? radius;

  const spacingScale = {};
  for (const [k, v] of Object.entries(spacing)) {
    const pts = toPoints(v);
    if (pts != null) spacingScale[k] = pts;
  }
  const spacingBase = pick(
    "spacing",
    spacingScale.base ?? spacingScale.unit ?? spacingScale.md,
    NEUTRAL_DEFAULTS.spacing,
  );

  const displayFont = cleanFont(
    typography["display-lg"]?.fontFamily ?? typography["headline-lg"]?.fontFamily,
  );
  const bodyFont = cleanFont(
    typography["body-md"]?.fontFamily ?? typography["body-lg"]?.fontFamily,
  );
  const monoFont = cleanFont(
    Object.entries(typography).find(([k]) => k.startsWith("mono"))?.[1]?.fontFamily,
  );
  const font = pick("font", bodyFont ?? displayFont, NEUTRAL_DEFAULTS.font);
  const fonts = [
    ...new Set(
      Object.values(typography)
        .map((t) => cleanFont(t?.fontFamily))
        .filter(Boolean),
    ),
  ];

  const identity = {
    source: `stitch:${sourceName}`,
    primary,
    primaryDark,
    colors,
    radius,
    radiusCard,
    radiusControl,
    rounded,
    spacing: spacingBase,
    spacingScale,
    font,
    fonts: { display: displayFont, body: bodyFont, mono: monoFont },
    typography,
  };
  return {
    identity,
    report: {
      source: sourceName,
      fonts: fonts.map((family) => ({
        family,
        bundle:
          "local TTF files under apps/mobile/assets/fonts/ + expo-font " +
          "registration in src/lib/fonts.ts and app.json (never a webfont)",
      })),
      fallbacks,
      counts: {
        colorsShared: Object.keys(colors.shared).length,
        colorsLight: Object.keys(colors.light).length,
        colorsDark: Object.keys(colors.dark).length,
        typographyRoles: Object.keys(typography).length,
        spacing: Object.keys(spacing).length,
        rounded: Object.keys(rounded).length,
      },
      tokens,
    },
  };
}

export function translateDesignMd(markdown, sourceName = "DESIGN.md") {
  const parsed = parseDesignMd(markdown);
  const { identity, report } = translateToIdentity(parsed, sourceName);
  return { identity, report: { ...report, unrecognized: parsed.unrecognized } };
}

const isMain =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const args = process.argv.slice(2);
  const input = args.find((a) => !a.startsWith("--"));
  const opt = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };
  if (!input) {
    console.error(
      "usage: node scripts/stitch-translate.mjs <DESIGN.md> " +
        "[--out apps/mobile/src/lib/identity.json] " +
        "[--report docs/design/stitch-tokens.json] [--dry-run]",
    );
    process.exit(2);
  }
  const { identity, report } = translateDesignMd(
    readFileSync(input, "utf8"),
    input,
  );
  if (args.includes("--dry-run")) {
    console.log(JSON.stringify(identity, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } else {
    const out = opt("--out", "apps/mobile/src/lib/identity.json");
    const reportPath = opt("--report", "docs/design/stitch-tokens.json");
    mkdirSync(dirname(out), { recursive: true });
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(out, JSON.stringify(identity, null, "\t") + "\n");
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    console.log(
      `stitch-translate: ${JSON.stringify(report.counts)} ` +
        `fonts=${report.fonts.map((f) => f.family).join(", ")} ` +
        `fallbacks=${report.fallbacks.length} ` +
        `unrecognized=${report.unrecognized.length} -> ${out} + ${reportPath}`,
    );
    if (report.fallbacks.length)
      console.log(`fallbacks (named): ${report.fallbacks.join("; ")}`);
    if (report.unrecognized.length)
      console.log(
        `unrecognized (named, not dropped): ${report.unrecognized.join("; ")}`,
      );
  }
}
