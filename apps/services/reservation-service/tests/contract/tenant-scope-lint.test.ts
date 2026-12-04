/**
 * Repository tenant-scope contract (SEC-003, FR-045).
 *
 * Every public method of `infrastructure/prisma/*.repository.ts` must take a
 * `ReservationTenantScope` or the explicit Platform_Admin bypass (`ReservationAccess`,
 * `PlatformAdminBypass`) as its first parameter.
 *
 * Exemption: `idempotency.repository.ts`. Idempotency records belong to the authenticated caller
 * (keyed by `(userId, key)`), not to a reservation, so there is no reservation tenant to scope to.
 * The exemption is by file name and nothing else in that file is relaxed: its methods must still take
 * `userId` first, or a `NewIdempotencyRecord` that carries it (checked below), so a method keyed by
 * anything else fails.
 *
 * Also verifies that only the scope resolver constructs a `ReservationTenantScope`
 * (`createReservationTenantScope`), so a scope cannot be forged elsewhere in `src`.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SRC_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "src",
);
const PRISMA_DIR = join(
  SRC_DIR,
  "modules",
  "reservation",
  "infrastructure",
  "prisma",
);

/** Repositories keyed by the authenticated user, not by a reservation. See the file header. */
const USER_KEYED_EXEMPT: ReadonlySet<string> = new Set([
  "idempotency.repository.ts",
]);

/**
 * Files (relative to `src`, forward slashes) allowed to import or call `createReservationTenantScope`.
 * The resolver arrives in task 6.2; its path is allowed ahead of time.
 */
const SCOPE_FACTORY_ALLOWED: ReadonlySet<string> = new Set([
  "modules/reservation/domain/tenant-scope.ts",
  "modules/reservation/presentation/middleware/reservation-scope.middleware.ts",
]);

export interface MethodSignature {
  readonly className: string;
  readonly name: string;
  readonly firstParameter: string;
}

/** Blanks comments and string contents so they cannot hide or fake a signature. */
function stripCommentsAndStrings(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length))
    .replace(
      /(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g,
      (m) => m[0] + " ".repeat(m.length - 2) + m[0],
    );
}

