/**
 * Reservation list (FR-070 to FR-072, FR-074, NFR-007).
 *
 * Scoped by a `ReservationListScope`: an NGO sees reservations it made, a donor sees reservations of its
 * donations, a Platform_Admin sees all. Cursor pagination follows integration contract section 18: order is
 * `(createdAt, id)` descending, the cursor is opaque, `nextCursor` is null on the last page, and the page
 * size is bounded by the configured default and maximum limits.
 */
import { z } from "zod";
import type { ReservationListScope } from "../domain/list-scope.ts";
import type { ReservationStatus } from "../domain/reservation-status.ts";
import {
  decodeCursor,
  encodeCursor,
  resolveLimit,
  type Page,
  type PageLimits,
} from "./pagination.ts";
import {
  toReservationView,
  type ReservationReadRow,
} from "./read-reservation.ts";
import type { ReservationView } from "./reserve.ts";

const cursorSchema = z.strictObject({
  c: z.iso.datetime(),
  i: z.uuid(),
});

export interface ListReservationsInput {
  readonly scope: ReservationListScope;
  readonly status?: ReservationStatus;
  readonly donationId?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface ListReservationsDependencies {
  readonly reader: {
    listPage(
      scope: ReservationListScope,
      query: {
        readonly status?: ReservationStatus;
        readonly donationId?: string;
        readonly after?: { readonly createdAt: Date; readonly id: string };
        readonly take: number;
      },
    ): Promise<ReservationReadRow[]>;
  };
  readonly limits: PageLimits;
}

export type ListReservationsUseCase = (
  input: ListReservationsInput,
) => Promise<Page<ReservationView>>;

export function createListReservations(
  deps: ListReservationsDependencies,
): ListReservationsUseCase {
  return async (input) => {
    const limit = resolveLimit(input.limit, deps.limits);
    const decoded = decodeCursor(input.cursor, cursorSchema);
    const rows = await deps.reader.listPage(input.scope, {
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.donationId === undefined
        ? {}
        : { donationId: input.donationId }),
      ...(decoded === undefined
        ? {}
        : { after: { createdAt: new Date(decoded.c), id: decoded.i } }),
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      rows.length > limit && last !== undefined
        ? encodeCursor({ c: last.createdAt.toISOString(), i: last.id })
        : null;
    return { items: page.map(toReservationView), nextCursor };
  };
}
