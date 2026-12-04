/**
 * Schema boundary contract (FR-045, SEC-003).
 *
 * Every repository in `infrastructure/prisma/*.repository.ts` may touch only tables of schema
 * `reservation`:
 *  - Prisma delegates used as `this.tx.<delegate>` must be models declared in `prisma/schema.prisma`.
 *  - Raw SQL (`$queryRaw`, `$executeRaw` and the Unsafe variants) must qualify every table as
 *    `reservation.<table>` with a table declared in the schema file.
 *  - A repository must not import another service's code.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SERVICE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PRISMA_DIR = join(
  SERVICE_DIR,
  "src",
  "modules",
  "reservation",
  "infrastructure",
  "prisma",
);
const SCHEMA_FILE = join(SERVICE_DIR, "prisma", "schema.prisma");
const OWN_SCHEMA = "reservation";

export interface SchemaModels {
  readonly delegates: ReadonlySet<string>;
  readonly tables: ReadonlySet<string>;
}

export function parseSchemaModels(prismaSchema: string): SchemaModels {
  const delegates = new Set<string>();
  const tables = new Set<string>();
  const modelRe = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
  for (
    let m = modelRe.exec(prismaSchema);
    m !== null;
    m = modelRe.exec(prismaSchema)
  ) {
    const name = m[1] as string;
    delegates.add(name.charAt(0).toLowerCase() + name.slice(1));
    const mapped = /@@map\("([^"]+)"\)/.exec(m[2] as string);
    tables.add(mapped?.[1] ?? name);
  }
  return { delegates, tables };
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
}

/** Bodies of template literals that follow a raw-query call. */
function rawSqlBodies(text: string): string[] {
  const bodies: string[] = [];
  const re =
    /\$(?:queryRaw|executeRaw)(?:Unsafe)?\s*(?:<[^>`(]*>)?\s*\(?\s*`((?:\\.|[^`\\])*)`/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    bodies.push(m[1] as string);
  }
  return bodies;
}

const TABLE_REF =
  /\b(?:FROM|JOIN|INTO|(?<!FOR\s+)UPDATE|TRUNCATE(?:\s+TABLE)?|DELETE\s+FROM)\s+("?\w+"?(?:\s*\.\s*"?\w+"?)?)/g;

export function findBoundaryViolations(
  source: string,
  models: SchemaModels,
): string[] {
  const text = stripComments(source);
  const violations: string[] = [];

  const delegateRe = /\b(?:this\.)?tx\.([A-Za-z_]\w*)/g;
  for (let m = delegateRe.exec(text); m !== null; m = delegateRe.exec(text)) {
    const delegate = m[1] as string;
    if (delegate.startsWith("$")) continue;
    if (!models.delegates.has(delegate)) {
      violations.push(`delegate tx.${delegate} is not a ${OWN_SCHEMA} model`);
    }
  }

  for (const body of rawSqlBodies(text)) {
    TABLE_REF.lastIndex = 0;
    for (let m = TABLE_REF.exec(body); m !== null; m = TABLE_REF.exec(body)) {
      const parts = (m[1] as string)
        .split(".")
        .map((p) => p.trim().replace(/"/g, ""));
      const [schema, table] =
        parts.length === 2 ? parts : [undefined, parts[0]];
      if (schema !== OWN_SCHEMA) {
        violations.push(
          `raw SQL table "${m[1]}" is not qualified with schema ${OWN_SCHEMA}`,
        );
      } else if (!models.tables.has(table as string)) {
        violations.push(
          `raw SQL table "${m[1]}" is not declared in the ${OWN_SCHEMA} schema`,
        );
      }
    }
  }

  const importRe = /\bfrom\s+["']([^"']+)["']/g;
  for (let m = importRe.exec(source); m !== null; m = importRe.exec(source)) {
    const spec = m[1] as string;
    if (/-service(\/|$)/.test(spec) && !spec.includes("reservation-service")) {
      violations.push(`import of another service: ${spec}`);
    }
    if (/\b(apps\/services|services)\/(?!reservation)/.test(spec)) {
      violations.push(`import of another service: ${spec}`);
    }
  }
  return violations;
}

describe("repository schema boundary (FR-045)", () => {
  const models = parseSchemaModels(readFileSync(SCHEMA_FILE, "utf8"));
  const files = readdirSync(PRISMA_DIR).filter((f) =>
    f.endsWith(".repository.ts"),
  );

  it("reads the reservation models from the Prisma schema", () => {
    for (const table of [
      "reservation",
      "status_history",
      "no_show_record",
      "idempotency_record",
    ]) {
      assert.ok(models.tables.has(table), `missing table ${table}`);
    }
    assert.ok(models.delegates.has("reservation"));
    assert.ok(files.length >= 4);
  });

  for (const file of files) {
    it(`${file}: queries only schema ${OWN_SCHEMA}`, () => {
      const source = readFileSync(join(PRISMA_DIR, file), "utf8");
      assert.deepEqual(findBoundaryViolations(source, models), []);
    });
  }

  it("detects an out-of-schema repository fixture (negative self-test)", () => {
    const fixture = `
import { x } from "../../../../organization-service/src/thing.ts";
export class BadRepository {
  async a(access: ReservationAccess) {
    return this.tx.organization.findMany();
  }
  async b(access: ReservationAccess) {
    return this.tx.$queryRaw\`SELECT id FROM organization.membership WHERE 1 = 1\`;
  }
  async c(access: ReservationAccess) {
    return this.tx.$queryRaw\`SELECT id FROM reservation\`;
  }
  async d(access: ReservationAccess) {
    return this.tx.$executeRaw\`UPDATE reservation.unknown_table SET a = 1\`;
  }
  async e(access: ReservationAccess) {
    return this.tx.$queryRaw\`SELECT id FROM reservation.reservation JOIN donation.donation d ON true\`;
  }
}
`;
    const violations = findBoundaryViolations(fixture, models);
    assert.equal(violations.length, 6, violations.join("\n"));
    assert.ok(violations.some((v) => v.includes("tx.organization")));
    assert.ok(violations.some((v) => v.includes("organization.membership")));
    assert.ok(violations.some((v) => v.includes("unknown_table")));
    assert.ok(violations.some((v) => v.includes("donation.donation")));
    assert.ok(violations.some((v) => v.includes("another service")));
  });

  it("accepts a clean fixture", () => {
    const fixture = `
export class Good {
  async a(access: ReservationAccess) {
    await this.tx.reservation.findFirst({});
    return this.tx.$queryRaw\`SELECT id FROM reservation.reservation FOR UPDATE SKIP LOCKED\`;
  }
}
`;
    assert.deepEqual(findBoundaryViolations(fixture, models), []);
  });
});
