// OpenAPI validation entry point (PL-000 task 9, R8, A8).
//   pnpm validate:openapi
// Steps: lint every spec, check ErrorEnvelope sync, check skeleton responses against the spec.
// A spec that does not exist is reported as pending and does not fail the run. Pass
// --strict-pending to make missing specs fail (the Python AI service spec now exists, task 12).
// Exit code 0 = all present specs valid, 1 = any failure.
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  checkErrorEnvelopeSync,
  checkRuntime,
  isNodeApp,
  lintSpecs,
  loadLocations,
  readSpec,
  repoRoot,
} from "./openapi-validation.mjs";

const strictPending = process.argv.includes("--strict-pending");
const locations = await loadLocations();
const present = [];
const pending = [];
for (const [name, location] of Object.entries(locations)) {
  (existsSync(join(repoRoot, location)) ? present : pending).push([
    name,
    location,
  ]);
}

let failures = 0;
const fail = (message) => {
  failures++;
  console.error(`FAIL ${message}`);
};

for (const [name, location] of pending) {
  const text = `PENDING ${name}: ${location} does not exist yet`;
  if (strictPending) fail(text);
  else console.log(text);
}

// 1. Lint
const lint = lintSpecs(present.map(([, location]) => location));
if (lint.ok) {
  console.log(`OK   lint: ${present.length} spec(s) valid`);
} else {
  for (const p of lint.problems)
    fail(`lint ${p.file ?? ""} ${p.pointer ?? ""} [${p.ruleId}] ${p.message}`);
}

// 2. ErrorEnvelope sync
for (const [name, location] of present) {
  const diffs = checkErrorEnvelopeSync(readSpec(location));
  if (diffs.length === 0) console.log(`OK   envelope sync: ${name}`);
  else for (const d of diffs) fail(`envelope sync ${name}: ${d}`);
}

// 3. Runtime responses (Node skeleton apps only; the Python service is checked by its own pytest suite)
for (const [name, location] of present.filter(([, l]) => isNodeApp(l))) {
  const results = await checkRuntime(location);
  const bad = results.filter((r) => r.problems.length > 0);
  if (bad.length === 0) {
    console.log(
      `OK   runtime: ${name} (${results.map((r) => `${r.scenario}=${r.status}`).join(", ")})`,
    );
  } else {
    for (const r of bad)
      fail(`runtime ${name} [${r.scenario}]: ${r.problems.join("; ")}`);
  }
}

if (failures > 0) {
  console.error(`\nOpenAPI validation failed (${failures} problem(s)).`);
  process.exit(1);
}
console.log(
  `\nOpenAPI validation passed (${present.length} checked, ${pending.length} pending).`,
);
