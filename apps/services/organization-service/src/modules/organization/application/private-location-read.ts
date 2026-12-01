/**
 * Owner-side private-location read (FR-120, PRV-002, ADR-0002 section 4).
 *
 * Fulfillment owns the LocationAccessGrant and checks it before calling. This service does NOT
 * validate grants. It checks only that the caller is a verified service with scope
 * `location:read-private` (router), that `purposeRef` is a well-formed opaque reference, and that
 * the location belongs to the organization. The caller must name the location explicitly: an
 * organization may own several and the spec defines no default pickup location.
 *
 * Every read writes one `location.private_read` Audit_Event in the same transaction. Metadata is
 * allowlisted to organizationId, locationId, purposeRef and callerService, so no address or
 * coordinate can reach it. An unknown or cross-organization location writes a DENIED row and
 * returns `not_found`. The returned record is never logged.
 */
import { badRequest } from "@pantryloop/backend-common";
import type { PrivateLocationRecord } from "../infrastructure/prisma/location.repository.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { OrganizationUnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";

/** Opaque reference: 8 to 128 chars, starts alphanumeric, no whitespace or address-like text. */
const PURPOSE_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

export function parsePurposeRef(value: unknown): string {
  if (typeof value !== "string" || !PURPOSE_REF.test(value)) {
    throw badRequest("The request is not valid.", {
      issues: [{ field: "purposeRef", code: "invalid_string" }],
    });
  }
  return value;
}

export interface PrivateLocationReadInput {
  readonly organizationId: string;
  readonly locationId: string;
  readonly purposeRef: string;
  /** Verified caller service name from the service token. */
  readonly callerService: string;
  readonly correlationId?: string | undefined;
}

export type PrivateLocationReadResult =
  | { readonly kind: "ok"; readonly location: PrivateLocationRecord }
  | { readonly kind: "not_found" };

export interface PrivateLocationReadDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
}

export function createPrivateLocationRead(deps: PrivateLocationReadDeps) {
  async function read(
    input: PrivateLocationReadInput,
  ): Promise<PrivateLocationReadResult> {
    return deps.uow.run(async ({ repositories, audit }) => {
      const location = await repositories.locations.getPrivateForInternal(
        input.organizationId,
        input.locationId,
      );
      await audit.record({
        actor: input.callerService,
        action: "location.private_read",
        resource: `location:${input.locationId}`,
        outcome: location === null ? "DENIED" : "SUCCESS",
        ...(input.correlationId === undefined
          ? {}
          : { correlationId: input.correlationId }),
        metadata: {
          organizationId: input.organizationId,
          locationId: input.locationId,
          purposeRef: input.purposeRef,
          callerService: input.callerService,
        },
      });
      return location === null
        ? ({ kind: "not_found" } as const)
        : ({ kind: "ok", location } as const);
    });
  }
  return { read };
}

export type PrivateLocationReader = ReturnType<
  typeof createPrivateLocationRead
>;
