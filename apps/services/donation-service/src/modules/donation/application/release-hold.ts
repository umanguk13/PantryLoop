import { generateCorrelationId, notFound } from "@pantryloop/backend-common";
import { z } from "zod";
import type { HoldKind } from "../domain/hold.ts";
import { buildDonationUpdated } from "../../../messaging/events.ts";
import type { DonationUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import { invalidStateTransition } from "../presentation/errors.ts";
import { lockAndReadDonation, type DonationContext } from "./place-hold.ts";
import { reservableOf, type DonationRow } from "./lifecycle-common.ts";

/**
 * Hold release (FR-084, FR-086, FR-087). The shared function releases one Hold kind on a locked donation row
 * and emits `DonationUpdated`. Who may call it is decided by the caller: reactivation releases only
 * `ORGANIZATION_SUSPENDED`, and the Platform_Admin route releases `FOOD_SAFETY_CONCERN` and `ADMIN_MODERATION`.
 */

export interface HoldReleaseOptions {
  readonly kind: HoldKind;
  readonly actor: string;
  readonly releasedByUserId: string | null;
  readonly correlationId: string;
  readonly causationId: string | null;
  readonly now: Date;
  /** ALWAYS: emit on every release (FR-086). IF_RESERVABLE_CHANGED: only when Reservable flips (FR-084). */
  readonly emit: "ALWAYS" | "IF_RESERVABLE_CHANGED";
}

export type ReleaseHoldResult =
  | { readonly released: false }
  | {
      readonly released: true;
      readonly aggregateVersion: number;
      readonly reservable: boolean;
    };

export async function releaseHoldInTransaction(
  ctx: DonationContext,
  row: DonationRow,
  options: HoldReleaseOptions,
): Promise<ReleaseHoldResult> {
  const { repositories, audit, outbox } = ctx;
  const before = await repositories.holds.listActiveForInternal(row.id);
  const target = before.find((hold) => hold.kind === options.kind);
  if (target === undefined) return { released: false };

  await repositories.holds.releaseForInternal(
    row.id,
    options.kind,
    options.now,
    options.releasedByUserId,
  );
  const updated = await repositories.donations.updateForInternal(
    row.id,
    row.aggregateVersion,
    { updatedAt: options.now },
  );
  if (updated === null) {
    throw new Error("Donation changed while holding its row lock");
  }
  const kindsBefore = before.map((hold) => hold.kind as HoldKind);
  const kindsAfter = kindsBefore.filter((kind) => kind !== options.kind);
  const reservableBefore = reservableOf(row, kindsBefore, options.now);
  const reservableAfter = reservableOf(updated, kindsAfter, options.now);

  await repositories.history.appendStatusChangeForInternal(
    row.id,
    {
      fromListingStatus: row.listingStatus,
      toListingStatus: updated.listingStatus,
      fromAvailabilityStatus: row.availabilityStatus,
      toAvailabilityStatus: updated.availabilityStatus,
      reasonCode: `HOLD_RELEASED_${options.kind}`,
    },
    options.actor,
  );
  await audit.record({
    actor: options.actor,
    action: "HOLD_RELEASED",
    resource: `donation:${row.id}`,
    outcome: "SUCCESS",
    correlationId: options.correlationId,
    metadata: {
      donationId: row.id,
      donorOrganizationId: row.donorOrganizationId,
      aggregateVersion: updated.aggregateVersion,
      holdKind: options.kind,
      holdId: target.id,
    },
  });
  if (options.emit === "ALWAYS" || reservableBefore !== reservableAfter) {
    await outbox.add(
      buildDonationUpdated(
        {
          donationId: row.id,
          aggregateVersion: updated.aggregateVersion,
          reservable: reservableAfter,
          changedFieldCodes: ["activeHolds"],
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
    released: true,
    aggregateVersion: updated.aggregateVersion,
    reservable: reservableAfter,
  };
}

/** Kinds a Platform_Admin may release by hand. `ORGANIZATION_SUSPENDED` is released only by reactivation. */
export const ADMIN_RELEASABLE_HOLD_KINDS = [
  "FOOD_SAFETY_CONCERN",
  "ADMIN_MODERATION",
] as const;

export const releaseHoldKindSchema = z.enum(ADMIN_RELEASABLE_HOLD_KINDS);

export interface ReleaseModerationHoldCommand {
  readonly adminUserId: string;
  readonly donationId: string;
  readonly holdKind: (typeof ADMIN_RELEASABLE_HOLD_KINDS)[number];
  readonly correlationId?: string;
}

export interface ReleaseModerationHoldDeps {
  readonly uow: DonationUnitOfWork;
  readonly now?: () => Date;
}

/**
 * Platform_Admin releases a Hold (FR-086, FR-087, AC-023). The route has already required the Platform_Admin
 * role (FS-025), which is the only way to reach this function. Releasing a kind that is not active is an
 * invalid transition.
 */
export async function releaseHold(
  deps: ReleaseModerationHoldDeps,
  command: ReleaseModerationHoldCommand,
): Promise<{ status: 200; body: unknown }> {
  const now = (deps.now ?? (() => new Date()))();
  return deps.uow.run(async (ctx) => {
    const row = await lockAndReadDonation(ctx, command.donationId);
    if (row === null) throw notFound();
    const result = await releaseHoldInTransaction(ctx, row, {
      kind: command.holdKind,
      actor: command.adminUserId,
      releasedByUserId: command.adminUserId,
      correlationId: command.correlationId ?? generateCorrelationId(),
      causationId: null,
      now,
      emit: "ALWAYS",
    });
    if (!result.released) throw invalidStateTransition();
    return {
      status: 200 as const,
      body: {
        donationId: row.id,
        holdKind: command.holdKind,
        aggregateVersion: result.aggregateVersion,
        reservable: result.reservable,
      },
    };
  });
}
