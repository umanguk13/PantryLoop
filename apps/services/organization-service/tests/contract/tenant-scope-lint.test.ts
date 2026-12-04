/**
 * Repository tenant-scope contract (SEC-003).
 *
 * Every public method of `infrastructure/prisma/*.repository.ts` must take `TenantScope` as its
 * first parameter, unless its name ends in `ForPublic` or `ForInternal`, or it is an explicitly
 * allowlisted bootstrap method that accepts no organization id.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const PRISMA_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "src",
  "modules",
  "organization",
  "infrastructure",
  "prisma",
);

/** Methods with no organization id and no existing scope (the organization is being created). */
const BOOTSTRAP_ALLOWLIST: ReadonlySet<string> = new Set([
  "OrganizationRepository.createWithFirstAdmin",
]);

export interface MethodSignature {
  readonly className: string;
  readonly name: string;
  readonly firstParameter: string;
}

/** Removes comments and string literals' contents so they cannot hide or fake a signature. */
function stripCommentsAndStrings(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length))
    .replace(
      /(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g,
      (m) => m[0] + " ".repeat(m.length - 2) + m[0],
    );
}

/** Extracts public (or modifier-less) class methods and their first parameter text. */
export function extractMethods(source: string): MethodSignature[] {
  const text = stripCommentsAndStrings(source);
  const methods: MethodSignature[] = [];
  const classRe = /\bclass\s+(\w+)/g;
  const classes: { name: string; index: number }[] = [];
  for (let m = classRe.exec(text); m !== null; m = classRe.exec(text)) {
    classes.push({ name: m[1] as string, index: m.index });
  }
  const methodRe =
    /^[ \t]+(?:public\s+)?(?:static\s+)?(?:async\s+)?(\w+)\s*(?:<[^>(]*>)?\s*\(/gm;
  const skip = new Set([
    "constructor",
    "if",
    "for",
    "while",
    "switch",
    "catch",
    "return",
    "function",
    "super",
  ]);
  for (let m = methodRe.exec(text); m !== null; m = methodRe.exec(text)) {
    const name = m[1] as string;
    const owner = [...classes].reverse().find((c) => c.index < m.index);
    if (owner === undefined || skip.has(name)) {
      continue;
    }
    // Only members declared directly in the class body: indentation of exactly one level.
    const lineStart = text.lastIndexOf("\n", m.index) + 1;
    const indent =
      text.slice(lineStart, m.index + m[0].length).match(/^[ \t]*/)?.[0] ?? "";
    if (indent.replace(/\t/g, "  ").length !== 2) {
      continue;
    }
    if (
      /\bprivate\s|\bprotected\s/.test(
        text.slice(lineStart, m.index + m[0].length),
      )
    ) {
      continue;
    }
    // Balanced-paren parameter list.
    const open = m.index + m[0].length;
    let depth = 1;
    let i = open;
    while (i < text.length && depth > 0) {
      const ch = text[i];
      if (ch === "(" || ch === "[" || ch === "{") depth += 1;
      if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
      i += 1;
    }
    const params = text.slice(open, i - 1).replace(/=>/g, "  ");
    let first = "";
    let nest = 0;
    for (const ch of params) {
      if (ch === "(" || ch === "[" || ch === "{" || ch === "<") nest += 1;
      if (ch === ")" || ch === "]" || ch === "}" || ch === ">") nest -= 1;
      if (ch === "," && nest === 0) break;
      first += ch;
    }
    methods.push({ className: owner.name, name, firstParameter: first.trim() });
  }
  return methods;
}

export function findViolations(source: string): string[] {
  const violations: string[] = [];
  for (const method of extractMethods(source)) {
    const qualified = `${method.className}.${method.name}`;
    if (
      method.name.endsWith("ForPublic") ||
      method.name.endsWith("ForInternal")
    ) {
      continue;
    }
    if (BOOTSTRAP_ALLOWLIST.has(qualified)) {
      continue;
    }
    if (!/^\w+\s*:\s*TenantScope$/.test(method.firstParameter)) {
      violations.push(`${qualified}(${method.firstParameter})`);
    }
  }
  return violations;
}

describe("repository tenant-scope contract (SEC-003)", () => {
  const files = readdirSync(PRISMA_DIR).filter((f) =>
    f.endsWith(".repository.ts"),
  );

  it("finds the repository files", () => {
    assert.ok(
      files.length >= 10,
      `expected repository files, found ${files.length}`,
    );
  });

  for (const file of files) {
    it(`${file}: every organization-owned method takes TenantScope first`, () => {
      const source = readFileSync(join(PRISMA_DIR, file), "utf8");
      assert.ok(
        extractMethods(source).length > 0,
        `no methods parsed from ${file}`,
      );
      assert.deepEqual(findViolations(source), []);
    });
  }

  it("scanner detects a violating fixture (negative self-test)", () => {
    const fixture = `export class BadRepository {
  public async findById(organizationId: string): Promise<void> {}
  public async ok(scope: TenantScope, id: string): Promise<void> {}
  public async lookupForPublic(organizationId: string): Promise<void> {}
  public async lookupForInternal(organizationId: string): Promise<void> {}
  public async wrongOrder(id: string, scope: TenantScope): Promise<void> {}
}
`;
    assert.deepEqual(findViolations(fixture), [
      "BadRepository.findById(organizationId: string)",
      "BadRepository.wrongOrder(id: string)",
    ]);
  });

  it("does not treat comments as signatures", () => {
    const fixture = `
      export class R {
        // public async hidden(organizationId: string) {}
  public async ok(scope: TenantScope): Promise<void> {}
}
`;
    assert.deepEqual(findViolations(fixture), []);
  });
});
