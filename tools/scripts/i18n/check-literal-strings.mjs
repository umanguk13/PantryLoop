// PL-001 task 11.4 (Requirement 13.2). Fails when a frontend template or component holds a
// user-visible literal string. Usage: node tools/scripts/i18n/check-literal-strings.mjs [dir...]
// Default roots: apps/frontend and libs/frontend.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRoots } from "./literal-strings.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const args = process.argv.slice(2);
const roots = (args.length ? args : ["apps/frontend", "libs/frontend"]).map(
  (dir) => resolve(root, dir),
);

const violations = checkRoots(roots, root);
for (const v of violations) console.error(`${v.file}:${v.line}  ${v.message}`);
if (violations.length > 0) {
  console.error(
    `\n${violations.length} user-visible literal string violation(s) (PL-001 13.2). Use translation keys.`,
  );
  process.exit(1);
}
console.log(
  "No user-visible literal strings found in frontend templates or components.",
);
