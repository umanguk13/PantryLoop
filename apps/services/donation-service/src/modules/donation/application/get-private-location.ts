import { notFound } from "@pantryloop/backend-common";
import type { AppError } from "@pantryloop/backend-common";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";

/**
 * Private pickup location read (FR-044, FR-045, AC-013). Only a Donor_Role member of the owning organization
 * receives the private shape. Every other caller (NGO member, Platform_Admin, other tenant, unknown id,
 * donation without a location) gets the same NOT_FOUND. The read is audited. The response shape holds no
 * public-location field, and the caller must send it `Cache-Control: no-store`.
 */

export interface PrivateLocationBody {
  readonly donationId: string;
  readonly exactAddress: string;
  readonly exactLat: number;
  readonly exactLng: number;
  readonly pickupInstructions: string | null;
}

export interface GetPrivateLocationCommand {
  readonly scope: TenantScope;
  /** Membership role from the live check. */
  readonly role: string;
  readonly donationId: string;
  readonly correlationId?: string;
}

export interface GetPrivateLocationDeps {
  readonly uow: DonationUnitOfWork;
}

const DONOR_ROLES: readonly string[] = ["DONOR_ADMIN", "DONOR_STAFF"];
/** Audit purpose for the owner's own read. */
export const OWNER_READ_PURPOSE = "DONOR_OWNER_READ";

type Outcome =
  | { readonly kind: "done"; readonly body: PrivateLocationBody }
  | { readonly kind: "rejected"; readonly error: AppError };

export async function getPrivateLocation(
  deps: GetPrivateLocationDeps,
  command: GetPrivateLocationCommand,
): Promise<PrivateLocationBody> {
  const { scope, donationId } = command;
  const correlation =
    command.correlationId === undefined
      ? {}
      : { correlationId: command.correlationId };

  const outcome = await deps.uow.run(
    async ({ repositories, audit }): Promise<Outcome> => {
      const deny = async (reasonCode: string): Promise<Outcome> => {
        await audit.record({
          actor: scope.userId,
          action: "ACCESS_DENIED",
          resource: `donation:${donationId}`,
          outcome: "DENIED",
          ...correlation,
          metadata: { resourceType: "donation_location", reasonCode },
        });
        return { kind: "rejected", error: notFound() };
      };

      if (!DONOR_ROLES.includes(command.role)) return deny("NOT_DONOR_ROLE");
      const row = await repositories.locations.findPrivate(scope, donationId);
      if (row === null) return deny("NOT_FOUND");
      const donation = await repositories.donations.findById(scope, donationId);
      if (donation === null) return deny("NOT_FOUND");

      await audit.record({
        actor: scope.userId,
        action: "PRIVATE_LOCATION_READ",
        resource: `donation:${donationId}`,
        outcome: "SUCCESS",
        ...correlation,
        metadata: {
          donationId,
          donorOrganizationId: scope.organizationId,
          aggregateVersion: donation.aggregateVersion,
          purposeCode: OWNER_READ_PURPOSE,
        },
      });

      return {
        kind: "done",
        body: {
          donationId,
          exactAddress: row.exactAddress,
          exactLat: row.exactLat,
          exactLng: row.exactLng,
          pickupInstructions: row.pickupInstructions,
        },
      };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;
  return outcome.body;
}
