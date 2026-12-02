/**
 * Query schemas for the read routes (FR-070 to FR-074, NFR-003). Strict: an unknown parameter is rejected.
 * Issues carry the field path and a stable issue code only, never the submitted value.
 */
import { badRequest } from "@pantryloop/backend-common";
import { z } from "zod";
import { RESERVATION_STATUSES } from "../../domain/reservation-status.ts";

const MAX_CURSOR_LENGTH = 512;
const MAX_LIMIT_DIGITS = 6;

const limitParam = z
  .string()
  .regex(new RegExp(`^[1-9][0-9]{0,${String(MAX_LIMIT_DIGITS - 1)}}$`))
  .transform(Number);
const cursorParam = z.string().min(1).max(MAX_CURSOR_LENGTH);

export const listReservationsQuerySchema = z.strictObject({
  /** Which side the caller lists as. Required for non-admin callers. */
  side: z.enum(["NGO", "DONOR"]).optional(),
  /** The caller's own organization for that side. Membership is verified, never trusted. */
  organizationId: z.uuid().optional(),
  status: z.enum(RESERVATION_STATUSES).optional(),
  donationId: z.uuid().optional(),
  limit: limitParam.optional(),
  cursor: cursorParam.optional(),
});
export type ListReservationsQuery = z.output<
  typeof listReservationsQuerySchema
>;

export const noShowPatternsQuerySchema = z.strictObject({
  minCount: z
    .string()
    .regex(/^[1-9][0-9]{0,3}$/)
    .transform(Number)
    .optional(),
  limit: limitParam.optional(),
  cursor: cursorParam.optional(),
});
export type NoShowPatternsQuery = z.output<typeof noShowPatternsQuerySchema>;

export const statusHistoryQuerySchema = z.strictObject({
  limit: limitParam.optional(),
  cursor: cursorParam.optional(),
});
export type StatusHistoryQuery = z.output<typeof statusHistoryQuerySchema>;

function parseQuery<S extends z.ZodType>(
  schema: S,
  input: unknown,
): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join("."),
      code: issue.code,
    }));
    throw badRequest("The query is not valid.", { issues });
  }
  return result.data;
}

export const parseListReservationsQuery = (
  input: unknown,
): ListReservationsQuery => parseQuery(listReservationsQuerySchema, input);

export const parseStatusHistoryQuery = (input: unknown): StatusHistoryQuery =>
  parseQuery(statusHistoryQuerySchema, input);

export const parseNoShowPatternsQuery = (input: unknown): NoShowPatternsQuery =>
  parseQuery(noShowPatternsQuerySchema, input);