/** Extracts non-private class methods declared at one indent level, with their first parameter. */
export function extractMethods(source: string): MethodSignature[] {
  const text = stripCommentsAndStrings(source);
  const methods: MethodSignature[] = [];
  const classRe = /\bclass\s+(\w+)/g;
  const classes: { name: string; index: number }[] = [];
  for (let m = classRe.exec(text); m !== null; m = classRe.exec(text)) {
    classes.push({ name: m[1] as string, index: m.index });
  }
  const methodRe =
    /^[ \t]+((?:public\s+|private\s+|protected\s+)?(?:static\s+)?(?:async\s+)?)(\w+)\s*(?:<[^>(]*>)?\s*\(/gm;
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
    const name = m[2] as string;
    const owner = [...classes].reverse().find((c) => c.index < m.index);
    if (owner === undefined || skip.has(name)) continue;
    const lineStart = text.lastIndexOf("\n", m.index) + 1;
    const indent =
      text.slice(lineStart, m.index + m[0].length).match(/^[ \t]*/)?.[0] ?? "";
    if (indent.replace(/\t/g, "  ").length !== 2) continue;
    if (/\b(private|protected)\s/.test(m[1] as string)) continue;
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

const ACCESS_PARAM =
  /^\w+\s*:\s*(?:ReservationTenantScope|ReservationListScope|ReservationAccess|PlatformAdminBypass)(?:\s*\|\s*(?:ReservationTenantScope|PlatformAdminBypass))*$/;
/** `userId` first, or a `NewIdempotencyRecord` (its `userId` field is the owner key). */
const USER_PARAM = /^(?:userId\s*:\s*string|\w+\s*:\s*NewIdempotencyRecord)$/;

export function findViolations(source: string, userKeyed = false): string[] {
  const pattern = userKeyed ? USER_PARAM : ACCESS_PARAM;
  const violations: string[] = [];
  for (const method of extractMethods(source)) {
    if (!pattern.test(method.firstParameter)) {
      violations.push(
        `${method.className}.${method.name}(${method.firstParameter})`,
      );
    }
  }
  return violations;
}

/** Returns `src`-relative paths that reference `createReservationTenantScope` but are not allowed to. */
export function findScopeFactoryMisuse(
  files: ReadonlyMap<string, string>,
  allowed: ReadonlySet<string> = SCOPE_FACTORY_ALLOWED,
): string[] {
  const offenders: string[] = [];
  for (const [path, source] of files) {
    if (allowed.has(path)) continue;
    if (/\bcreateReservationTenantScope\b/.test(stripCommentsOnly(source))) {
      offenders.push(path);
    }
  }
  return offenders.sort();
}

function stripCommentsOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
}

function listTs(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "generated" || entry === "node_modules") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) listTs(full, out);
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

describe("repository tenant-scope contract (SEC-003)", () => {
  const files = readdirSync(PRISMA_DIR).filter((f) =>
    f.endsWith(".repository.ts"),
  );

  it("finds the repository files", () => {
    assert.ok(
      files.length >= 4,
      `expected repository files, found ${files.length}`,
    );
    assert.ok(files.includes("idempotency.repository.ts"));
  });

  for (const file of files) {
    const userKeyed = USER_KEYED_EXEMPT.has(file);
    it(`${file}: every public method takes ${userKeyed ? "userId (caller-owned, exempt from tenant scope)" : "a tenant scope or bypass"} first`, () => {
      const source = readFileSync(join(PRISMA_DIR, file), "utf8");
      assert.ok(
        extractMethods(source).length > 0,
        `no methods parsed from ${file}`,
      );
      assert.deepEqual(findViolations(source, userKeyed), []);
    });
  }

  it("only the scope resolver references createReservationTenantScope in src", () => {
    const sources = new Map<string, string>();
    for (const path of listTs(SRC_DIR)) {
      sources.set(
        relative(SRC_DIR, path).split(sep).join("/"),
        readFileSync(path, "utf8"),
      );
    }
    assert.deepEqual(findScopeFactoryMisuse(sources), []);
  });

  it("scanner detects a violating repository fixture (negative self-test)", () => {
    const fixture = `export class BadRepository {
  async findById(reservationId: string): Promise<void> {}
  async ok(access: ReservationAccess, id: string): Promise<void> {}
  async okScope(scope: ReservationTenantScope): Promise<void> {}
  async okBypass(_access: PlatformAdminBypass): Promise<void> {}
  async wrongOrder(id: string, access: ReservationAccess): Promise<void> {}
  private async hidden(id: string): Promise<void> {}
}
`;
    assert.deepEqual(findViolations(fixture), [
      "BadRepository.findById(reservationId: string)",
      "BadRepository.wrongOrder(id: string)",
    ]);
  });

  it("the user-keyed exemption does not relax other first parameters (negative self-test)", () => {
    const fixture = `export class R {
  async find(userId: string, key: string): Promise<void> {}
  async byReservation(reservationId: string): Promise<void> {}
}
`;
    assert.deepEqual(findViolations(fixture, true), [
      "R.byReservation(reservationId: string)",
    ]);
  });

  it("does not treat comments as signatures", () => {
    const fixture = `
export class R {
  // async hidden(reservationId: string) {}
  async ok(access: ReservationAccess): Promise<void> {}
}
`;
    assert.deepEqual(findViolations(fixture), []);
  });

  it("scope factory check flags a forged scope outside the resolver (negative self-test)", () => {
    const sources = new Map<string, string>([
      [
        "modules/reservation/domain/tenant-scope.ts",
        "export function createReservationTenantScope() {}",
      ],
      [
        "modules/reservation/presentation/middleware/reservation-scope.middleware.ts",
        "import { createReservationTenantScope } from 'x';",
      ],
      [
        "modules/reservation/application/forge.ts",
        "import { createReservationTenantScope } from 'x';\ncreateReservationTenantScope({});",
      ],
      [
        "modules/reservation/application/ok.ts",
        "// createReservationTenantScope in a comment only",
      ],
    ]);
    assert.deepEqual(findScopeFactoryMisuse(sources), [
      "modules/reservation/application/forge.ts",
    ]);
  });
});
