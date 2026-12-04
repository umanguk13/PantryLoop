import { z } from "zod";
import {
  AVAILABILITY_STATUSES,
  LISTING_STATUSES,
} from "../../application/list-donations.ts";

/**
 * Query schemas for the read routes (FR-100, FR-104). Unknown keys are rejected. The maximum limit is a
 * configured engineering value, so it is applied by the use case, not here.
 */

const limit = z.coerce.number().int().positive();
const cursor = z.string().min(1).max(512);

export const listDonationsQuerySchema = z.strictObject({
  listingStatus: z.enum(LISTING_STATUSES).optional(),
  availabilityStatus: z.enum(AVAILABILITY_STATUSES).optional(),
  limit: limit.optional(),
  cursor: cursor.optional(),
});

export const historyQuerySchema = z.strictObject({
  limit: limit.optional(),
  cursor: cursor.optional(),
});

/** Throws ZodError, which the shared error handler maps to VALIDATION_FAILED (400). */
export function parseListDonationsQuery(query: unknown) {
  return listDonationsQuerySchema.parse(query);
}

export function parseHistoryQuery(query: unknown) {
  return historyQuerySchema.parse(query);
}
