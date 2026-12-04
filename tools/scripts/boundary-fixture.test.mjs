// A4: a deliberate cross-service import must fail lint.
// Run with: node --test tools/scripts/boundary-fixture.test.mjs  (or `pnpm test:boundaries`)
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { ESLint } from "eslint";
import { boundaryConfig } from "../eslint/boundaries.mjs";

const require = createRequire(import.meta.url);
const nxPkgPath = require.resolve("nx/package.json");
const nxBin = join(dirname(nxPkgPath), require(nxPkgPath).bin.nx);

// The boundary rule reads the cached Nx project graph and silently skips without it.
// Compute the graph first so this test never passes or fails for the wrong reason.
before(() => {
  execFileSync(process.execPath, [nxBin, "show", "projects"], {
    env: { ...process.env, NX_DAEMON: "false" },
    stdio: "ignore",
  });
});

const lint = async (file) => {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: boundaryConfig,
  });
  return (await eslint.lintFiles([file])).flatMap((r) => r.messages);
};

test("cross-scope import fixture fails @nx/enforce-module-boundaries", async () => {
  const messages = await lint("tools/fixtures/boundary/a/src/index.ts");
  const hit = messages.find(
    (m) => m.ruleId === "@nx/enforce-module-boundaries",
  );
  assert.ok(
    hit,
    `expected a boundary violation, got: ${JSON.stringify(messages)}`,
  );
  assert.equal(hit.severity, 2);
  assert.match(hit.message, /scope:fixture-a/);
  console.log("Fixture violation:", hit.message);
});

test("the compliant side of the fixture has no boundary violation", async () => {
  const messages = await lint("tools/fixtures/boundary/b/src/index.ts");
  assert.deepEqual(
    messages.filter((m) => m.ruleId === "@nx/enforce-module-boundaries"),
    [],
  );
});
