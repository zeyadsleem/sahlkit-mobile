/**
 * Architecture layer check (CI gate: pnpm check:arch).
 *
 * Backend onion: domain (pure) <- services <- infra/adapters.
 * Frontend: pages (app/) compose features; features use components/lib;
 * components and lib never import features or pages.
 * Bundle guard: effect is server-services only — never in the mobile
 * bundle or in @sahlkit/sync-core (which ships to the device).
 */
module.exports = {
  forbidden: [
    {
      name: "domain-is-pure",
      severity: "error",
      comment: "domain imports nobody: no services/infra/adapters/frameworks",
      from: { path: "^apps/api/src/domain/" },
      to: {
        path: "^(apps/api/src/(services|infra|adapters)/|node_modules/(hono|better-auth|effect|drizzle-orm)/)",
      },
    },
    {
      name: "services-no-infra-adapters",
      severity: "error",
      comment: "services depend on domain ports, not infra/adapters",
      from: { path: "^apps/api/src/services/" },
      to: { path: "^apps/api/src/(infra|adapters)/" },
    },
    {
      name: "infra-no-adapters-services",
      severity: "error",
      from: { path: "^apps/api/src/infra/" },
      to: { path: "^apps/api/src/(adapters|services)/" },
    },
    {
      name: "features-no-pages",
      severity: "error",
      comment: "features never import pages (app/)",
      from: { path: "^apps/mobile/src/features/" },
      to: { path: "^apps/mobile/app/" },
    },
    {
      name: "ui-lib-no-features-pages",
      severity: "error",
      comment: "shared components/lib never import features or pages",
      from: { path: "^apps/mobile/src/(components|lib)/" },
      to: { path: "^apps/mobile/(src/features|app)/" },
    },
    {
      name: "effect-server-only",
      severity: "error",
      comment: "Effect TS is server-services only; keep the mobile bundle lean",
      from: { path: "^(apps/mobile/|packages/sync-core/|packages/contract/|packages/core/)" },
      to: { path: "^node_modules/effect/" },
    },
    {
      name: "sync-core-no-ui",
      severity: "error",
      comment: "sync-core is platform-agnostic: no react/react-native/expo",
      from: { path: "^packages/sync-core/src/" },
      to: { path: "^node_modules/(react|react-native|expo|nativewind)/" },
    },
    {
      name: "core-is-pure",
      severity: "error",
      comment: "@sahlkit/core is pure helpers: no apps, no frameworks, no effect",
      from: { path: "^packages/core/src/" },
      to: {
        path: "^(apps/|packages/(contract|sync-core)/|node_modules/(react|react-native|expo|hono|better-auth|effect|drizzle-orm)/)",
      },
    },
    {
      name: "contract-no-implementation",
      severity: "error",
      comment: "contract is types+schemas only",
      from: { path: "^packages/contract/src/" },
      to: { path: "^(apps/|packages/sync-core/)" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.arch.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
    },
  },
};
