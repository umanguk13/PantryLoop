import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";
import { generateFeature } from "./generate.mjs";

test("generated aliases resolve without baseUrl in the strict workspace", async () => {
  const root = mkdtempSync(join(tmpdir(), "pantryloop-feature-generator-"));
  try {
    writeFileSync(
      join(root, "tsconfig.base.json"),
      JSON.stringify({
        compilerOptions: { paths: {} },
      }),
    );
    await generateFeature("test-organization", root);
    const path = join(root, "tsconfig.base.json");
    const loaded = ts.readConfigFile(path, (file) =>
      readFileSync(file, "utf8"),
    );
    const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root);
    const resolution = ts.resolveModuleName(
      "@pantryloop/frontend/features/test-organization",
      join(root, "consumer.ts"),
      parsed.options,
      ts.sys,
    );
    assert.ok(
      resolution.resolvedModule,
      "feature alias must resolve without baseUrl",
    );
    await assert.rejects(
      generateFeature("test-organization", root),
      /already exists/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
