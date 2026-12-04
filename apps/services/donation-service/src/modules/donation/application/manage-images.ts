import { randomUUID } from "node:crypto";
import { generateCorrelationId, notFound } from "@pantryloop/backend-common";
import type { AppError } from "@pantryloop/backend-common";
import { canEditContentFields } from "../domain/edit-lock.ts";
import { evaluateReservable } from "../domain/hold.ts";
import type { HoldKind } from "../domain/hold.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import { buildDonationUpdated } from "../../../messaging/events.ts";
import type {
  DonationRepositories,
  DonationUnitOfWork,
} from "../infrastructure/prisma/repositories.ts";
import type { OutboxWriterPort } from "../infrastructure/prisma/unit-of-work.ts";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import {
  ImageDecodeError,
  detectImageType,
} from "../infrastructure/storage/image-re-encoder.ts";
import type { ImageReEncoderPort } from "../infrastructure/storage/image-re-encoder.ts";
import {
  StorageUnavailableError,
  type ImageStoragePort,
} from "../infrastructure/storage/image-storage.ts";
import {
  donationNotEditable,
  editLockedByReservation,
  imageRejected,
  payloadTooLarge,
  policyNotConfigured,
  storageUnavailable,
} from "../presentation/errors.ts";
import { assertMayDraft } from "./create-donation.ts";
import type { CreateDonationActor } from "./create-donation.ts";

/**
 * Donation images (FR-050 to FR-058, PRV-004, PRV-005, FS-017, FS-027).
 *
 * Upload checks the policy, declared type, size and magic bytes before any byte reaches Storage, then
 * re-encodes the image so no EXIF or GPS data remains, and stores only that copy under a server-made opaque
 * key. The database holds metadata only. If the transaction does not commit, the stored object is deleted.
 * The Storage call runs inside the transaction callback, after the row lock and the Edit_Lock check, so a
 * locked or foreign donation never causes a write to Storage.
 */

export interface ImageFile {
  readonly bytes: Buffer;
  /** The content type the client declared. It is checked, never trusted. */
  readonly declaredContentType: string;
}

export interface ManageImagesDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
  readonly storage: ImageStoragePort;
  readonly reEncoder: ImageReEncoderPort;
  readonly now?: () => Date;
  /** Called with the opaque key when a compensating or post-delete Storage removal fails (orphan to reconcile). */
  readonly onCleanupFailure?: (key: string) => void;
}

export interface UploadImageCommand {
  readonly actor: CreateDonationActor;
  readonly donationId: string;
  readonly file: ImageFile;
  readonly correlationId?: string;
}

export interface ImageMetadataBody {
  readonly id: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly position: number;
}

export interface UploadImageResult {
  readonly status: 201;
  readonly body: ImageMetadataBody & {
    readonly donationId: string;
    readonly version: number;
  };
}

type Rejected = { readonly kind: "rejected"; readonly error: AppError };

const clock = (deps: { readonly now?: () => Date }): Date =>
  (deps.now ?? (() => new Date()))();

const correlationOf = (
  correlationId: string | undefined,
): { correlationId?: string } =>
  correlationId === undefined ? {} : { correlationId };

/** Best-effort removal. A failure leaves an orphan for reconciliation and is reported, never thrown. */
async function removeObjects(
  deps: ManageImagesDeps,
  keys: readonly string[],
): Promise<void> {
  for (const key of keys) {
    try {
      await deps.storage.deleteObject(key);
    } catch {
      deps.onCleanupFailure?.(key);
    }
  }
}

interface ImagePolicy {
  readonly allowedTypes: readonly string[];
  readonly maxBytes: number;
  readonly maxCount: number;
}

/** FR-052: all three image policy values must be set. */
export function requireImagePolicy(policy: DonationPolicyConfig): ImagePolicy {
  const allowedTypes = policy.imageAllowedContentTypes;
  const maxBytes = policy.imageMaxBytes;
  const maxCount = policy.imageMaxCountPerDonation;
  if (
    allowedTypes === undefined ||
    allowedTypes.length === 0 ||
    maxBytes === undefined ||
    maxCount === undefined
  ) {
    throw policyNotConfigured();
  }
  return { allowedTypes, maxBytes, maxCount };
}

/** FR-050, FR-051: size, declared type and magic bytes, with no I/O. Returns the verified content type. */
function validateFile(file: ImageFile, imagePolicy: ImagePolicy): string {
  if (file.bytes.length > imagePolicy.maxBytes) throw payloadTooLarge();
  const declared = file.declaredContentType.trim().toLowerCase();
  const detected = detectImageType(file.bytes);
  if (
    file.bytes.length === 0 ||
    detected === undefined ||
    detected !== declared ||
    !imagePolicy.allowedTypes.includes(detected)
  ) {
    throw imageRejected();
  }
  return detected;
}

