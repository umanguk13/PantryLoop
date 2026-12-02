/**
 * Detects a unique-constraint violation from Prisma (`P2002`) or PostgreSQL (SQLSTATE `23505`), including
 * the shapes the `pg` driver adapter produces (`meta.driverAdapterError.cause`). Walks a few `cause`
 * links. Imports no generated Prisma code.
 */
const PRISMA_UNIQUE = "P2002";
const PG_UNIQUE = "23505";
const MAX_CAUSE_DEPTH = 5;

function isUniqueCode(candidate: unknown): boolean {
  return candidate === PRISMA_UNIQUE || candidate === PG_UNIQUE;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== "object" || current === null) return false;
    const record = current as Record<string, unknown>;
    const meta = asRecord(record["meta"]);
    const adapterCause = asRecord(
      asRecord(meta["driverAdapterError"])["cause"],
    );
    const candidates = [
      record["code"],
      record["originalCode"],
      meta["code"],
      adapterCause["originalCode"],
    ];
    if (candidates.some(isUniqueCode)) return true;
    if (adapterCause["kind"] === "UniqueConstraintViolation") return true;
    current = record["cause"];
  }
  return false;
}
