import { badRequest } from "@pantryloop/backend-common";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import { policyNotConfigured } from "../presentation/errors.ts";
import {
  toDonationRepresentation,
  type DonationRepresentation,
} from "./donation-representation.ts";
import { decodeCursor, encodeCursor, resolveLimit } from "./pagination.ts";

/**
 * List the Donations of the caller's active Donor_Organization (FR-100, AC-011). Always scoped by the
 * Tenant_Scope. Items use the owner shape without any location, so no private field can appear.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const LISTING_STATUSES = [
  "DRAFT",
  "PUBLISHED",
  "PAUSED",
  "CANCELLED",
  "EXPIRED",
] as const;
export const AVAILABILITY_STATUSES = [
  "AVAILABLE",
  "RESERVED",
  "COMPLETED",
] as const;

export interface ListDonationsCommand {
  readonly scope: TenantScope;
  readonly listingStatus?: (typeof LISTING_STATUSES)[number];
  readonly availabilityStatus?: (typeof AVAILABILITY_STATUSES)[number];
  readonly limit?: number;
  readonly cursor?: string;
}

export interface ListDonationsDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
}

export interface DonationPage {
  readonly items: readonly DonationRepresentation[];
  readonly nextCursor: string | null;
}

export async function listDonations(
  deps: ListDonationsDeps,
  command: ListDonationsCommand,
): Promise<DonationPage> {
  const limit = resolveLimit(command.limit, {
    defaultLimit: deps.policy.listDefaultLimit,
    maxLimit: deps.policy.listMaxLimit,
  });
  if (limit === undefined) throw policyNotConfigured();
  if (!Number.isInteger(limit) || limit < 1) {
    throw badRequest("The limit is invalid.");
  }
  const afterId =
    command.cursor === undefined
      ? undefined
      : (decodeCursor(command.cursor, 1)[0] as string);
  if (afterId !== undefined && !UUID.test(afterId)) {
    throw badRequest("The cursor is invalid.");
  }

  const rows = await deps.uow.run(({ repositories }) =>
    repositories.donations.list(command.scope, {
      ...(command.listingStatus !== undefined && {
        listingStatus: command.listingStatus,
      }),
      ...(command.availabilityStatus !== undefined && {
        availabilityStatus: command.availabilityStatus,
      }),
      // One extra row tells whether a further page exists.
      limit: limit + 1,
      ...(afterId !== undefined && { afterId }),
    }),
  );
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(toDonationRepresentation),
    nextCursor:
      rows.length > limit && last !== undefined
        ? encodeCursor([last.id])
        : null,
  };
}
