# Stitch workflow — from design to reality (mobile)

Zeyad, 2026-12-28: the template is an engine, not a look. Design
authority is each project's Stitch design; the template provides the
engineering, the translator, and floor gates. Same pipeline as
sahlkit-web (its docs/stitch-workflow.md), mobile edition.

## Before Stitch

Give Stitch the product, not a blank page: PRD, user flows per role,
the live working app/site as reference for existing projects, and
generously generated project assets/icon first (separate mobile crops).
Generate every screen in Arabic RTL + English LTR, dark + light, and
every state (loading/empty/error/no-results/conflict/success). The
language toggle is text-only (العربية / English), never an icon.

UI UX Pro Max runs before AND after design (Zeyad, 2026-12-28):
generate the proposed design system (`--design-system --rtl
--persist`, Master + overrides) from the PRD/flows and feed it to
Stitch, then critically review the Stitch screens/DESIGN.md and the
implemented screenshots against it and the skill checklist, recording
accept/reject decisions. Full method and conflict rules:
docs/ui-ux-pro-max.md.

## The pipeline

1. **Pull**: export for agent through the Stitch MCP server
   (`https://stitch.googleapis.com/mcp`, key in the secure vault only —
   never in the repo or chat), in batches of **16 screens**. Save each
   screen's exported code verbatim plus `DESIGN.md` in the project repo
   (e.g. `docs/design/stitch-export/`) before editing anything.
2. **Translate tokens**: `pnpm stitch:translate <DESIGN.md>` regenerates
   `apps/mobile/src/lib/identity.json` whole — colors light+dark,
   fonts, type scale, radius, spacing — and writes
   `docs/design/stitch-tokens.json` naming extracted tokens, fallbacks
   to the neutral default, and anything unrecognized. If the design
   names a new font family, bundle its TTFs locally and register them
   in `src/lib/fonts.ts` + `app.json`.
3. **Extract project components**: repeated patterns in the exported
   screens become the project's own components under
   `src/features/*/components`, in the design's composition — not
   squeezed into a template catalog. Interactive behavior uses ready
   libraries; data/text go through the engine (TanStack Query, oRPC,
   i18n ar/en). Shared template primitives stay the few in
   `src/components`.
4. **Visual gate**: screenshot the implementation on a device/emulator
   (Maestro flows in `.maestro/`) beside the Stitch screen at the same
   size, theme, and language (320/360/430 widths, ar/en, dark/light);
   list differences in numbers and named elements, fix, re-shoot.
   Above it, only the template floors apply (docs/identity.md): touch
   ≥44px, contrast AA, RTL logical, i18n complete, text ≥12px,
   loading/empty/error present. Font, radius, type sizes, and
   composition are the `DESIGN.md`'s decisions.
5. **Figma is optional**: Stitch's Figma export is copy/paste per frame
   and needs cleanup — an extra translation layer that loses fidelity.
   Use it only when hand-editing the design before implementation is
   actually needed. The main route is exported code via MCP, closest
   to reality.
6. **Promotion rule**: a component enters the template only after
   succeeding in a real project and Zeyad approving it on his phone.
   Until then it lives in its project.
