import { AppError, badRequest } from "@pantryloop/backend-common";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import {
  policyNotConfigured,
  upstreamUnavailable,
} from "../presentation/errors.ts";
import {
  buildDonationSnapshot,
  type DonationSnapshot,
} from "./get-donation-snapshot.ts";
import { decodeCursor, encodeCursor, resolveLimit } from "./pagination.ts";

/**
 * Internal bulk Donation_Snapshots for projection rebuild (FR-092, AC-025). Ordered by (createdAt at millisecond
 * precision, id) ascending. The key never changes after insert, so a row inserted between two pages sorts after
 * every cursor already issued and an update never moves a row: following `nextCursor` to `null` yields every
 * Donation present at the end of the walk exactly once. The cursor is opaque base64url. The page size comes
 * from the configured list limits. Snapshots carry no private data (see `buildDonationSnapshot`). Any
 * non-application failure maps to `UPSTREAM_UNAVAILABLE`.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export interface GetBulkSnapshotsDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
}

export interface BulkSnapshotsCommand {
  readonly limit?: number;
  readonly cursor?: string;
}

export interface BulkSnapshotsPage {
  readonly items: readonly DonationSnapshot[];
  readonly nextCursor: string | null;
}

function decodeAfter(cursor: string): { createdAt: Date; id: string } {
  const [at, id] = decodeCursor(cursor, 2) as [string, string];
  if (!ISO_INSTANT.test(at) || !UUID.test(id)) {
    throw badRequest("The cursor is invalid.");
  }
  const createdAt = new Date(at);
  if (Number.isNaN(createdAt.getTime())) {
    throw badRequest("The cursor is invalid.");
  }
  return { createdAt, id: id.toLowerCase() };
}

export async function getBulkSnapshots(
  deps: GetBulkSnapshotsDeps,
  command: BulkSnapshotsCommand,
): Promise<BulkSnapshotsPage> {
  const limit = resolveLimit(command.limit, {
    defaultLimit: deps.policy.listDefaultLimit,
    maxLimit: deps.policy.listMaxLimit,
  });
  if (limit === undefined) throw policyNotConfigured();
  if (!Number.isInteger(limit) || limit < 1) {
    throw badRequest("The limit is invalid.");
  }
  const after =
    command.cursor === undefined ? undefined : decodeAfter(command.cursor);
  try {
    return await deps.uow.run(
      async ({ repositories }): Promise<BulkSnapshotsPage> => {
        // One extra row tells whether another page exists.
        const rows = await repositories.donations.listPageForInternal(
          limit + 1,
          after,
        );
        const pageRows = rows.slice(0, limit);
        const ids = pageRows.map((row) => row.id);
        const locations =
          ids.length === 0
            ? []
            : await repositories.locations.listPublicForInternal(ids);
        const images =
          ids.length === 0
            ? []
            : await repositories.images.listActiveByDonationsForInternal(ids);
        const items = pageRows.map((row) =>
          buildDonationSnapshot(
            row,
            locations.find((l) => l.donationId === row.id) ?? null,
            images.filter((image) => image.donationId === row.id),
          ),
        );
        const last = pageRows[pageRows.length - 1];
        const nextCursor =
          rows.length > limit && last !== undefined
            ? encodeCursor([last.createdAt.toISOString(), last.id])
            : null;
        return { items, nextCursor };
      },
    );
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw upstreamUnavailable();
  }
}
