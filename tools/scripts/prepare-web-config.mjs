#!/usr/bin/env node
// Creates the developer-local web config from config.example.json. Never overwrites.
// Usage: node tools/scripts/prepare-web-config.mjs [projectDir]   (default apps/frontend/web)
import { copyFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function prepareConfig(projectDir) {
  const example = join(projectDir, "config.example.json");
  const target = join(projectDir, "config.development.json");
  if (!existsSync(example)) throw new Error(`Missing ${example}`);
  if (existsSync(target)) return { created: false, target };
  copyFileSync(example, target);
  return { created: true, target };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const dir = resolve(process.argv[2] ?? "apps/frontend/web");
  const { created, target } = prepareConfig(dir);
  console.log(
    created ? `Created ${target}` : `Kept existing ${target} (not overwritten)`,
  );
}
