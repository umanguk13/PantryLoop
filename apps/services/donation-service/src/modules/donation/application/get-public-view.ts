import { notFound } from "@pantryloop/backend-common";
import type { AppError } from "@pantryloop/backend-common";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import type { PublicLocationView } from "./read-donation.ts";

/**
 * NGO public view of a Donation (FR-102, AC-011). Only a member of a VERIFIED NGO organization can read it,
 * and only while the Listing_Status is PUBLISHED. Every other caller and every other state gets the same
 * NOT_FOUND, with a DENIED audit event that carries no private data. The shape holds the public listing
 * fields and the Public_Location only: no storage key, no organization, creator or reservation identifier.
 */

const NGO_ROLES: readonly string[] = ["NGO_ADMIN", "NGO_STAFF"];

export interface PublicImageView {
  readonly id: string;
  readonly contentType: string;
  readonly position: number;
}

export interface DonationPublicView {
  readonly id: string;
  readonly version: number;
  readonly availabilityStatus: string;
  readonly foodName: string;
  readonly description: string | null;
  readonly categoryCode: string | null;
  readonly foodConditionCode: string | null;
  readonly allergenMode: string | null;
  readonly allergenCodes: readonly string[];
  readonly storageCodes: readonly string[];
  readonly handlingCodes: readonly string[];
  readonly preparedAt: string | null;
  readonly useByAt: string | null;
  readonly collectionWindowStartAt: string | null;
  readonly collectionDeadlineAt: string | null;
  readonly quantity: number | null;
  readonly unitCode: string | null;
  readonly publishedAt: string | null;
  readonly publicLocation: PublicLocationView | null;
  readonly images: readonly PublicImageView[];
}

export interface GetPublicViewCommand {
  readonly userId: string;
  /** Membership role from the live check. */
  readonly role: string;
  /** Organization status from the live check. */
  readonly organizationStatus: string;
  readonly donationId: string;
  readonly correlationId?: string;
}

export interface GetPublicViewDeps {
  readonly uow: DonationUnitOfWork;
}

type Outcome =
  | { readonly kind: "done"; readonly body: DonationPublicView }
  | { readonly kind: "rejected"; readonly error: AppError };

const iso = (value: Date | null): string | null =>
  value === null ? null : value.toISOString();

export async function getPublicView(
  deps: GetPublicViewDeps,
  command: GetPublicViewCommand,
): Promise<DonationPublicView> {
  const { donationId } = command;
  const correlation =
    command.correlationId === undefined
      ? {}
      : { correlationId: command.correlationId };

  const outcome = await deps.uow.run(
    async ({ repositories, audit }): Promise<Outcome> => {
      const deny = async (reasonCode: string): Promise<Outcome> => {
        await audit.record({
          actor: command.userId,
          action: "ACCESS_DENIED",
          resource: `donation:${donationId}`,
          outcome: "DENIED",
          ...correlation,
          metadata: { resourceType: "donation", reasonCode },
        });
        return { kind: "rejected", error: notFound() };
      };

      if (!NGO_ROLES.includes(command.role)) return deny("NOT_NGO_MEMBER");
      if (command.organizationStatus !== "VERIFIED") {
        return deny("ORGANIZATION_NOT_VERIFIED");
      }
      const view =
        await repositories.donations.findPublishedForPublic(donationId);
      if (view === null) return deny("NOT_PUBLISHED");

      const location = view.locationPublic;
      return {
        kind: "done",
        body: {
          id: view.id,
          version: view.aggregateVersion,
          availabilityStatus: view.availabilityStatus,
          foodName: view.foodName,
          description: view.description,
          categoryCode: view.categoryCode,
          foodConditionCode: view.foodConditionCode,
          allergenMode: view.allergenMode,
          allergenCodes: view.allergenCodes,
          storageCodes: view.storageCodes,
          handlingCodes: view.handlingCodes,
          preparedAt: iso(view.preparedAt),
          useByAt: iso(view.useByAt),
          collectionWindowStartAt: iso(view.collectionWindowStartAt),
          collectionDeadlineAt: iso(view.collectionDeadlineAt),
          quantity:
            view.currentQuantity === null ? null : Number(view.currentQuantity),
          unitCode: view.currentUnitCode,
          publishedAt: iso(view.publishedAt),
          publicLocation:
            location === null
              ? null
              : {
                  approxLat: location.approxLat,
                  approxLng: location.approxLng,
                  publicLabel: location.publicLabel,
                  localityLabel: location.localityLabel,
                },
          images: view.images.map((image) => ({
            id: image.id,
            contentType: image.contentType,
            position: image.position,
          })),
        },
      };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;
  return outcome.body;
}