type UploadOutcome =
  Rejected | { readonly kind: "done"; readonly result: UploadImageResult };

export async function uploadImage(
  deps: ManageImagesDeps,
  command: UploadImageCommand,
): Promise<UploadImageResult> {
  const { actor, donationId } = command;
  assertMayDraft(actor);
  const imagePolicy = requireImagePolicy(deps.policy);
  const contentType = validateFile(command.file, imagePolicy);

  let reEncoded;
  try {
    reEncoded = await deps.reEncoder.reEncode(command.file.bytes, contentType);
  } catch (error) {
    if (error instanceof ImageDecodeError) throw imageRejected();
    throw error;
  }

  const now = clock(deps);
  const scope: TenantScope = actor.scope;
  const correlation = correlationOf(command.correlationId);
  // One key per transaction attempt: a retried callback must not reuse or leak the earlier object.
  const storedKeys: string[] = [];

  let outcome: UploadOutcome;
  try {
    outcome = await deps.uow.run(
      async ({
        repositories,
        audit,
        outbox,
        lockDonation,
      }): Promise<UploadOutcome> => {
        const deny = async (
          reasonCode: string,
          error: AppError,
        ): Promise<Rejected> => {
          await audit.record({
            actor: scope.userId,
            action: "ACCESS_DENIED",
            resource: `donation:${donationId}`,
            outcome: "DENIED",
            ...correlation,
            metadata: { resourceType: "donation_image", reasonCode },
          });
          return { kind: "rejected", error };
        };

        await lockDonation(donationId);
        const row = await repositories.donations.findById(scope, donationId);
        if (row === null) return deny("NOT_FOUND", notFound());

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

        const existing = await repositories.images.listActive(
          scope,
          donationId,
        );
        if (existing.length >= imagePolicy.maxCount) {
          // Nothing was stored yet, so the rejection needs no cleanup.
          throw imageRejected();
        }
        const position =
          existing.reduce((max, image) => Math.max(max, image.position), 0) + 1;

        const storageKey = `images/${randomUUID()}`;
        storedKeys.push(storageKey);
        try {
          await deps.storage.putObject(
            storageKey,
            reEncoded.bytes,
            reEncoded.contentType,
          );
        } catch (error) {
          if (error instanceof StorageUnavailableError) {
            throw storageUnavailable();
          }
          throw error;
        }

        const image = await repositories.images.add(scope, donationId, {
          storageKey,
          contentType: reEncoded.contentType,
          sizeBytes: reEncoded.bytes.length,
          position,
        });
        if (image === null) return deny("NOT_FOUND", notFound());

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
          action: "DONATION_IMAGE_UPLOADED",
          resource: `donation:${donationId}`,
          outcome: "SUCCESS",
          ...correlation,
          metadata: {
            donationId,
            donorOrganizationId: scope.organizationId,
            aggregateVersion: version,
            imageId: image.id,
          },
        });

        if (row.listingStatus === "PUBLISHED") {
          await emitImagesChanged(
            { repositories, outbox },
            scope,
            updated,
            now,
            command.correlationId,
          );
        }

        return {
          kind: "done",
          result: {
            status: 201,
            body: {
              id: image.id,
              donationId,
              contentType: image.contentType,
              sizeBytes: image.sizeBytes,
              position: image.position,
              version,
            },
          },
        };
      },
    );
  } catch (error) {
    // FR-058, FS-027: the transaction did not commit, so no row exists. Remove every object it stored.
    await removeObjects(deps, storedKeys);
    throw error;
  }

  if (outcome.kind === "rejected") {
    await removeObjects(deps, storedKeys);
    throw outcome.error;
  }
  // Only the last attempt committed. Earlier attempts (serialization retries) left their objects behind.
  await removeObjects(deps, storedKeys.slice(0, -1));
  return outcome.result;
}

type DonationRow = NonNullable<
  Awaited<ReturnType<DonationRepositories["donations"]["findById"]>>
>;

/**
 * FR-057: a changed image set of a PUBLISHED donation emits `DonationUpdated`. The event contract carries
 * field codes only, so the payload names the `images` field. Image ids go to the audit trail. No URL is
 * written anywhere.
 */
