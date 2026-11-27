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

const scopeConstraints = (scopes) =>
  scopes.map((scope) => ({
    sourceTag: `scope:${scope}`,
    onlyDependOnLibsWithTags: [`scope:${scope}`, "scope:shared"],
  }));

export const depConstraints = [
  // Cross-service isolation: one scope never imports another.
  ...scopeConstraints(SERVICE_SCOPES),
  ...scopeConstraints(["fixture-a", "fixture-b"]),
  // Frontend placeholders (PL-001 replaces them with real projects).
  {
    sourceTag: "scope:frontend",
    onlyDependOnLibsWithTags: ["scope:frontend", "scope:shared"],
  },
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
