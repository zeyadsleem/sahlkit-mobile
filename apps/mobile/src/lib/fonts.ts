import { useFonts } from "expo-font";

/**
 * Bundled Arabic font — neutral default (Noto Kufi Arabic, OFL — see
 * assets/fonts/LICENSE), not a template law: if a project's Stitch
 * DESIGN.md names another family, bundle its TTFs here and in app.json
 * (docs/stitch-workflow.md). Local files only: no webfont, no network
 * fetch, no layout shift. ~180KB per weight, 4 weights.
 * AppText (components/ui) picks the family by weight class.
 */
export const FONT_FAMILY = {
  regular: "NotoKufiArabic",
  medium: "NotoKufiArabic-Medium",
  semibold: "NotoKufiArabic-SemiBold",
  bold: "NotoKufiArabic-Bold",
} as const;

export function useAppFonts(): { loaded: boolean; error: Error | null } {
  const [loaded, error] = useFonts({
    [FONT_FAMILY.regular]: require("../../assets/fonts/NotoKufiArabic-Regular.ttf"),
    [FONT_FAMILY.medium]: require("../../assets/fonts/NotoKufiArabic-Medium.ttf"),
    [FONT_FAMILY.semibold]: require("../../assets/fonts/NotoKufiArabic-SemiBold.ttf"),
    [FONT_FAMILY.bold]: require("../../assets/fonts/NotoKufiArabic-Bold.ttf"),
  });
  return { loaded, error };
}

/** Family for a NativeWind className, by its font-weight utility. */
export function fontFamilyForClass(className?: string): string {
  if (!className) return FONT_FAMILY.regular;
  if (/\bfont-bold\b/.test(className)) return FONT_FAMILY.bold;
  if (/\bfont-semibold\b/.test(className)) return FONT_FAMILY.semibold;
  if (/\bfont-medium\b/.test(className)) return FONT_FAMILY.medium;
  return FONT_FAMILY.regular;
}
