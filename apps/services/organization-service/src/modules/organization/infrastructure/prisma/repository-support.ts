/**
 * Shared helpers for the Prisma repositories (task 4.2).
 *
 * Every repository is constructed with the Prisma client bound to ONE open transaction
 * (`PrismaTransaction.client`), so all reads and writes of a use case share that transaction.
 *
 * Naming contract (SEC-003, SEC-004, FR-013):
 *  - A method on organization-owned data takes `TenantScope` as its first argument and puts
 *    `scope.organizationId` in every WHERE clause, so a child id from another tenant is "not found".
 *  - A method that takes an organization id (or other key) WITHOUT a scope is named `...ForPublic`
 *    (public read of a VERIFIED organization only) or `...ForInternal` (Internal_API, tenant
 *    resolution, platform-admin and background work). No other unscoped method exists.
 *  - Raw SQL uses `Prisma.sql` tagged templates only. Values are bound parameters, never concatenated.
 */
import type { PrismaTransactionClient } from "./unit-of-work.ts";

export type Db = PrismaTransactionClient;

/** Prisma unique-constraint violation (SQLSTATE 23505), however the driver adapter wraps it. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 5 && typeof current === "object" && current !== null;
    depth += 1
  ) {
    const code = (current as { code?: unknown }).code;
    if (code === "P2002" || code === "23505") {
      return true;
    }
    const meta = (current as { meta?: unknown }).meta;
    const originalCode = (
      meta as
        | { driverAdapterError?: { cause?: { originalCode?: unknown } } }
        | undefined
    )?.driverAdapterError?.cause?.originalCode;
    if (originalCode === "23505") {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
