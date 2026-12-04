// Single source of truth for Nx module-boundary rules (design.md, Nx tags).
// Used by the root eslint.config.mjs and by the failing-import fixture test.
import nx from "@nx/eslint-plugin";

/** A project tagged scope:<x> may only depend on the same scope or on scope:shared. */
const SERVICE_SCOPES = [
  "api-gateway",
  "organization",
  "donation",
  "matching",
  "reservation",
  "fulfillment",
  "notification",
  "impact",
  "ai-intelligence",
];

/**
 * Frontend feature names (structure.md, libs/frontend/features). Add a name here
 * when the frontend-feature generator creates a new feature library.
 */
export const FRONTEND_FEATURES = [
  "donor",
  "ngo",
  "delivery",
  "admin",
  "donations",
  "marketplace",
  "reservations",
  "fulfillment",
  "impact",
];

const scopeConstraints = (scopes) =>
  scopes.map((scope) => ({
    sourceTag: `scope:${scope}`,
    onlyDependOnLibsWithTags: [`scope:${scope}`, "scope:shared"],
  }));

export const depConstraints = [
  // Cross-service isolation: one scope never imports another.
  ...scopeConstraints(SERVICE_SCOPES),
  ...scopeConstraints(["fixture-a", "fixture-b"]),
  // Frontend: no reach into libs/backend/common or libs/contracts (scope:shared).
  {
    sourceTag: "scope:frontend",
    onlyDependOnLibsWithTags: ["scope:frontend"],
  },
  // Frontend layering: shared -> core -> feature -> app. Each layer may depend
  // on itself and lower layers only. Mobile and desktop apps carry no layer tag.
  { sourceTag: "layer:shared", onlyDependOnLibsWithTags: ["layer:shared"] },
  {
    sourceTag: "layer:core",
    onlyDependOnLibsWithTags: ["layer:shared", "layer:core"],
  },
  {
    sourceTag: "layer:feature",
    onlyDependOnLibsWithTags: ["layer:shared", "layer:core", "layer:feature"],
  },
  {
    sourceTag: "layer:app",
    onlyDependOnLibsWithTags: [
      "layer:shared",
      "layer:core",
      "layer:feature",
      "layer:app",
    ],
  },
  // Feature isolation: feature:<name> must not depend on another feature:<name>.
  ...FRONTEND_FEATURES.map((name) => ({
    sourceTag: `feature:${name}`,
    notDependOnLibsWithTags: FRONTEND_FEATURES.filter(
      (other) => other !== name,
    ).map((other) => `feature:${other}`),
  })),
  // Layering by type.
  { sourceTag: "type:lib", onlyDependOnLibsWithTags: ["type:lib"] },
  { sourceTag: "type:service", onlyDependOnLibsWithTags: ["type:lib"] },
  { sourceTag: "type:app", onlyDependOnLibsWithTags: ["type:lib"] },
];

export const boundaryRules = {
  "@nx/enforce-module-boundaries": [
    "error",
    {
      enforceBuildableLibDependency: true,
      allow: [],
      depConstraints,
    },
  ],
};

export const boundaryConfig = [
  ...nx.configs["flat/base"],
  ...nx.configs["flat/typescript"],
  {
    files: ["**/*.ts", "**/*.tsx", "**/*.js", "**/*.mjs"],
    rules: boundaryRules,
  },
];