async function emitImagesChanged(
  tx: {
    readonly repositories: DonationRepositories;
    readonly outbox: OutboxWriterPort;
  },
  scope: TenantScope,
  updated: DonationRow,
  now: Date,
  correlationId: string | undefined,
): Promise<void> {
  const holds = await tx.repositories.holds.listActive(scope, updated.id);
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
  await tx.outbox.add(
    buildDonationUpdated(
      {
        donationId: updated.id,
        aggregateVersion: updated.aggregateVersion,
        reservable,
        changedFieldCodes: ["images"],
      },
      {
        correlationId: correlationId ?? generateCorrelationId(),
        occurredAt: now.toISOString(),
      },
    ),
  );
}

// ---------------------------------------------------------------------------------------------------------
// List (owner)
// ---------------------------------------------------------------------------------------------------------

export interface ListImagesCommand {
  readonly caller: ImageAccessCaller;
  readonly donationId: string;
  readonly correlationId?: string;
}

export interface ListImagesBody {
  readonly donationId: string;
  readonly images: readonly ImageMetadataBody[];
}

/** Metadata of the active images, for the FR-056 caller set. No storage key and no URL (PRV-005). */
export async function listImages(
  deps: Pick<ManageImagesDeps, "uow">,
  command: ListImagesCommand,
): Promise<ListImagesBody> {
  const { caller, donationId } = command;
  const correlation = correlationOf(command.correlationId);
  const found = await deps.uow.run(async ({ repositories, audit }) => {
    const donation =
      await repositories.donations.findByIdForInternal(donationId);
    const decision =
      donation === null ? undefined : decideAccess(caller, donation);
    if (donation === null || decision === undefined || !decision.allowed) {
      await audit.record({
        actor: caller.userId,
        action: "ACCESS_DENIED",
        resource: `donation:${donationId}`,
        outcome: "DENIED",
        ...correlation,
        metadata: {
          resourceType: "donation_image",
          reasonCode: donation === null ? "NOT_FOUND" : "NOT_ALLOWED",
        },
      });
      return null;
    }
    return repositories.images.listActiveForInternal(donationId);
  });
  if (found === null) throw notFound();
  return {
    donationId,
    images: found.map((image) => ({
      id: image.id,
      contentType: image.contentType,
      sizeBytes: image.sizeBytes,
      position: image.position,
    })),
  };
}
// ---------------------------------------------------------------------------------------------------------
// Delete (owner, editable donation)
// ---------------------------------------------------------------------------------------------------------

export interface DeleteImageCommand {
  readonly actor: CreateDonationActor;
  readonly donationId: string;
  readonly imageId: string;
  readonly correlationId?: string;
}

export interface DeleteImageResult {
  readonly status: 200;
  readonly body: { readonly donationId: string; readonly version: number };
}

type DeleteOutcome =
  | Rejected
  | {
      readonly kind: "done";
      readonly result: DeleteImageResult;
      readonly storageKey: string;
    };

/**
 * FR-055: marks the metadata deleted in the transaction, then removes the stored object. The object is
 * removed after the commit, so a failed commit never leaves a row that points at a missing object.
 */
export async function deleteImage(
  deps: ManageImagesDeps,
  command: DeleteImageCommand,
): Promise<DeleteImageResult> {
  const { actor, donationId, imageId } = command;
  assertMayDraft(actor);
  const now = clock(deps);
  const scope: TenantScope = actor.scope;
  const correlation = correlationOf(command.correlationId);

  const outcome = await deps.uow.run(
    async ({
      repositories,
      audit,
      outbox,
      lockDonation,
    }): Promise<DeleteOutcome> => {
      const deny = async (
        reasonCode: string,
        error: AppError,
      ): Promise<Rejected> => {
        await audit.record({
          actor: scope.userId,
          action: "ACCESS_DENIED",
          resource: `donation:${donationId}`,
          outcome: "DENIED",
          ...correlation,
          metadata: { resourceType: "donation_image", reasonCode },
        });
        return { kind: "rejected", error };
      };

      await lockDonation(donationId);
      const row = await repositories.donations.findById(scope, donationId);
      if (row === null) return deny("NOT_FOUND", notFound());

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

      const images = await repositories.images.listActive(scope, donationId);
      const image = images.find((candidate) => candidate.id === imageId);
      if (image === undefined) return deny("NOT_FOUND", notFound());
      const deleted = await repositories.images.softDelete(
        scope,
        donationId,
        imageId,
        now,
      );
      if (!deleted) return deny("NOT_FOUND", notFound());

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
        action: "DONATION_IMAGE_DELETED",
        resource: `donation:${donationId}`,
        outcome: "SUCCESS",
        ...correlation,
        metadata: {
          donationId,
          donorOrganizationId: scope.organizationId,
          aggregateVersion: version,
          imageId,
        },
      });

      if (row.listingStatus === "PUBLISHED") {
        await emitImagesChanged(
          { repositories, outbox },
          scope,
          updated,
          now,
          command.correlationId,
        );
      }

      return {
        kind: "done",
        result: { status: 200, body: { donationId, version } },
        storageKey: image.storageKey,
      };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;
  await removeObjects(deps, [outcome.storageKey]);
  return outcome.result;
}

