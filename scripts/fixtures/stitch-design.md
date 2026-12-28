# Fixture project design (deliberately unlike the template default)

Indigo brand, Tajawal, tight 4px corners, 6pt spacing base — if the
translator output still looks like the neutral default, it is imposing
the template's look instead of following the project's design.

```yaml
name: fixture-indigo
colors:
  light:
    primary: "#4338ca"
    on-primary: "#ffffff"
    background: "#f5f5ff"
    on-background: "#1e1b4b"
  dark:
    primary: "#a5b4fc"
    on-primary: "#1e1b4b"
    background: "#0f0e2a"
    on-background: "#e0e7ff"
  error: "#dc2626"
typography:
  display-lg:
    fontFamily: Tajawal
    fontSize: 34px
    lineHeight: 44px
    fontWeight: "800"
  body-md:
    fontFamily: Tajawal
    fontSize: 15px
    lineHeight: 26px
    fontWeight: "400"
  label-sm:
    fontFamily: Tajawal
    fontSize: 12px
    lineHeight: 16px
    fontWeight: "700"
spacing:
  base: 6px
  sm: 6px
  md: 12px
  lg: 24px
rounded:
  DEFAULT: 4px
  sm: 2px
  md: 4px
  lg: 6px
  full: 9999px
shadows:
  card: "0 2px 8px rgba(0,0,0,0.12)"
```

## Colors

Indigo everywhere; dark primary is a light indigo, not an inversion.
