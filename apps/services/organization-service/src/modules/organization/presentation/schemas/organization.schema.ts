/**
 * Request and response schemas for organization registration (FR-001, FR-005, NFR-003).
 *
 * Validation failures are turned into field-level issues that carry the field path and a stable
 * issue code only. The submitted value is never echoed (FR-005).
 */
import { badRequest } from "@pantryloop/backend-common";
import { z } from "zod";
import { ORGANIZATION_TYPES } from "../../domain/role-compatibility.ts";

export const MAX_NAME_LENGTH = 200;
export const MAX_LABEL_LENGTH = 100;
export const MAX_DESCRIPTION_LENGTH = 2000;

const requiredText = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z.string().trim().min(1).max(max).nullish();

export const registerOrganizationBodySchema = z.strictObject({
  organizationType: z.enum(
    ORGANIZATION_TYPES as unknown as [string, ...string[]],
  ),
  legalName: requiredText(MAX_NAME_LENGTH),
  displayName: requiredText(MAX_NAME_LENGTH),
  publicLabel: optionalText(MAX_LABEL_LENGTH),
  description: optionalText(MAX_DESCRIPTION_LENGTH),
});

export interface RegisterOrganizationBody {
  readonly organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER";
  readonly legalName: string;
  readonly displayName: string;
  readonly publicLabel: string | null;
  readonly description: string | null;
}

/** Parses the body or throws `VALIDATION_FAILED` with value-free issues. */
export function parseRegisterOrganizationBody(
  input: unknown,
): RegisterOrganizationBody {
  const result = registerOrganizationBodySchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join("."),
      code: issue.code,
    }));
    throw badRequest("The request body is not valid.", { issues });
  }
  const data = result.data;
  return {
    organizationType:
      data.organizationType as RegisterOrganizationBody["organizationType"],
    legalName: data.legalName,
    displayName: data.displayName,
    publicLabel: data.publicLabel ?? null,
    description: data.description ?? null,
  };
}

const nullableText = (max: number) =>
  z.string().trim().min(1).max(max).nullable().optional();

export const updateProfileBodySchema = z
  .strictObject({
    expectedVersion: z.number().int().min(1),
    displayName: requiredText(MAX_NAME_LENGTH).optional(),
    legalName: requiredText(MAX_NAME_LENGTH).optional(),
    publicLabel: nullableText(MAX_LABEL_LENGTH),
    description: nullableText(MAX_DESCRIPTION_LENGTH),
  })
  .refine(
    (b) =>
      b.displayName !== undefined ||
      b.legalName !== undefined ||
      b.publicLabel !== undefined ||
      b.description !== undefined,
    { message: "no_changes", path: ["body"] },
  );

/** Only fields present in the request are set. `null` clears a nullable field. */
export interface UpdateProfileBody {
  readonly expectedVersion: number;
  readonly displayName?: string;
  readonly legalName?: string;
  readonly publicLabel?: string | null;
  readonly description?: string | null;
}

/** Parses the PATCH body or throws `VALIDATION_FAILED` with value-free issues (FR-005 style). */
export function parseUpdateProfileBody(input: unknown): UpdateProfileBody {
  const result = updateProfileBodySchema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.map(String).join("."),
      code: issue.code,
    }));
    throw badRequest("The request body is not valid.", { issues });
  }
  const d = result.data;
  return {
    expectedVersion: d.expectedVersion,
    ...(d.displayName !== undefined ? { displayName: d.displayName } : {}),
    ...(d.legalName !== undefined ? { legalName: d.legalName } : {}),
    ...(d.publicLabel !== undefined ? { publicLabel: d.publicLabel } : {}),
    ...(d.description !== undefined ? { description: d.description } : {}),
  };
}

/** Public shape (FR-013, PRV-001): no legal name, contact, address, status or version. */
export interface PublicProfileResponse {
  readonly id: string;
  readonly organizationType: string;
  readonly displayName: string;
  readonly publicLabel: string | null;
  readonly description: string | null;
}

/** Member shape (FR-014): public profile fields plus status, version and the caller's role. */
export interface MemberOrganizationResponse extends PublicProfileResponse {
  readonly status: string;
  readonly aggregateVersion: number;
  readonly callerRole: string;
}

/** Admin shape (FR-014): member shape plus the private legal name. */
export interface AdminOrganizationResponse extends MemberOrganizationResponse {
  readonly legalName: string;
}

/** One row of `GET /api/v1/organizations` (FR-066). No private fields. */
export interface OrganizationListItem {
  readonly id: string;
  readonly organizationType: string;
  readonly status: string;
  readonly role: string;
  readonly displayName: string | null;
}

/** Response of `POST /api/v1/organizations`: the Admin_Role caller may see the legal name. */
export interface RegisteredOrganizationResponse {
  readonly id: string;
  readonly organizationType: string;
  readonly status: string;
  readonly aggregateVersion: number;
  readonly legalName: string;
  readonly displayName: string;
  readonly publicLabel: string | null;
  readonly description: string | null;
  readonly membership: {
    readonly userId: string;
    readonly role: string;
    readonly status: string;
  };
  readonly createdAt: string;
}
