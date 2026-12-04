import { generateCorrelationId } from "@pantryloop/backend-common";
import type { HoldKind } from "../domain/hold.ts";
import { notFound } from "@pantryloop/backend-common";
import { z } from "zod";
import { buildDonationPaused } from "../../../messaging/events.ts";
import type { DonationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { DonationTx } from "../infrastructure/prisma/tenant-guard.ts";
import type { UnitOfWorkContext } from "../infrastructure/prisma/unit-of-work.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import { invalidStateTransition } from "../presentation/errors.ts";
import { reservableOf, type DonationRow } from "./lifecycle-common.ts";

/**
 * Hold placement (FR-083, FR-085, FR-086). A Hold is independent of Listing_Status (A-17): placing one never
 * changes the listing or availability status, only the Reservable evaluation. The shared function runs inside
 * a caller's transaction with the donation row already locked, so the organization-suspension consumer, the
 * incident consumer and the Platform_Admin route all place holds the same way.
 */

export type DonationContext = UnitOfWorkContext<
  DonationRepositories,
  DonationTx
>;

export interface HoldTransitionOptions {
  readonly kind: HoldKind;
  readonly reasonCode: string | null;
  /** Identity written to history and audit. A user id for moderation, a service identity for consumers. */
  readonly actor: string;
  /** Stored on the hold row. Null for system holds. */
  readonly placedByUserId: string | null;
  readonly correlationId: string;
  readonly causationId: string | null;
  readonly now: Date;
  /**
   * ALWAYS: emit `DonationPaused` for every placement (FR-083, FR-086).
   * UNLESS_ALREADY_HELD: skip it when another Hold was already active (FR-085).
   */
  readonly emit: "ALWAYS" | "UNLESS_ALREADY_HELD";
}

export type PlaceHoldResult =
  | { readonly placed: false }
  | {
      readonly placed: true;
      readonly holdId: string;
      readonly aggregateVersion: number;
    };

/** Locks the donation row and reads it. Null when it does not exist. */
export async function lockAndReadDonation(
  ctx: DonationContext,
  donationId: string,
): Promise<DonationRow | null> {
  if ((await ctx.lockDonation(donationId)) === null) return null;
  return ctx.repositories.donations.findByIdForInternal(donationId);
}

/**
 * Places `options.kind` on `row`. Returns `{ placed: false }` when a Hold of that kind is already active, so a
 * replay changes nothing. Bumps the aggregate version so a reservation validated against the older version is
 * rejected by the saga (FR-080).
 */
export async function placeHoldInTransaction(
  ctx: DonationContext,
  row: DonationRow,
  options: HoldTransitionOptions,
): Promise<PlaceHoldResult> {
  const { repositories, audit, outbox } = ctx;
  const before = await repositories.holds.listActiveForInternal(row.id);
  if (before.some((hold) => hold.kind === options.kind)) {
    return { placed: false };
  }
  const hold = await repositories.holds.placeForInternal(
    row.id,
    options.kind,
    options.reasonCode,
    options.placedByUserId,
  );
  const updated = await repositories.donations.updateForInternal(
    row.id,
    row.aggregateVersion,
    { updatedAt: options.now },
  );
  if (updated === null) {
    // Cannot happen under the row lock. Roll back so the delivery is retried.
    throw new Error("Donation changed while holding its row lock");
  }
  await repositories.history.appendStatusChangeForInternal(
    row.id,
    {
      fromListingStatus: row.listingStatus,
      toListingStatus: updated.listingStatus,
      fromAvailabilityStatus: row.availabilityStatus,
      toAvailabilityStatus: updated.availabilityStatus,
      reasonCode: `HOLD_PLACED_${options.kind}`,
    },
    options.actor,
  );
  await audit.record({
    actor: options.actor,
    action: "HOLD_PLACED",
    resource: `donation:${row.id}`,
    outcome: "SUCCESS",
    correlationId: options.correlationId,
    metadata: {
      donationId: row.id,
      donorOrganizationId: row.donorOrganizationId,
      aggregateVersion: updated.aggregateVersion,
      holdKind: options.kind,
      holdId: hold.id,
    },
  });
  if (options.emit === "ALWAYS" || before.length === 0) {
    await outbox.add(
      buildDonationPaused(
        {
          donationId: row.id,
          aggregateVersion: updated.aggregateVersion,
          pauseKind: "HOLD",
          holdKind: options.kind,
          // A placed Hold always makes the donation not Reservable (FR-088).
          reservable: reservableOf(
            updated,
            [...before.map((h) => h.kind as HoldKind), options.kind],
            options.now,
          ),
        },
        {
          correlationId: options.correlationId,
          causationId: options.causationId,
          occurredAt: options.now.toISOString(),
        },
      ),
    );
  }
  return {
    placed: true,
    holdId: hold.id,
    aggregateVersion: updated.aggregateVersion,
  };
}

/** Moderation Hold request body (FR-086). The reason catalog is not decided, so only the code format is checked. */
export const placeModerationHoldBodySchema = z.strictObject({
  reasonCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
});

export interface PlaceModerationHoldCommand {
  readonly adminUserId: string;
  readonly donationId: string;
  readonly reasonCode: string;
  readonly correlationId?: string;
}

export interface PlaceModerationHoldDeps {
  readonly uow: DonationUnitOfWork;
  readonly now?: () => Date;
}

/**
 * Platform_Admin places an `ADMIN_MODERATION` Hold (FR-086, AC-023). The caller route has already required the
 * Platform_Admin role. Audited under the administrator's own identity. A second placement while one is
 * active is an invalid transition.
 */
export async function placeHold(
  deps: PlaceModerationHoldDeps,
  command: PlaceModerationHoldCommand,
): Promise<{ status: 200; body: unknown }> {
  const now = (deps.now ?? (() => new Date()))();
  return deps.uow.run(async (ctx) => {
    const row = await lockAndReadDonation(ctx, command.donationId);
    if (row === null) throw notFound();
    const result = await placeHoldInTransaction(ctx, row, {
      kind: "ADMIN_MODERATION",
      reasonCode: command.reasonCode,
      actor: command.adminUserId,
      placedByUserId: command.adminUserId,
      correlationId: command.correlationId ?? generateCorrelationId(),
      causationId: null,
      now,
      emit: "ALWAYS",
    });
    if (!result.placed) throw invalidStateTransition();
    return {
      status: 200 as const,
      body: {
        donationId: row.id,
        holdId: result.holdId,
        holdKind: "ADMIN_MODERATION",
        aggregateVersion: result.aggregateVersion,
        reservable: false,
      },
    };
  });
}
