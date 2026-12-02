/**
 * No-show appeal submission and resolution (FR-062 to FR-064, AC-016, AC-019).
 *
 * Who may appeal (assumption, documented because the NoShowRecord stores `reportedBy` as a user id and
 * not the organization recorded against): the no-show is recorded against the party responsible for
 * collecting or delivering, which is the reserving NGO in both fulfillment modes (it collects itself, or
 * it arranged the delivery). Only a caller acting as the reserving NGO may appeal. A donor-side caller or
 * a Platform_Admin gets 403. Callers outside the reservation never reach this code (404 from the scope
 * middleware).
 *
 * Appeal window: `noShowAppealWindowHours` measured from NoShowRecord.createdAt (the moment the
 * no-show was recorded). The appeal is accepted while `now <= createdAt + window`. Unset policy fails
 * closed with POLICY_NOT_CONFIGURED before any read or write. No default is invented.
 *
 * Resolution is Platform_Admin only, `uphold` or `overturn`. Neither use case touches `reservation.status`
 * (it stays NO_SHOW) and neither emits an event, so a statement can never leave the service in one.
 * The statement is stored on the NoShowRecord only. It is never in audit metadata, status history, an
 * event or a response.
 *
 * Both writes use guarded updates on the current appeal status (affected-row check), so a lost race or a
 * replay is 409 INVALID_STATE_TRANSITION and writes nothing else.
 */
import { forbidden, notFound } from "@pantryloop/backend-common";
import {
  isAppealInvalidTransition,
  nextAppealStatus,
  type NoShowAppealStatus,
} from "../domain/no-show-appeal-status.ts";
import type { ReservationTenantScope } from "../domain/tenant-scope.ts";
import type {
  AppealUpdate,
  ResolutionUpdate,
} from "../infrastructure/prisma/no-show.repository.ts";
import type { AuditWriterPort } from "../infrastructure/prisma/unit-of-work.ts";
import {
  invalidStateTransition,
  policyNotConfigured,
} from "../presentation/errors.ts";

export const APPEAL_ACTION = "reservation.appeal";
export const APPEAL_RESOLVE_ACTION = "reservation.appeal_resolve";

const MS_PER_HOUR = 3_600_000;

/** Response shape. It deliberately carries neither the no-show reason nor the appeal statement. */
export interface NoShowAppealView {
  readonly reservationId: string;
  readonly appealStatus: NoShowAppealStatus;
  readonly recordedAt: string;
  readonly appealedAt: string | null;
  readonly resolvedAt: string | null;
}

export interface NoShowRecordRow {
  readonly reservationId: string;
  readonly appealStatus: string;
  readonly createdAt: Date;
  readonly appealedAt: Date | null;
  readonly resolvedAt: Date | null;
}

export interface NoShowAppealRepositories {
  readonly noShows: {
    findByReservation(
      access: ReservationTenantScope,
      reservationId: string,
    ): Promise<NoShowRecordRow | null>;
    submitAppeal(
      access: ReservationTenantScope,
      reservationId: string,
      update: AppealUpdate,
    ): Promise<number>;
    resolveAppeal(
      access: ReservationTenantScope,
      reservationId: string,
      outcome: "UPHELD" | "OVERTURNED",
      update: ResolutionUpdate,
    ): Promise<number>;
  };
}

export interface NoShowAppealTransactionContext {
  readonly repositories: NoShowAppealRepositories;
  readonly audit: AuditWriterPort;
}

export interface NoShowAppealUnitOfWork {
  run<T>(work: (ctx: NoShowAppealTransactionContext) => Promise<T>): Promise<T>;
}

export interface NoShowAppealDependencies {
  readonly unitOfWork: NoShowAppealUnitOfWork;
  /** Configured appeal window in hours (OD-03). Unset means submission fails closed. */
  readonly noShowAppealWindowHours?: number | undefined;
  readonly now?: () => Date;
}

export interface SubmitAppealInput {
  readonly scope: ReservationTenantScope;
  /** Free text, validated at the boundary. Stored on the NoShowRecord only. */
  readonly statement: string;
  readonly correlationId?: string;
}

export interface ResolveAppealInput {
  readonly scope: ReservationTenantScope;
  readonly decision: "uphold" | "overturn";
  readonly correlationId?: string;
}

