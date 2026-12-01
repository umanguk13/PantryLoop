import {
  badRequest,
  generateCorrelationId,
  notFound,
} from "@pantryloop/backend-common";
import type { AppError } from "@pantryloop/backend-common";
import { canEditContentFields } from "../domain/edit-lock.ts";
import { evaluateReservable } from "../domain/hold.ts";
import type { HoldKind } from "../domain/hold.ts";
import {
  approximateCoordinates,
  InvalidLocationInputError,
} from "../domain/location-approximation.ts";
import { checkPublicLabel } from "../domain/public-label-guard.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import { buildDonationUpdated } from "../../../messaging/events.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import {
  donationNotEditable,
  editLockedByReservation,
  policyNotConfigured,
  publicLabelContainsPrivateData,
} from "../presentation/errors.ts";
import { assertMayDraft } from "./create-donation.ts";
import type { CreateDonationActor } from "./create-donation.ts";

/**
 * Write the pickup location of a Donation (FR-040 to FR-043, FR-047, FR-048). One transaction holds the row
 * lock, checks the Edit_Lock, writes the private and the derived public row, bumps the version, audits and,
 * for a PUBLISHED donation, emits `DonationUpdated` (field codes only, no location data).
 *
 * The response carries the public location only (FR-046). The private shape is returned solely by
 * `getPrivateLocation`.
 */

export interface SetPickupLocationInput {
  readonly exactAddress: string;
  readonly exactLat: number;
  readonly exactLng: number;
  readonly pickupInstructions?: string | undefined;
  readonly publicLabel?: string | undefined;
  readonly localityLabel?: string | undefined;
  /** Used only by the label guard (FR-043). It is not stored separately. */
  readonly postalCode?: string | undefined;
}

export interface SetPickupLocationCommand {
  readonly actor: CreateDonationActor;
  readonly donationId: string;
  readonly input: SetPickupLocationInput;
  readonly correlationId?: string;
}

export interface SetPickupLocationDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
  readonly now?: () => Date;
}

/** Public shape only. No exact address, coordinate or instruction. */
export interface PickupLocationWriteBody {
  readonly donationId: string;
  readonly version: number;
  readonly publicLocation: {
    readonly approxLat: number;
    readonly approxLng: number;
    readonly publicLabel: string | null;
    readonly localityLabel: string | null;
  };
}

export interface SetPickupLocationResult {
  readonly status: 200;
  readonly body: PickupLocationWriteBody;
}

type Outcome =
  | { readonly kind: "done"; readonly result: SetPickupLocationResult }
  | { readonly kind: "rejected"; readonly error: AppError };

const invalid = (field: string, code: string): AppError =>
  badRequest("The request is invalid.", { issues: [{ field, code }] });

/** Defensive re-check of FR-047 for callers that bypass the route schema. */
function assertValidInput(input: SetPickupLocationInput): void {
  if (input.exactAddress.trim().length === 0) {
    throw invalid("exactAddress", "BLANK");
  }
  const inRange = (value: number, limit: number): boolean =>
    Number.isFinite(value) && value >= -limit && value <= limit;
  if (!inRange(input.exactLat, 90)) throw invalid("exactLat", "OUT_OF_RANGE");
  if (!inRange(input.exactLng, 180)) throw invalid("exactLng", "OUT_OF_RANGE");
}

