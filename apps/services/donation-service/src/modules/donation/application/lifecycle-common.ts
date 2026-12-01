import { notFound } from "@pantryloop/backend-common";
import type { AppError } from "@pantryloop/backend-common";
import { evaluateReservable } from "../domain/hold.ts";
import type { HoldKind } from "../domain/hold.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { Prisma } from "../infrastructure/prisma/generated/client.ts";
import type { AuditWriterPort } from "../infrastructure/prisma/unit-of-work.ts";
import {
  organizationNotVerified,
  organizationSuspended,
  organizationTypeNotAllowed,
} from "../presentation/errors.ts";
import type { CreateDonationActor } from "./create-donation.ts";

/** Helpers shared by publish, pause, resume and cancel (FR-060 to FR-067). */

export type DonationRow = Prisma.DonationGetPayload<object>;

const DONOR_ROLES: readonly string[] = ["DONOR_ADMIN", "DONOR_STAFF"];

/** Only a Donor_Role member may use a lifecycle action. The organization status is checked separately. */
export function assertDonorRole(actor: CreateDonationActor): void {
  if (!DONOR_ROLES.includes(actor.role)) throw organizationTypeNotAllowed();
}

/** FR-062. Publication and resumption need a VERIFIED organization. */
export function assertOrganizationVerified(actor: CreateDonationActor): void {
  if (actor.organizationStatus === "SUSPENDED") throw organizationSuspended();
  if (actor.organizationStatus !== "VERIFIED") throw organizationNotVerified();
}

export type LifecycleOutcome<R> =
  | { readonly kind: "done"; readonly result: R }
  | { readonly kind: "rejected"; readonly error: AppError };

/**
 * Audits the denial and returns it as an outcome. The caller throws it after the transaction commits,
 * because throwing inside would roll the audit row back.
 */
export async function denyLifecycle<R>(
  audit: AuditWriterPort,
  scope: TenantScope,
  donationId: string,
  reasonCode: string,
  correlation: { correlationId?: string },
  error: AppError = notFound(),
): Promise<LifecycleOutcome<R>> {
  await audit.record({
    actor: scope.userId,
    action: "ACCESS_DENIED",
    resource: `donation:${donationId}`,
    outcome: "DENIED",
    ...correlation,
    metadata: { resourceType: "donation", reasonCode },
  });
  return { kind: "rejected", error };
}

/** Reservable flag for an event payload, from the row as it will be after the transition. */
export function reservableOf(
  row: DonationRow,
  activeHolds: readonly HoldKind[],
  now: Date,
): boolean {
  return (
    row.collectionDeadlineAt !== null &&
    row.currentQuantity !== null &&
    evaluateReservable({
      listingStatus: row.listingStatus,
      availabilityStatus: row.availabilityStatus,
      activeHolds,
      collectionDeadline: row.collectionDeadlineAt,
      now,
      currentQuantity: Number(row.currentQuantity),
    }).reservable
  );
}
