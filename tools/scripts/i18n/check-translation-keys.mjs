// PL-001 task 11.6 (Requirement 13.5). Fails when translation keys used in code, the English
// catalog and the other locale catalogs disagree.
// Usage: node tools/scripts/i18n/check-translation-keys.mjs [dir...]
// Default roots: apps/frontend and libs/frontend.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkKeys } from "./translation-keys.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const args = process.argv.slice(2);
const roots = (args.length ? args : ["apps/frontend", "libs/frontend"]).map(
  (dir) => resolve(root, dir),
);

const violations = checkKeys(roots, root);
for (const v of violations) console.error(`${v.file}:${v.line}  ${v.message}`);
if (violations.length > 0) {
  console.error(
    `\n${violations.length} translation key inconsistency(ies) (PL-001 13.5).`,
  );
  process.exit(1);
}
console.log(
  "Translation keys in code, English and other catalogs are consistent.",
);
