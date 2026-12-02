import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

test("fulfillment has no AI client dependency or custody-changing application scheduler", async () => {
  const root = fileURLToPath(new URL("../../src", import.meta.url));
  async function visit(path: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.name === "generated") continue;
      const full = join(path, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.name.endsWith(".ts")) {
        const source = await readFile(full, "utf8");
        assert.doesNotMatch(
          source,
          /(?:from\s*|import\s*\()\s*["'][^"']*(?:ai-service|ai-intelligence|@pantryloop\/ai)/i,
          full,
        );
        if (full.includes("\\application\\"))
          assert.doesNotMatch(
            source,
            /\b(?:setInterval|setTimeout)\s*\(/,
            full,
          );
      }
    }
  }
  await visit(root);
});