export async function setPickupLocation(
  deps: SetPickupLocationDeps,
  command: SetPickupLocationCommand,
): Promise<SetPickupLocationResult> {
  const { actor, input, donationId } = command;
  assertMayDraft(actor);
  assertValidInput(input);
  // FR-042: fail closed before any write when the precision is not decided.
  const precision = deps.policy.publicCoordinatePrecisionMeters;
  if (precision === undefined) throw policyNotConfigured();

  const now = (deps.now ?? (() => new Date()))();
  const scope: TenantScope = actor.scope;
  const correlation =
    command.correlationId === undefined
      ? {}
      : { correlationId: command.correlationId };

  const outcome = await deps.uow.run(
    async ({ repositories, audit, outbox, lockDonation }): Promise<Outcome> => {
      const deny = async (
        reasonCode: string,
        error: AppError,
      ): Promise<Outcome> => {
        await audit.record({
          actor: scope.userId,
          action: "ACCESS_DENIED",
          resource: `donation:${donationId}`,
          outcome: "DENIED",
          ...correlation,
          metadata: { resourceType: "donation", reasonCode },
        });
        return { kind: "rejected", error };
      };

      await lockDonation(donationId);
      const row = await repositories.donations.findById(scope, donationId);
      if (row === null) return deny("NOT_FOUND", notFound());

      // FR-013, FR-014: a location write is a Content_Field change.
      const lock = canEditContentFields(
        row.listingStatus,
        row.availabilityStatus,
      );
      if (!lock.allowed) {
        return deny(
          lock.code,
          lock.code === "EDIT_LOCKED_BY_RESERVATION"
            ? editLockedByReservation()
            : donationNotEditable(),
        );
      }

      // FR-043: neither label may repeat the address line or the postal code of this same write.
      const privateText = {
        addressLine: input.exactAddress,
        postalCode: input.postalCode ?? "",
      };
      for (const label of [input.publicLabel, input.localityLabel]) {
        if (label !== undefined && !checkPublicLabel(label, privateText).ok) {
          throw publicLabelContainsPrivateData();
        }
      }

      let approx;
      try {
        approx = approximateCoordinates(
          { latitude: input.exactLat, longitude: input.exactLng },
          precision,
        );
      } catch (error) {
        if (error instanceof InvalidLocationInputError) {
          throw error.code === "INVALID_PRECISION"
            ? policyNotConfigured()
            : invalid("exactLat", "OUT_OF_RANGE");
        }
        throw error;
      }

      const priv = await repositories.locations.upsertPrivate(
        scope,
        donationId,
        {
          exactAddress: input.exactAddress.trim(),
          exactLat: input.exactLat,
          exactLng: input.exactLng,
          pickupInstructions: input.pickupInstructions ?? null,
        },
      );
      const pub = await repositories.locations.upsertPublic(scope, donationId, {
        approxLat: approx.latitude,
        approxLng: approx.longitude,
        publicLabel: input.publicLabel ?? null,
        localityLabel: input.localityLabel ?? null,
      });
      if (priv === null || pub === null) return deny("NOT_FOUND", notFound());

      const updated = await repositories.donations.update(
        scope,
        donationId,
        row.aggregateVersion,
        { updatedAt: now },
      );
      if (updated === null) return deny("NOT_FOUND", notFound());
      const version = updated.aggregateVersion;

      await audit.record({
        actor: scope.userId,
        action: "DONATION_LOCATION_WRITTEN",
        resource: `donation:${donationId}`,
        outcome: "SUCCESS",
        ...correlation,
        metadata: {
          donationId,
          donorOrganizationId: scope.organizationId,
          aggregateVersion: version,
        },
      });

      if (row.listingStatus === "PUBLISHED") {
        const holds = await repositories.holds.listActive(scope, donationId);
        const reservable =
          updated.collectionDeadlineAt !== null &&
          updated.currentQuantity !== null &&
          evaluateReservable({
            listingStatus: updated.listingStatus,
            availabilityStatus: updated.availabilityStatus,
            activeHolds: holds.map((hold) => hold.kind as HoldKind),
            collectionDeadline: updated.collectionDeadlineAt,
            now,
            currentQuantity: Number(updated.currentQuantity),
          }).reservable;
        await outbox.add(
          buildDonationUpdated(
            {
              donationId,
              aggregateVersion: version,
              reservable,
              changedFieldCodes: ["pickupLocation"],
            },
            {
              correlationId: command.correlationId ?? generateCorrelationId(),
              occurredAt: now.toISOString(),
            },
          ),
        );
      }

      return {
        kind: "done",
        result: {
          status: 200,
          body: {
            donationId,
            version,
            publicLocation: {
              approxLat: pub.approxLat,
              approxLng: pub.approxLng,
              publicLabel: pub.publicLabel,
              localityLabel: pub.localityLabel,
            },
          },
        },
      };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;
  return outcome.result;
}
