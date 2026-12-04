import type { SqlTransaction } from "../prisma/unit-of-work.ts";

/**
 * Observed Refresh_Lag (requirements, Glossary): the time between an upstream event's `occurredAt`
 * (`source_event_at`) and the moment the projection write was durably applied (`updated_at`). Read-only SQL
 * over the rows a recommendation was computed from. It carries no private data and never authorizes
 * anything (FR-008, A-06).
 */
export interface RefreshLagScope {
  readonly donationIds?: readonly string[];
  readonly organizationIds?: readonly string[];
}

interface LagRow {
  lag_ms: number | null;
}

/**
 * Largest observed lag in milliseconds over the named projection rows (never negative), or null when none
 * of the rows exists. A rebuilt row has no meaningful event time, so its lag reads as it was stored.
 */
export async function readRefreshLagMilliseconds(
  tx: SqlTransaction,
  scope: RefreshLagScope,
): Promise<number | null> {
  const donationIds = [...(scope.donationIds ?? [])];
  const organizationIds = [...(scope.organizationIds ?? [])];
  const lags: (number | null)[] = [];
  if (donationIds.length > 0) {
    const rows = await tx.$queryRaw<LagRow[]>`
      SELECT (MAX(EXTRACT(EPOCH FROM ("updated_at" - "source_event_at"))) * 1000)::float8 AS "lag_ms"
        FROM "matching"."donation_projection"
       WHERE "donation_id" = ANY(${donationIds}::uuid[])`;
    lags.push(rows[0]?.lag_ms ?? null);
  }
  if (organizationIds.length > 0) {
    const rows = await tx.$queryRaw<LagRow[]>`
      SELECT (MAX(EXTRACT(EPOCH FROM ("updated_at" - "source_event_at"))) * 1000)::float8 AS "lag_ms"
        FROM "matching"."ngo_projection"
       WHERE "organization_id" = ANY(${organizationIds}::uuid[])`;
    lags.push(rows[0]?.lag_ms ?? null);
  }
  const present = lags.filter((lag): lag is number => lag !== null);
  if (present.length === 0) return null;
  return Math.max(0, Math.round(Math.max(...present)));
}

/**
 * Largest observed Refresh_Lag in milliseconds over every projection row (FR-008), or null when both
 * projections are empty. Same definition as `readRefreshLagMilliseconds`. Read only: it is an operational
 * indicator and never authorizes or blocks a request.
 */
export async function readMaxRefreshLagMilliseconds(
  tx: SqlTransaction,
): Promise<number | null> {
  const rows = await tx.$queryRaw<LagRow[]>`
    SELECT (MAX("lag") * 1000)::float8 AS "lag_ms"
      FROM (
        SELECT EXTRACT(EPOCH FROM ("updated_at" - "source_event_at")) AS "lag"
          FROM "matching"."donation_projection"
        UNION ALL
        SELECT EXTRACT(EPOCH FROM ("updated_at" - "source_event_at")) AS "lag"
          FROM "matching"."ngo_projection"
      ) AS "lags"`;
  const lag = rows[0]?.lag_ms ?? null;
  return lag === null ? null : Math.max(0, Math.round(lag));
}
