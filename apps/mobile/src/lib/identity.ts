import identityJson from "./identity.json";

/**
 * Per-project identity tokens (docs/identity.md).
 *
 * The template is an engine, not a look (Zeyad, 2026-12-28): design
 * authority is the project's Stitch DESIGN.md, and
 * `pnpm stitch:translate <DESIGN.md>` regenerates identity.json from it
 * whole (colors light+dark, fonts, type, radius, spacing). The shipped
 * values are a neutral starting point, and the 8 presets are optional
 * examples — neither is a law. Components read tokens from here, never
 * raw brand colors or hardcoded radius.
 */
export interface Identity {
  /** "default-neutral", an optional preset name, or "stitch:<DESIGN.md>". */
  source: string;
  preset?: string;
  primary: string;
  primaryDark: string;
  colors: {
    shared: Record<string, string>;
    light: Record<string, string>;
    dark: Record<string, string>;
  };
  radius: number;
  radiusCard: number;
  radiusControl: number;
  rounded: Record<string, string>;
  spacing: number;
  spacingScale: Record<string, number>;
  font: string;
  fonts: { display: string | null; body: string | null; mono: string | null };
  typography: Record<string, Record<string, string>>;
}

export const identity = identityJson as Identity;