// ---------------------------------------------------------------------------------------------------------
// Access (Signed_URL, FR-054, FR-056)
// ---------------------------------------------------------------------------------------------------------

/**
 * Facts about the caller that the presentation layer established from live checks. The use case decides
 * from these and the donation, so the FR-056 rule lives in one place.
 */
export interface ImageAccessCaller {
  readonly userId: string;
  readonly platformAdmin: boolean;
  /** Organization where the caller holds an active Donor_Role membership (live check), if any. */
  readonly donorOrganizationId?: string;
  /** True when the caller is an active member of a VERIFIED NGO organization (live check). */
  readonly verifiedNgoMember: boolean;
}

export interface AccessImageCommand {
  readonly caller: ImageAccessCaller;
  readonly donationId: string;
  readonly imageId: string;
  readonly correlationId?: string;
}

export interface AccessImageBody {
  readonly imageId: string;
  readonly url: string;
  readonly expiresInSeconds: number;
}

/** FR-056: the one place that decides who may see the images of a donation. */
function decideAccess(
  caller: ImageAccessCaller,
  donation: {
    readonly donorOrganizationId: string;
    readonly listingStatus: string;
  },
):
  | { readonly allowed: false }
  | {
      readonly allowed: true;
      readonly isOwner: boolean;
      readonly isPublished: boolean;
    } {
  const isOwner =
    caller.donorOrganizationId !== undefined &&
    caller.donorOrganizationId === donation.donorOrganizationId;
  const isPublished = donation.listingStatus === "PUBLISHED";
  const allowed =
    isOwner ||
    caller.platformAdmin ||
    (caller.verifiedNgoMember && isPublished);
  return allowed ? { allowed, isOwner, isPublished } : { allowed: false };
}

/** Audit purpose for a Platform_Admin reading an image of a donation that is not PUBLISHED. */
export const ADMIN_IMAGE_READ_PURPOSE = "PLATFORM_ADMIN_IMAGE_READ";

type AccessOutcome =
  Rejected | { readonly kind: "allowed"; readonly storageKey: string };

export async function accessImage(
  deps: Pick<ManageImagesDeps, "uow" | "policy" | "storage">,
  command: AccessImageCommand,
): Promise<AccessImageBody> {
  const { caller, donationId, imageId } = command;
  const correlation = correlationOf(command.correlationId);

  const outcome = await deps.uow.run(
    async ({ repositories, audit }): Promise<AccessOutcome> => {
      const deny = async (reasonCode: string): Promise<Rejected> => {
        await audit.record({
          actor: caller.userId,
          action: "ACCESS_DENIED",
          resource: `donation:${donationId}`,
          outcome: "DENIED",
          ...correlation,
          metadata: { resourceType: "donation_image", reasonCode },
        });
        return { kind: "rejected", error: notFound() };
      };

      const donation =
        await repositories.donations.findByIdForInternal(donationId);
      if (donation === null) return deny("NOT_FOUND");

      const decision = decideAccess(caller, donation);
      if (!decision.allowed) return deny("NOT_ALLOWED");
      const { isOwner, isPublished } = decision;

      const image = await repositories.images.findActiveForInternal(
        donationId,
        imageId,
      );
      if (image === null) return deny("NOT_FOUND");

      if (!isOwner && caller.platformAdmin && !isPublished) {
        await audit.record({
          actor: caller.userId,
          action: "NON_PUBLISHED_ACCESS_REQUESTED",
          resource: `donation:${donationId}`,
          outcome: "SUCCESS",
          ...correlation,
          metadata: {
            donationId,
            donorOrganizationId: donation.donorOrganizationId,
            aggregateVersion: donation.aggregateVersion,
            purposeCode: ADMIN_IMAGE_READ_PURPOSE,
          },
        });
      }
      return { kind: "allowed", storageKey: image.storageKey };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;

  // FR-054: an allowed caller learns that the expiry is not decided. No default expiry is invented.
  const ttl = deps.policy.imageSignedUrlTtlSeconds;
  if (ttl === undefined) throw policyNotConfigured();
  try {
    const url = await deps.storage.getSignedUrl(outcome.storageKey, ttl);
    return { imageId, url, expiresInSeconds: ttl };
  } catch (error) {
    if (error instanceof StorageUnavailableError) throw storageUnavailable();
    throw error;
  }
}
