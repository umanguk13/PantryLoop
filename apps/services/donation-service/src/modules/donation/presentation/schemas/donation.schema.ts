import { z } from "zod";
import type { CreateDonationInput } from "../../application/create-donation.ts";
import type { SetPickupLocationInput } from "../../application/set-pickup-location.ts";
import {
  EDITABLE_FIELD_CODES,
  type EditDonationInput,
} from "../../application/edit-donation.ts";

/**
 * Request schemas for the donation routes (NFR-003). Technical limits are engineering values, not Product
 * Owner policy. Catalog membership is checked in the use case, where the configured catalogs are known.
 */

export const FOOD_NAME_MAX_LENGTH = 200;
export const DESCRIPTION_MAX_LENGTH = 2000;
const CODE_MAX_LENGTH = 64;
const CODE_LIST_MAX_ITEMS = 50;
/** Decimal(12,3): nine integer digits, three decimals. */
const QUANTITY_MAX = 999_999_999;

const code = z.string().trim().min(1).max(CODE_MAX_LENGTH);

const codeSet = z
  .array(code)
  .max(CODE_LIST_MAX_ITEMS)
  .refine((items) => new Set(items).size === items.length, {
    message: "codes must be distinct",
  });

/** ISO 8601 instant with an explicit offset, stored as UTC (FR-030). */
const instant = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

const quantity = z
  .number()
  .finite()
  .gt(0)
  .max(QUANTITY_MAX)
  .refine((value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6, {
    message: "at most three decimal places",
  });

/**
 * POST /api/v1/donations body. Only `foodName` is required (FR-008). Unknown keys are rejected, so a client
 * cannot submit an organization, status, version or owner (FR-001, SEC-001).
 */
export const createDonationBodySchema = z
  .strictObject({
    foodName: z.string().trim().min(1).max(FOOD_NAME_MAX_LENGTH),
    description: z.string().max(DESCRIPTION_MAX_LENGTH).optional(),
    categoryCode: code.optional(),
    foodConditionCode: code.optional(),
    allergenMode: z.enum(["LISTED", "NONE_DECLARED", "UNKNOWN"]).optional(),
    allergenCodes: codeSet.optional(),
    storageCodes: codeSet.optional(),
    handlingCodes: codeSet.optional(),
    preparedAt: instant.optional(),
    useByAt: instant.optional(),
    collectionWindowStartAt: instant.optional(),
    collectionDeadlineAt: instant.optional(),
    quantity: quantity.optional(),
    unitCode: code.optional(),
  })
  .refine(
    (body) => (body.quantity === undefined) === (body.unitCode === undefined),
    {
      path: ["quantity"],
      message: "quantity and unitCode must be given together",
    },
  );

/** Parses the body. Throws ZodError, which the shared error handler maps to VALIDATION_FAILED (400). */
export function parseCreateDonationBody(body: unknown): CreateDonationInput {
  return createDonationBodySchema.parse(body);
}

/**
 * PATCH /api/v1/donations/{id} body. `expectedVersion` is required (FR-010). Every content field is optional
 * and may not be null. Unknown keys are rejected, so a client cannot submit status, owner or version fields.
 */
export const editDonationBodySchema = z.strictObject({
  expectedVersion: z.number().int().positive(),
  foodName: z.string().trim().min(1).max(FOOD_NAME_MAX_LENGTH).optional(),
  description: z.string().max(DESCRIPTION_MAX_LENGTH).optional(),
  categoryCode: code.optional(),
  foodConditionCode: code.optional(),
  allergenMode: z.enum(["LISTED", "NONE_DECLARED", "UNKNOWN"]).optional(),
  allergenCodes: codeSet.optional(),
  storageCodes: codeSet.optional(),
  handlingCodes: codeSet.optional(),
  preparedAt: instant.optional(),
  useByAt: instant.optional(),
  collectionWindowStartAt: instant.optional(),
  collectionDeadlineAt: instant.optional(),
  quantity: quantity.optional(),
  unitCode: code.optional(),
  declarationPolicyVersion: z.string().trim().min(1).max(64).optional(),
  aiSuggestedFieldCodes: z
    .array(z.enum(EDITABLE_FIELD_CODES))
    .max(EDITABLE_FIELD_CODES.length)
    .optional(),
});

/** Parses the PATCH body. Throws ZodError, which the shared error handler maps to VALIDATION_FAILED (400). */
export function parseEditDonationBody(body: unknown): EditDonationInput {
  const {
    expectedVersion,
    declarationPolicyVersion,
    aiSuggestedFieldCodes,
    ...fields
  } = editDonationBodySchema.parse(body);
  return {
    expectedVersion,
    fields,
    declarationPolicyVersion,
    aiSuggestedFieldCodes,
  };
}

const ADDRESS_MAX_LENGTH = 500;
const INSTRUCTIONS_MAX_LENGTH = 1000;
const LABEL_MAX_LENGTH = 200;
const POSTAL_CODE_MAX_LENGTH = 20;

/**
 * PUT /api/v1/donations/{id}/pickup-location body (FR-040, FR-047). A blank address, a non-finite or an
 * out-of-range coordinate is rejected. Unknown keys are rejected. `postalCode` feeds the label guard only.
 */
export const setPickupLocationBodySchema = z.strictObject({
  exactAddress: z.string().trim().min(1).max(ADDRESS_MAX_LENGTH),
  exactLat: z.number().finite().min(-90).max(90),
  exactLng: z.number().finite().min(-180).max(180),
  pickupInstructions: z.string().max(INSTRUCTIONS_MAX_LENGTH).optional(),
  publicLabel: z.string().trim().min(1).max(LABEL_MAX_LENGTH).optional(),
  localityLabel: z.string().trim().min(1).max(LABEL_MAX_LENGTH).optional(),
  postalCode: z.string().trim().max(POSTAL_CODE_MAX_LENGTH).optional(),
});

/** Parses the PUT body. Throws ZodError, which the shared error handler maps to VALIDATION_FAILED (400). */
export function parseSetPickupLocationBody(
  body: unknown,
): SetPickupLocationInput {
  return setPickupLocationBodySchema.parse(body);
}

const expectedVersion = z.number().int().positive();

/** POST /api/v1/donations/{id}/publish body (FR-060). A missing confirmation is reported by the use case. */
export const publishDonationBodySchema = z.strictObject({
  expectedVersion,
  declarationPolicyVersion: z.string().trim().min(1).max(64).optional(),
});

export function parsePublishDonationBody(body: unknown): {
  expectedVersion: number;
  declarationPolicyVersion: string | undefined;
} {
  const parsed = publishDonationBodySchema.parse(body);
  return {
    expectedVersion: parsed.expectedVersion,
    declarationPolicyVersion: parsed.declarationPolicyVersion,
  };
}

/** POST /pause and POST /resume body (FR-064, FR-065). */
export const versionOnlyBodySchema = z.strictObject({ expectedVersion });

export function parseVersionOnlyBody(body: unknown): {
  expectedVersion: number;
} {
  return versionOnlyBodySchema.parse(body);
}

/** POST /cancel body (FR-066). The reason catalog is not decided, so only the code format is checked. */
export const cancelDonationBodySchema = z.strictObject({
  expectedVersion,
  reasonCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
});

export function parseCancelDonationBody(body: unknown): {
  expectedVersion: number;
  reasonCode: string;
} {
  return cancelDonationBodySchema.parse(body);
}
