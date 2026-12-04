import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * SEC-003: every public repository method that touches donor-owned rows takes
 * `TenantScope` as its first parameter. The only exceptions are methods named
 * `...ForPublic` (published public view) and `...ForInternal` (internal reads).
 * Constructors are skipped.
 */

const repositoryDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "src",
  "modules",
  "donation",
  "infrastructure",
  "prisma",
);

export interface Violation {
  readonly file: string;
  readonly method: string;
}

const EXEMPT_NAME = /(ForPublic|ForInternal)$/;

function isPublic(member: ts.MethodDeclaration): boolean {
  const modifiers = ts.canHaveModifiers(member)
    ? (ts.getModifiers(member) ?? [])
    : [];
  const hidden = modifiers.some(
    (m) =>
      m.kind === ts.SyntaxKind.PrivateKeyword ||
      m.kind === ts.SyntaxKind.ProtectedKeyword,
  );
  return !hidden && !ts.isPrivateIdentifier(member.name);
}

export function scanSource(file: string, source: string): Violation[] {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const violations: Violation[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      for (const member of node.members) {
        // Constructors are a different node kind and are skipped here.
        if (!ts.isMethodDeclaration(member) || !isPublic(member)) continue;
        const name = member.name.getText(sf);
        if (EXEMPT_NAME.test(name)) continue;
        const first = member.parameters[0];
        const typeText = first?.type?.getText(sf).trim();
        if (typeText !== "TenantScope") violations.push({ file, method: name });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

test("SEC-003: donor-owned repository methods take TenantScope first or are named ForPublic/ForInternal", () => {
  const files = readdirSync(repositoryDir).filter((f) =>
    f.endsWith(".repository.ts"),
  );
  assert.ok(files.length > 0, "no repository files found to scan");
  const violations = files.flatMap((f) =>
    scanSource(f, readFileSync(join(repositoryDir, f), "utf8")),
  );
  assert.deepEqual(
    violations,
    [],
    `Methods missing a TenantScope first parameter:\n${violations
      .map((v) => `${v.file}: ${v.method}`)
      .join("\n")}`,
  );
});

test("SEC-003 self-test: scanner flags violating samples and accepts compliant ones", () => {
  const bad = `
    export class SampleRepository {
      constructor(private readonly tx: unknown) {}
      async findById(donationId: string) { return null; }
      async list(scope: string, scopeTwo: TenantScope) { return []; }
      async noParams() { return null; }
      private async helper(id: string) { return id; }
    }`;
  const flagged = scanSource("bad.repository.ts", bad).map((v) => v.method);
  assert.deepEqual(flagged, ["findById", "list", "noParams"]);

  const good = `
    export class OkRepository {
      constructor(tx: unknown) {}
      async findById(scope: TenantScope, id: string) { return null; }
      async findPublishedForPublic(id: string) { return null; }
      async findByIdForInternal(id: string) { return null; }
      private async helper(id: string) { return id; }
    }`;
  assert.deepEqual(scanSource("ok.repository.ts", good), []);
});
