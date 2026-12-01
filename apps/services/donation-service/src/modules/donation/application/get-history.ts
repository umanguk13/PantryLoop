import { badRequest, notFound } from "@pantryloop/backend-common";
import type { AppError } from "@pantryloop/backend-common";
import type { DonationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import { policyNotConfigured } from "../presentation/errors.ts";
import { decodeCursor, encodeCursor, resolveLimit } from "./pagination.ts";
import {
  DONOR_READER_ROLES,
  readerUserId,
  type DonationReader,
} from "./read-donation.ts";

/**
 * Donation history read (FR-104, AC-005, AC-011): status changes, Quantity_History and revision rows merged
 * into one feed in a stable order (occurredAt, then kind, then id) with cursor pagination. Donor_Role members
 * read their own Donations only, a Platform_Admin reads any. Everything else is NOT_FOUND with a DENIED audit
 * event. Rows carry codes, quantities, versions and times only: no actor identity and no location.
 */

export type HistoryEntry =
  | {
      readonly kind: "STATUS";
      readonly id: string;
      readonly occurredAt: string;
      readonly fromListingStatus: string | null;
      readonly toListingStatus: string | null;
      readonly fromAvailabilityStatus: string | null;
      readonly toAvailabilityStatus: string | null;
      readonly reasonCode: string | null;
    }
  | {
      readonly kind: "QUANTITY";
      readonly id: string;
      readonly occurredAt: string;
      readonly changeKind: string;
      readonly previousQuantity: number | null;
      readonly previousUnitCode: string | null;
      readonly newQuantity: number;
      readonly newUnitCode: string;
      readonly donationVersion: number;
    }
  | {
      readonly kind: "REVISION";
      readonly id: string;
      readonly occurredAt: string;
      readonly changedFieldCodes: readonly string[];
      readonly donationVersion: number;
    };

export interface HistoryPage {
  readonly items: readonly HistoryEntry[];
  readonly nextCursor: string | null;
}

export interface GetHistoryCommand {
  readonly reader: DonationReader;
  readonly donationId: string;
  readonly limit?: number;
  readonly cursor?: string;
  readonly correlationId?: string;
}

export interface GetHistoryDeps {
  readonly uow: DonationUnitOfWork;
  readonly policy: DonationPolicyConfig;
}

const KIND_RANK = { STATUS: 0, QUANTITY: 1, REVISION: 2 } as const;

interface HistoryKey {
  readonly occurredAt: string;
  readonly kind: HistoryEntry["kind"];
  readonly id: string;
}

function compare(a: HistoryKey, b: HistoryKey): number {
  if (a.occurredAt !== b.occurredAt)
    return a.occurredAt < b.occurredAt ? -1 : 1;
  if (a.kind !== b.kind) return KIND_RANK[a.kind] - KIND_RANK[b.kind];
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function isHistoryKind(value: string): value is HistoryEntry["kind"] {
  return Object.hasOwn(KIND_RANK, value);
}

type Outcome =
  | { readonly kind: "done"; readonly entries: HistoryEntry[] }
  | { readonly kind: "rejected"; readonly error: AppError };

export async function getHistory(
  deps: GetHistoryDeps,
  command: GetHistoryCommand,
): Promise<HistoryPage> {
  const { reader, donationId } = command;
  const limit = resolveLimit(command.limit, {
    defaultLimit: deps.policy.listDefaultLimit,
    maxLimit: deps.policy.listMaxLimit,
  });
  if (limit === undefined) throw policyNotConfigured();
  if (!Number.isInteger(limit) || limit < 1) {
    throw badRequest("The limit is invalid.");
  }
  let after:
    { occurredAt: string; kind: HistoryEntry["kind"]; id: string } | undefined;
  if (command.cursor !== undefined) {
    const [occurredAt, kind, id] = decodeCursor(command.cursor, 3) as [
      string,
      string,
      string,
    ];
    if (!isHistoryKind(kind)) throw badRequest("The cursor is invalid.");
    after = { occurredAt, kind, id };
  }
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
          metadata: { resourceType: "donation_history", reasonCode },
        });
        return { kind: "rejected", error: notFound() };
      };

      let rows;
      if (reader.kind === "PLATFORM_ADMIN") {
        if (
          (await repositories.donations.findByIdForInternal(donationId)) ===
          null
        ) {
          return { kind: "rejected", error: notFound() };
        }
        rows = await repositories.history.listAllForInternal(donationId);
      } else {
        if (!DONOR_READER_ROLES.includes(reader.role)) {
          return deny("NOT_DONOR_ROLE");
        }
        if (
          (await repositories.donations.findById(reader.scope, donationId)) ===
          null
        ) {
          return deny("NOT_FOUND");
        }
        const [status, quantity, revisions] = await Promise.all([
          repositories.history.listStatusChanges(reader.scope, donationId),
          repositories.history.listQuantityChanges(reader.scope, donationId),
          repositories.history.listRevisions(reader.scope, donationId),
        ]);
        rows = { status, quantity, revisions };
      }

      const entries: HistoryEntry[] = [
        ...rows.status.map((r): HistoryEntry => ({
          kind: "STATUS",
          id: r.id,
          occurredAt: r.occurredAt.toISOString(),
          fromListingStatus: r.fromListingStatus,
          toListingStatus: r.toListingStatus,
          fromAvailabilityStatus: r.fromAvailabilityStatus,
          toAvailabilityStatus: r.toAvailabilityStatus,
          reasonCode: r.reasonCode,
        })),
        ...rows.quantity.map((r): HistoryEntry => ({
          kind: "QUANTITY",
          id: r.id,
          occurredAt: r.occurredAt.toISOString(),
          changeKind: r.kind,
          previousQuantity:
            r.previousQuantity === null ? null : Number(r.previousQuantity),
          previousUnitCode: r.previousUnitCode,
          newQuantity: Number(r.newQuantity),
          newUnitCode: r.newUnitCode,
          donationVersion: r.donationVersion,
        })),
        ...rows.revisions.map((r): HistoryEntry => ({
          kind: "REVISION",
          id: r.id,
          occurredAt: r.occurredAt.toISOString(),
          changedFieldCodes: r.changedFieldCodes,
          donationVersion: r.donationVersion,
        })),
      ].sort(compare);
      return { kind: "done", entries };
    },
  );

  if (outcome.kind === "rejected") throw outcome.error;
  const remaining =
    after === undefined
      ? outcome.entries
      : outcome.entries.filter((entry) => compare(entry, after) > 0);
  const page = remaining.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page,
    nextCursor:
      remaining.length > limit && last !== undefined
        ? encodeCursor([last.occurredAt, last.kind, last.id])
        : null,
  };
}
