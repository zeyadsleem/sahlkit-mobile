# Identity — the template is an engine, not a look (mobile)

Zeyad, 2026-12-28: putting a design system and a component catalog
inside the template created limits and ruined results. So design
authority moved out of the template: **each project's Stitch design
(`DESIGN.md` + exported screens) is the look; this template provides
the engine** (local-first outbox, auth/RBAC, oRPC, concurrency,
i18n/RTL, asset pipeline), the translator, and floor gates only.
Same principle as sahlkit-web, executed here separately.

## Where identity lives

`apps/mobile/src/lib/identity.json`, read via `src/lib/identity.ts`;
Tailwind brand colors (`tailwind.config.js`) and icon colors read it —
no raw brand hex, no hardcoded radius in components (`Card`/`Button`
take `identity.radiusCard` / `identity.radiusControl`).

The shipped values are a **neutral starting point**
(`"source": "default-neutral"`), replaceable whole by a project's
design. The 8 presets (sahl/layl/ward/raml/bahr/zaytun/banafsaj/hajar,
`create-sahlkit --preset ward`) are **optional examples**, not a law —
a preset is just one pre-filled identity.json.

## From a Stitch design to tokens

```bash
pnpm stitch:translate path/to/DESIGN.md
# → apps/mobile/src/lib/identity.json (colors light+dark, fonts, type
#   scale, radius, spacing — whole, never colors-only)
# → docs/design/stitch-tokens.json (extracted tokens, fallbacks to the
#   neutral default, and everything unrecognized, named not dropped)
```

Full pipeline (pull → translate → extract project components → visual
gate on device/emulator, Figma optional): [stitch-workflow.md](stitch-workflow.md).

If the design names a different font family, bundle its TTFs locally
under `apps/mobile/assets/fonts/` and register them in
`src/lib/fonts.ts` + `app.json` — the translator report names the
family; fonts never come from a network webfont.

## Floors the template keeps (and ceilings it dropped)

Kept, enforced by `scripts/screen-compat.test.mjs`: touch targets
≥44px, text ≥12px, WCAG AA contrast in light AND dark, dark
counterpart for every light surface/text token, logical RTL layout
only, ar/en key parity with text-only language toggle, no fixed width
overflowing 320px, loading/empty/error states.

Dropped as template law: a specific font family, brand colors, radius
scale, and type sizes. Those are the project `DESIGN.md`'s decisions;
the gates check the floors against whatever identity the project
brings.

## Promotion rule

Shared components are only the few used primitives
(`src/components/ui.tsx`, `error-view.tsx`, `app-image.tsx`); project
components live in `src/features/*/components`. A component joins the
template only after succeeding in a real project **and** Zeyad
approving it on his phone. Until then it lives in its project. A gate
in screen-compat fails if a catalog/patterns/gallery creeps back in.
