# Identity per project (mobile)

Same 8 presets as web (sahl/layl/ward/raml/bahr/zaytun/banafsaj/hajar).
`create-sahlkit --preset ward` rewrites `apps/mobile/src/lib/identity.json`
(primary/primaryDark/radius/spacing/font); Tailwind brand colors and icon
colors read it via `src/lib/identity.ts` — no raw brand hex in components.
Edit identity.json for a one-off brand. Full system: sahlkit-web docs/identity.md.
