# Stitch workflow (short)

1. PRD + user flows per role; existing app: live build as reference.
   Generate assets/icon generously first, mobile and desktop separately.
2. UI UX Pro Max before design: proposed system with `--rtl`, saved
   (docs/ui-ux-pro-max.md), fed to Stitch with the inputs.
3. Stitch: all screens/states, light+dark, Arabic RTL + English LTR,
   text-only language toggle, brand name in one language.
4. Copy DESIGN.md verbatim into the repo; exported code/screens are the
   implementation base (MCP pull in batches of 16).
5. UI UX Pro Max after design + unslop checklist (docs/ui-ux-pro-max.md);
   record numbered differences and accept/reject decisions. DESIGN.md
   and Zeyad's floors win every conflict.
6. `pnpm stitch:translate <DESIGN.md>` → `apps/mobile/src/lib/identity.json`
   + unrecognized-items report. Implement, screenshot on device/emulator
   (320/360/430, ar/en, light/dark). No cutover without Zeyad's phone
   approval. Template = engine, not a look.
