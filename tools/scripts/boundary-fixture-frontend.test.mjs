// PL-001 task 4.3 (Requirements 2.9, 2.10): every frontend boundary fixture violation fails lint
// with the expected rule and every compliant counterpart passes.
// Run with: node --test tools/scripts/boundary-fixture-frontend.test.mjs  (or `pnpm test:boundaries`)
//
// Lint-rule fixtures carry a `// @lint-as <virtual path>` header and are linted with
// ESLint lintText at that path, so the path-scoped restriction blocks apply to them.
// Graph fixtures (frontend-scope, frontend-layer-order, frontend-feature-isolation) are
// linted as real files so @nx/enforce-module-boundaries sees their project and tags.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { ESLint } from "eslint";
import { boundaryConfig } from "../eslint/boundaries.mjs";
import { frontendConfig } from "../eslint/frontend.mjs";

const require = createRequire(import.meta.url);
const nxPkgPath = require.resolve("nx/package.json");
const nxBin = join(dirname(nxPkgPath), require(nxPkgPath).bin.nx);
const FIXTURES = "tools/fixtures/boundary";

// The boundary rule reads the cached Nx project graph and silently skips without it.
before(() => {
  execFileSync(process.execPath, [nxBin, "show", "projects"], {
    env: { ...process.env, NX_DAEMON: "false" },
    stdio: "ignore",
  });
});

const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [...boundaryConfig, ...frontendConfig],
});

const lintAs = async (fixturePath) => {
  const text = readFileSync(fixturePath, "utf8");
  const match = /^\/\/ @lint-as (\S+)\s*$/m.exec(text);
  assert.ok(match, `${fixturePath} has no // @lint-as header`);
  const [result] = await eslint.lintText(text, { filePath: match[1] });
  return result.messages;
};

const lintReal = async (fixturePath) => {
  const results = await eslint.lintFiles([fixturePath]);
  return results.flatMap((r) => r.messages);
};

const errors = (messages) => messages.filter((m) => m.severity === 2);
const describeMessages = (messages) =>
  JSON.stringify(messages.map((m) => [m.ruleId, m.message]));

// Lint-rule fixtures: directory, requirement, and the rules the violation must trip.
const LINT_RULE_FIXTURES = [
  {
    dir: "frontend-capacitor",
    requirement: "2.4",
    rules: ["no-restricted-imports"],
    match: /@capacitor/,
  },
  {
    dir: "frontend-electron",
    requirement: "2.4",
    rules: ["no-restricted-imports"],
    match: /electron/,
  },
  {
    dir: "frontend-supabase",
    requirement: "2.5",
    rules: ["no-restricted-imports"],
    match: /@supabase/,
  },
  {
    dir: "frontend-http-client",
    requirement: "2.6",
    rules: ["no-restricted-imports"],
    match: /HttpClient/,
  },
  {
    dir: "frontend-shared-testing",
    requirement: "2.7",
    rules: ["no-restricted-imports"],
    match: /shared\/testing/,
  },
  {
    dir: "frontend-desktop-contract-angular",
    requirement: "2.8",
    rules: ["no-restricted-imports"],
    match: /@angular/,
  },
  {
    dir: "frontend-ui-kit",
    requirement: "9.5",
    rules: ["no-restricted-imports"],
    match: /@angular\/material and @angular\/cdk/,
  },
  {
    dir: "frontend-browser-apis",
    requirement: "2.4",
    rules: [
      "no-restricted-globals",
      "no-restricted-properties",
      "no-restricted-syntax",
    ],
    match: /browser storage, cookie and navigation APIs/,
  },
];

for (const { dir, requirement, rules, match } of LINT_RULE_FIXTURES) {
  test(`${dir}: violation fails lint with ${rules.join(", ")} (Requirement ${requirement})`, async () => {
    const messages = await lintAs(`${FIXTURES}/${dir}/src/violation.ts`);
    const violations = errors(messages);
    for (const rule of rules) {
      const hit = violations.find((m) => m.ruleId === rule);
      assert.ok(hit, `expected ${rule}, got: ${describeMessages(messages)}`);
      assert.match(hit.message, match);
    }
    // No unrelated failures (e.g. a parse error) may be what makes the fixture fail.
    assert.ok(
      violations.every((m) => m.ruleId !== null),
      `unexpected fatal message: ${describeMessages(messages)}`,
    );
  });

  test(`${dir}: compliant counterpart passes lint (Requirement ${requirement})`, async () => {
    const messages = await lintAs(`${FIXTURES}/${dir}/src/compliant.ts`);
    assert.deepEqual(
      errors(messages),
      [],
      `unexpected errors: ${describeMessages(messages)}`,
    );
  });
}

// Graph fixtures: need the Nx module boundary rule against the real project graph.
const GRAPH_FIXTURES = [
  {
    dir: "frontend-scope",
    requirement: "2.1",
    // scope:frontend may no longer depend on scope:shared.
    match: /scope:frontend/,
  },
  {
    dir: "frontend-layer-order",
    requirement: "2.2",
    // layer:core must not depend on layer:feature.
    match: /layer:core/,
  },
  {
    dir: "frontend-feature-isolation",
    requirement: "2.3",
    // feature:donor must not depend on feature:ngo.
    match: /feature:donor/,
  },
];

const BOUNDARY_RULE = "@nx/enforce-module-boundaries";

for (const { dir, requirement, match } of GRAPH_FIXTURES) {
  const violationPath = `${FIXTURES}/${dir}/violation/src/index.ts`;
  const compliantPath = `${FIXTURES}/${dir}/compliant/src/index.ts`;

  test(`${dir}: violation fails ${BOUNDARY_RULE} (Requirement ${requirement})`, async () => {
    const messages = await lintReal(violationPath);
    const hit = messages.find((m) => m.ruleId === BOUNDARY_RULE);
    assert.ok(
      hit,
      `expected a boundary violation, got: ${describeMessages(messages)}`,
    );
    assert.equal(hit.severity, 2);
    assert.match(hit.message, match);
  });

  test(`${dir}: compliant counterpart passes ${BOUNDARY_RULE} (Requirement ${requirement})`, async () => {
    const messages = await lintReal(compliantPath);
    assert.deepEqual(
      messages.filter((m) => m.ruleId === BOUNDARY_RULE),
      [],
      `unexpected boundary violation: ${describeMessages(messages)}`,
    );
  });
}
