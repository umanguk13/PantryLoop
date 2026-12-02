import { z } from "zod";
import {
  SnapshotSourceError,
  type SnapshotPage,
  type SnapshotSource,
} from "../../application/ports/snapshot-source.ts";
import type { ListingStatus } from "../../domain/snapshot-types.ts";
import type { DonationProjectionRecord } from "../prisma/donation-projection.repository.ts";
import { getSnapshotJson, type SnapshotHttpOptions } from "./snapshot-http.ts";

/**
 * Client of the Donation service's paged bulk snapshot (task 8.1, FR-007):
 * `GET /internal/v1/donations/snapshots` (PL-004, `donation:read-snapshot`, audience `donation-service`).
 * The endpoint exists in PL-004's OpenAPI and internal router. It was exercised here against a stubbed HTTP
 * layer only, not against a running donation-service.
 *
 * The snapshot carries the public location only (approximate coordinates and labels). The labels are not
 * copied: the projection keeps coordinates and precision only (PRV-002).
 *
 * Mapping decisions (the snapshot and the projection are not field-for-field equal):
 * - `approxPrecisionMeters` is not in the snapshot. It is the Donation service's `publicCoordinatePrecisionMeters`
 *   policy value, so the caller must pass it in. There is no default.
 * - `listingStatus` and `availabilityStatus` fold into one `ListingStatus`: availability COMPLETED gives
 *   COMPLETED, availability RESERVED on a PUBLISHED or PAUSED listing gives RESERVED, otherwise the listing status.
 * - Quantity and unit are the current ones. The pickup window runs from `collectionWindowStartAt` to
 *   `collectionDeadlineAt`. `handlingStorageTags` is the sorted union of `storageCodes` and `handlingCodes`.
 * - A snapshot without a category, current quantity or unit, deadline, window start or public location cannot
 *   be projected and is counted as skipped.
 * - The snapshot has no event time, so `sourceEventAt` is the time the page was read.
 */
export const DONATION_SNAPSHOTS_PATH = "/internal/v1/donations/snapshots";
export const DONATION_SERVICE_AUDIENCE = "donation-service";
export const DONATION_SNAPSHOT_SCOPE = "donation:read-snapshot";

const snapshot = z.object({
  id: z.uuid(),
  version: z.number().int().min(1),
  listingStatus: z.enum([
    "DRAFT",
    "PUBLISHED",
    "PAUSED",
    "CANCELLED",
    "EXPIRED",
  ]),
  availabilityStatus: z.enum(["AVAILABLE", "RESERVED", "COMPLETED"]),
  categoryCode: z.string().nullable(),
  storageCodes: z.array(z.string()),
  handlingCodes: z.array(z.string()),
  collectionWindowStartAt: z.iso.datetime({ offset: true }).nullable(),
  collectionDeadlineAt: z.iso.datetime({ offset: true }).nullable(),
  currentQuantity: z.number().nullable(),
  currentUnitCode: z.string().nullable(),
  publicLocation: z
    .object({ approxLat: z.number(), approxLng: z.number() })
    .nullable(),
});
const page = z.object({
  items: z.array(snapshot),
  nextCursor: z.string().min(1).nullable(),
});

export type DonationSnapshotItem = z.infer<typeof snapshot>;

function toListingStatus(item: DonationSnapshotItem): ListingStatus {
  if (item.availabilityStatus === "COMPLETED") return "COMPLETED";
  if (
    item.availabilityStatus === "RESERVED" &&
    (item.listingStatus === "PUBLISHED" || item.listingStatus === "PAUSED")
  ) {
    return "RESERVED";
  }
  return item.listingStatus;
}

export interface DonationServiceClientOptions extends SnapshotHttpOptions {
  /** The Donation service's public coordinate precision in meters. Not in the snapshot, no default. */
  readonly approxPrecisionMeters: number;
  readonly now?: () => Date;
}

export class DonationServiceClient implements SnapshotSource<DonationProjectionRecord> {
  private readonly options: DonationServiceClientOptions;
  private readonly now: () => Date;

  constructor(options: DonationServiceClientOptions) {
    if (
      !Number.isFinite(options.approxPrecisionMeters) ||
      options.approxPrecisionMeters <= 0
    ) {
      throw new RangeError("approxPrecisionMeters must be a positive number");
    }
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  async fetchPage(
    cursor: string | null,
    limit: number,
  ): Promise<SnapshotPage<DonationProjectionRecord>> {
    const body = await getSnapshotJson(
      this.options,
      {
        path: DONATION_SNAPSHOTS_PATH,
        audience: DONATION_SERVICE_AUDIENCE,
        scope: DONATION_SNAPSHOT_SCOPE,
      },
      cursor,
      limit,
    );
    const parsed = page.safeParse(body);
    if (!parsed.success) {
      throw new SnapshotSourceError(
        "SNAPSHOT_SOURCE_INVALID",
        "The donation snapshot page does not match the contract",
      );
    }
    const sourceEventAt = this.now().toISOString();
    const items: DonationProjectionRecord[] = [];
    let skipped = 0;
    for (const item of parsed.data.items) {
      const {
        categoryCode,
        currentQuantity,
        currentUnitCode,
        collectionDeadlineAt,
        collectionWindowStartAt,
        publicLocation,
      } = item;
      if (
        categoryCode === null ||
        currentQuantity === null ||
        currentUnitCode === null ||
        collectionDeadlineAt === null ||
        collectionWindowStartAt === null ||
        publicLocation === null
      ) {
        skipped += 1;
        continue;
      }
      items.push({
        donationId: item.id,
        aggregateVersion: item.version,
        sourceEventAt,
        listingStatus: toListingStatus(item),
        categoryCode,
        quantity: currentQuantity,
        unit: currentUnitCode,
        collectionDeadline: new Date(collectionDeadlineAt).toISOString(),
        pickupWindow: {
          from: new Date(collectionWindowStartAt).toISOString(),
          to: new Date(collectionDeadlineAt).toISOString(),
        },
        handlingStorageTags: [
          ...new Set([...item.storageCodes, ...item.handlingCodes]),
        ].sort(),
        approxLat: publicLocation.approxLat,
        approxLng: publicLocation.approxLng,
        approxPrecisionMeters: this.options.approxPrecisionMeters,
      });
    }
    return { items, skipped, nextCursor: parsed.data.nextCursor };
  }
}
