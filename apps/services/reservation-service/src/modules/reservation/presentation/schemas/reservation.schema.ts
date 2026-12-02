/**
 * Request schema for `POST /api/v1/reservations` (FR-004, FR-008, FR-011, NFR-003, API-003).
 *
 * The body is strict: any unknown field, including a `quantity`, is rejected with `VALIDATION_FAILED`
 * because a reservation always claims the whole quantity (FR-004). Issues carry the field path and a
 * stable issue code only. The submitted value is never echoed.
 */
import { badRequest } from "@pantryloop/backend-common";
import { z } from "zod";
import {
  FULFILLMENT_MODES,
  type FulfillmentMode,
} from "../../domain/reservation-status.ts";
import { MAX_IDEMPOTENCY_KEY_LENGTH } from "../../infrastructure/idempotency/idempotency-store.ts";
import { idempotencyKeyRequired } from "../errors.ts";

export const reserveBodySchema = z.strictObject({
  donationId: z.uuid(),
  /** The NGO organization the caller reserves for. Membership is verified against Organization_Service. */
  organizationId: z.uuid(),
  fulfillmentMode: z.enum(FULFILLMENT_MODES),
});

export interface ReserveBody {
  readonly donationId: string;
  readonly organizationId: string;
  readonly fulfillmentMode: FulfillmentMode;
}

/** Parses the body or throws `VALIDATION_FAILED` with value-free issues. */
export function parseReserveBody(input: unknown): ReserveBody {
  const result = reserveBodySchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join("."),
      code: issue.code,
    }));
    throw badRequest("The request body is not valid.", { issues });
  }
  return {
    donationId: result.data.donationId,
    organizationId: result.data.organizationId,
    fulfillmentMode: result.data.fulfillmentMode,
  };
}

/** The `Idempotency-Key` header value, or throws `IDEMPOTENCY_KEY_REQUIRED` (FR-008, API-003). */
export function parseIdempotencyKeyHeader(value: string | undefined): string {
  if (
    value === undefined ||
    value.trim().length === 0 ||
    value.length > MAX_IDEMPOTENCY_KEY_LENGTH
  ) {
    throw idempotencyKeyRequired();
  }
  return value;
}
