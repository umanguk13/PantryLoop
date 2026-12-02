/**
 * Status history read (FR-072, FR-073, FR-074, PRV-004).
 *
 * Returns every transition of one reservation in chronological order `(occurredAt, id)` ascending, with
 * actor, from-status, to-status, reason and timestamp. The tenant scope (already resolved by the scope
 * middleware, which answered 404 plus DENIED for an outsider) limits the query, so rows outside the
 * caller's reach are never returned. The reason is free text, so the router sets `no-store`.
 */
import { z } from "zod";
import type { ReservationTenantScope } from "../domain/tenant-scope.ts";
import {
  decodeCursor,
  encodeCursor,
  resolveLimit,
  type Page,
  type PageLimits,
} from "./pagination.ts";

const cursorSchema = z.strictObject({
  c: z.iso.datetime(),
  i: z.uuid(),
});

export interface StatusHistoryReadRow {
  readonly id: string;
  readonly fromStatus: string | null;
  readonly toStatus: string;
  readonly actor: string;
  readonly reason: string | null;
  readonly occurredAt: Date;
}

export interface StatusHistoryEntryView {
  readonly fromStatus: string | null;
  readonly toStatus: string;
  readonly actor: string;
  readonly reason: string | null;
  readonly occurredAt: string;
}

export interface ReadStatusHistoryInput {
  readonly scope: ReservationTenantScope;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface ReadStatusHistoryDependencies {
  readonly reader: {
    listPageForReservation(
      scope: ReservationTenantScope,
      reservationId: string,
      query: {
        readonly after?: { readonly occurredAt: Date; readonly id: string };
        readonly take: number;
      },
    ): Promise<StatusHistoryReadRow[]>;
  };
  readonly limits: PageLimits;
}

export type ReadStatusHistoryUseCase = (
  input: ReadStatusHistoryInput,
) => Promise<Page<StatusHistoryEntryView>>;

export function createReadStatusHistory(
  deps: ReadStatusHistoryDependencies,
): ReadStatusHistoryUseCase {
  return async ({ scope, limit: requested, cursor }) => {
    const limit = resolveLimit(requested, deps.limits);
    const decoded = decodeCursor(cursor, cursorSchema);
    const rows = await deps.reader.listPageForReservation(
      scope,
      scope.reservationId,
      {
        ...(decoded === undefined
          ? {}
          : { after: { occurredAt: new Date(decoded.c), id: decoded.i } }),
        take: limit + 1,
      },
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last !== undefined
        ? encodeCursor({ c: last.occurredAt.toISOString(), i: last.id })
        : null;
    return {
      items: page.map((row) => ({
        fromStatus: row.fromStatus,
        toStatus: row.toStatus,
        actor: row.actor,
        reason: row.reason,
        occurredAt: row.occurredAt.toISOString(),
      })),
      nextCursor,
    };
  };
}
