# UI UX Pro Max — before and after design

Mandatory twice (Zeyad, 2026-12-28), guidance only: project identity,
Stitch DESIGN.md, and Zeyad's floors (bundled local fonts, Lucide,
text-only toggle, one-language brand) win every conflict.

**Before**: from PRD/flows generate and save the proposed design system
(Master + overrides), feed it to Stitch with the assets:
`python3 <skill>/scripts/search.py "<product> <industry> <keywords>" --design-system --rtl --persist -p "<Project>" --output-dir "<root>"`
If this build rejects `--design-system --rtl` together, run generation
and RTL check separately and record it.

**After**: review Stitch screens + DESIGN.md against the proposed system
(contrast, touch, states, anti-patterns, RTL, responsive) with numbered
differences and accept/reject decisions; review again on device/emulator
screenshots before delivery.

Unslop checklist: no colored left card borders; delete surplus text; no
nested modals; plain copy; critique then delete more; badges for
exceptions only; no layout shift; whole row tappable; real-app patterns;
one unified skeleton.

**Install (pinned reference, not vendored, never global)**: clone
https://github.com/nextlevelbuilder/ui-ux-pro-max-skill into
`.agents/skills/ui-ux-pro-max-src`, checkout
`336a501bafa5d34c3d91f39b45d35636d410252b` (MIT, vetted 2026-12-28;
`<skill>` = `.claude/skills/ui-ux-pro-max` inside it). Never its `npx`
CLI installer (GitHub calls, reads `GITHUB_TOKEN`, deletes skill dirs).
