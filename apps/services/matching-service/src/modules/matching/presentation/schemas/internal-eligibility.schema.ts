import { z } from "zod";
import type { EvaluateEligibilityCommand } from "../../application/evaluate-eligibility.ts";
import { parseInput } from "./parse.ts";

/**
 * Body of `POST /internal/v1/eligibility/evaluate` (FR-025). The snapshots are caller supplied and
 * authoritative, so they are validated strictly: every object rejects unknown keys. A snapshot that carries
 * an exact address, exact coordinates or a contact field therefore fails validation instead of being
 * accepted and echoed (SEC-004, PRV-001). The bounds on array sizes are technical limits, not policy.
 * Field names are placeholders until the Donation and Reservation specs fix them (A-10, OD-11).
 */
const id = z.string().min(1).max(128);
const code = z.string().min(1).max(100);
const instant = z.iso.datetime({ offset: true });
const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);

const donationSchema = z.strictObject({
  donationId: id,
  aggregateVersion: z.number().int().min(0),
  listingStatus: z.enum([
    "DRAFT",
    "PUBLISHED",
    "PAUSED",
    "CANCELLED",
    "EXPIRED",
    "RESERVED",
    "COMPLETED",
  ]),
  categoryCode: code,
  quantity: z.number().positive(),
  unit: code,
  collectionDeadline: instant,
  pickupWindow: z.strictObject({ from: instant, to: instant }),
  handlingStorageTags: z.array(code).max(100),
  approxLat: lat,
  approxLng: lng,
  approxPrecisionMeters: z.number().min(0),
});

const serviceAreaSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("RADIUS"),
    centerLat: lat,
    centerLng: lng,
    radiusMeters: z.number().positive(),
  }),
  z.strictObject({
    kind: z.literal("POLYGON"),
    vertices: z.array(z.strictObject({ lat, lng })).min(3).max(1000),
  }),
]);

const organizationSchema = z.strictObject({
  organizationId: id,
  aggregateVersion: z.number().int().min(0),
  organizationType: z.literal("NGO"),
  verificationStatus: z.enum(["PENDING", "VERIFIED", "REJECTED", "SUSPENDED"]),
  serviceAreas: z.array(serviceAreaSchema).max(100),
  capabilityCodes: z.array(code).max(200),
  capacityValue: z.number().min(0).optional(),
  capacityUnit: code.optional(),
  readinessFlag: z.boolean().optional(),
});

const evaluateBodySchema = z.strictObject({
  donation: donationSchema,
  organization: organizationSchema,
  policyVersionId: z.uuid().optional(),
  /** Reservation may skip scoring. Absent means false. */
  includeScore: z.boolean().optional(),
});

export function parseEvaluateBody(body: unknown): EvaluateEligibilityCommand {
  const parsed = parseInput(evaluateBodySchema, body);
  const org = parsed.organization;
  return {
    donation: parsed.donation,
    // Optional fields are copied only when present (exactOptionalPropertyTypes).
    organization: {
      organizationId: org.organizationId,
      aggregateVersion: org.aggregateVersion,
      organizationType: org.organizationType,
      verificationStatus: org.verificationStatus,
      serviceAreas: org.serviceAreas,
      capabilityCodes: org.capabilityCodes,
      ...(org.capacityValue !== undefined && {
        capacityValue: org.capacityValue,
      }),
      ...(org.capacityUnit !== undefined && { capacityUnit: org.capacityUnit }),
      ...(org.readinessFlag !== undefined && {
        readinessFlag: org.readinessFlag,
      }),
    },
    includeScore: parsed.includeScore ?? false,
    ...(parsed.policyVersionId !== undefined && {
      policyVersionId: parsed.policyVersionId,
    }),
  };
}