export interface NoShowAppealResult {
  readonly status: number;
  readonly body: NoShowAppealView;
}

export type SubmitAppealUseCase = (
  input: SubmitAppealInput,
) => Promise<NoShowAppealResult>;
export type ResolveAppealUseCase = (
  input: ResolveAppealInput,
) => Promise<NoShowAppealResult>;

function toView(row: NoShowRecordRow): NoShowAppealView {
  return {
    reservationId: row.reservationId,
    appealStatus: row.appealStatus as NoShowAppealStatus,
    recordedAt: row.createdAt.toISOString(),
    appealedAt: row.appealedAt === null ? null : row.appealedAt.toISOString(),
    resolvedAt: row.resolvedAt === null ? null : row.resolvedAt.toISOString(),
  };
}

export function createSubmitAppeal(
  deps: NoShowAppealDependencies,
): SubmitAppealUseCase {
  const now = deps.now ?? ((): Date => new Date());

  return async (input) => {
    const { scope } = input;
    if (scope.actingAs !== "NGO") {
      throw forbidden(
        "Only the organization the no-show was recorded against may appeal.",
      );
    }
    const { noShowAppealWindowHours } = deps;
    // FR-064: fail closed before any read or write.
    if (noShowAppealWindowHours === undefined) throw policyNotConfigured();

    const reservationId = scope.reservationId;
    return deps.unitOfWork.run(async (ctx) => {
      const record = await ctx.repositories.noShows.findByReservation(
        scope,
        reservationId,
      );
      if (record === null) throw notFound();

      const next = nextAppealStatus(
        record.appealStatus as NoShowAppealStatus,
        "submitAppeal",
      );
      if (isAppealInvalidTransition(next)) throw invalidStateTransition();

      const at = now();
      const windowClosesAt =
        record.createdAt.getTime() + noShowAppealWindowHours * MS_PER_HOUR;
      if (at.getTime() > windowClosesAt) throw invalidStateTransition();

      const affected = await ctx.repositories.noShows.submitAppeal(
        scope,
        reservationId,
        { appealStatement: input.statement, appealedAt: at },
      );
      if (affected === 0) throw invalidStateTransition();

      await ctx.audit.record({
        actor: scope.callerUserId,
        action: APPEAL_ACTION,
        resource: `reservation:${reservationId}`,
        outcome: "SUCCESS",
        ...(input.correlationId === undefined
          ? {}
          : { correlationId: input.correlationId }),
        // The statement is deliberately absent.
        metadata: { reservationId, appealStatus: next },
      });
      return {
        status: 200,
        body: toView({ ...record, appealStatus: next, appealedAt: at }),
      };
    });
  };
}

export function createResolveAppeal(
  deps: NoShowAppealDependencies,
): ResolveAppealUseCase {
  const now = deps.now ?? ((): Date => new Date());

  return async (input) => {
    const { scope } = input;
    if (scope.actingAs !== "PLATFORM_ADMIN") {
      throw forbidden("Only a platform administrator may resolve an appeal.");
    }
    const reservationId = scope.reservationId;
    return deps.unitOfWork.run(async (ctx) => {
      const record = await ctx.repositories.noShows.findByReservation(
        scope,
        reservationId,
      );
      if (record === null) throw notFound();

      const next = nextAppealStatus(
        record.appealStatus as NoShowAppealStatus,
        input.decision,
      );
      if (isAppealInvalidTransition(next)) throw invalidStateTransition();
      if (next !== "UPHELD" && next !== "OVERTURNED") {
        throw invalidStateTransition();
      }

      const at = now();
      const affected = await ctx.repositories.noShows.resolveAppeal(
        scope,
        reservationId,
        next,
        { resolvedBy: scope.callerUserId, resolvedAt: at },
      );
      if (affected === 0) throw invalidStateTransition();

      await ctx.audit.record({
        actor: scope.callerUserId,
        action: APPEAL_RESOLVE_ACTION,
        resource: `reservation:${reservationId}`,
        outcome: "SUCCESS",
        ...(input.correlationId === undefined
          ? {}
          : { correlationId: input.correlationId }),
        metadata: { reservationId, appealStatus: next },
      });
      return {
        status: 200,
        body: toView({ ...record, appealStatus: next, resolvedAt: at }),
      };
    });
  };
}
