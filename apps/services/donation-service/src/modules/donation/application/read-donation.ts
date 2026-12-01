import { notFound } from "@pantryloop/backend-common";
import type { AppError } from "@pantryloop/backend-common";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import {
  toDonationRepresentation,
  type DonationRepresentation,
} from "./donation-representation.ts";

/**
 * Owner and admin read of one Donation (FR-101, FR-103, AC-005, AC-011). A Donor_Role member reads only
 * Donations of the Tenant_Scope organization. A Platform_Admin reads any Donation. The response carries the
 * Public_Location only. Every other caller and every unknown id gets the same NOT_FOUND, and a donor-side
 * miss writes a DENIED audit event that carries no private data.
 */

/** Who is reading. A Platform_Admin holds no Membership and therefore no Tenant_Scope. */
export type DonationReader =
  | {
      readonly kind: "DONOR";
      readonly scope: TenantScope;
      readonly role: string;
    }
  | { readonly kind: "PLATFORM_ADMIN"; readonly userId: string };

export const DONOR_READER_ROLES: readonly string[] = [
  "DONOR_ADMIN",
  "DONOR_STAFF",
];

export interface PublicLocationView {
  readonly approxLat: number;
  readonly approxLng: number;
  readonly publicLabel: string | null;
  readonly localityLabel: string | null;
}

export interface DonationOwnerView extends DonationRepresentation {
  readonly publicLocation: PublicLocationView | null;
}

export interface ReadDonationCommand {
  readonly reader: DonationReader;
  readonly donationId: string;
  readonly correlationId?: string;
}

export interface ReadDonationDeps {
  readonly uow: DonationUnitOfWork;
}

export function readerUserId(reader: DonationReader): string {
  return reader.kind === "DONOR" ? reader.scope.userId : reader.userId;
}

type Outcome =
  | { readonly kind: "done"; readonly body: DonationOwnerView }
  | { readonly kind: "rejected"; readonly error: AppError };

export async function readDonation(
  deps: ReadDonationDeps,
  command: ReadDonationCommand,
): Promise<DonationOwnerView> {
  const { reader, donationId } = command;
  const correlation =
    command.correlationId === undefined
      ? {}
      : { correlationId: command.correlationId };

  const outcome = await deps.uow.run(
    async ({ repositories, audit }): Promise<Outcome> => {
      const deny = async (reasonCode: string): Promise<Outcome> => {
        await audit.record({
          actor: readerUserId(reader),
          action: "ACCESS_DENIED",
          resource: `donation:${donationId}`,
          outcome: "DENIED",
          ...correlation,
          metadata: { resourceType: "donation", reasonCode },
        });
        return { kind: "rejected", error: notFound() };
      };

      if (reader.kind === "PLATFORM_ADMIN") {
        const row =
          await repositories.donations.findByIdForInternal(donationId);
        if (row === null) return { kind: "rejected", error: notFound() };
        const location =
          await repositories.locations.findPublicForInternal(donationId);
        return { kind: "done", body: toOwnerView(row, location) };
      }

      if (!DONOR_READER_ROLES.includes(reader.role)) {
        return deny("NOT_DONOR_ROLE");
      }
      const row = await repositories.donations.findById(
        reader.scope,
        donationId,
      );
      if (row === null) return deny("NOT_FOUND");
      const location = await repositories.locations.findPublic(
        reader.scope,
        donationId,
      );
      return { kind: "done", body: toOwnerView(row, location) };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;
  return outcome.body;
}

function toOwnerView(
  row: Parameters<typeof toDonationRepresentation>[0],
  location: {
    approxLat: number;
    approxLng: number;
    publicLabel: string | null;
    localityLabel: string | null;
  } | null,
): DonationOwnerView {
  return {
    ...toDonationRepresentation(row),
    publicLocation:
      location === null
        ? null
        : {
            approxLat: location.approxLat,
            approxLng: location.approxLng,
            publicLabel: location.publicLabel,
            localityLabel: location.localityLabel,
          },
  };
}
