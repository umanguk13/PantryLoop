/**
 * Expiry scheduler (FR-050 to FR-053, AC-014, AC-019 scheduler half).
 *
 * `runExpirySweep` moves RESERVED/ACCEPTED reservations whose stored `collectionDeadline` has passed to
 * EXPIRED. Two phases:
 *   1. One short transaction selects candidate ids with `FOR UPDATE SKIP LOCKED` (FR-052), so a concurrent
 *      sweep never waits on rows another worker holds.
 *   2. Each candidate runs in its own transaction: guarded update (0 rows = already moved, skip, FR-053),
 *      status history with actor `system:reservation-scheduler`, audit event, `ReservationExpired` outbox row.
 *      One candidate's failure rolls back only that candidate and never affects another (FR-052).
 *
 * The status guard is the exactly-once safeguard, so two overlapping ticks or two ticks in succession
 * produce no duplicate history row or event (FR-053).
 *
 * Policy: `expiryPollIntervalMs` unset means the sweep does not run (FR-051). `deadlineGraceMinutes` is
 * applied only when configured; there is no default (OD-01, A-08).
 */
import { randomUUID } from "node:crypto";
import type { EventEnvelope } from "@pantryloop/contracts";
import { buildReservationExpired } from "../../../messaging/events.ts";
import { PLATFORM_ADMIN_BYPASS } from "../infrastructure/prisma/access.ts";
import type { NewStatusHistory } from "../infrastructure/prisma/status-history.repository.ts";
import type {
  AuditWriterPort,
  OutboxWriterPort,
} from "../infrastructure/prisma/unit-of-work.ts";
import type { ReservationPolicyConfig } from "../infrastructure/policy/policy-config.ts";

export const SCHEDULER_ACTOR = "system:reservation-scheduler";
export const EXPIRE_ACTION = "reservation.expire";
export const EXPIRE_PRODUCER = "reservation-service";
export const EXPIRE_REASON = "collection deadline passed";
/** Engineering bound on candidates per tick (not a policy value). */
export const DEFAULT_EXPIRY_BATCH_SIZE = 100;

const BYPASS = PLATFORM_ADMIN_BYPASS;

export interface ExpiryReservationRecord {
  readonly id: string;
  readonly donationId: string;
  readonly ngoOrganizationId: string;
  readonly status: string;
  readonly collectionDeadline: Date;
  readonly version: number;
}

/** The part of the repository set the sweep needs. The real `ReservationRepositories` satisfies it. */
export interface ExpiryRepositories {
  readonly reservations: {
    lockExpiryCandidates(
      access: typeof BYPASS,
      query: { readonly now: Date; readonly limit: number },
    ): Promise<string[]>;
    findById(
      access: typeof BYPASS,
      reservationId: string,
    ): Promise<ExpiryReservationRecord | null>;
    expire(access: typeof BYPASS, reservationId: string): Promise<number>;
  };
  readonly statusHistory: {
    append(
      access: typeof BYPASS,
      reservationId: string,
      entry: NewStatusHistory,
    ): Promise<unknown>;
  };
}

export interface ExpiryTransactionContext {
  readonly repositories: ExpiryRepositories;
  readonly audit: AuditWriterPort;
  readonly outbox: OutboxWriterPort;
}

/** `UnitOfWork<ReservationRepositories, ReservationTx>` satisfies it. */
export interface ExpiryUnitOfWork {
  run<T>(work: (ctx: ExpiryTransactionContext) => Promise<T>): Promise<T>;
}

export interface ExpirySweepDeps {
  readonly unitOfWork: ExpiryUnitOfWork;
  readonly policy: Pick<
    ReservationPolicyConfig,
    "expiryPollIntervalMs" | "deadlineGraceMinutes"
  >;
  readonly now?: () => Date;
  readonly newEventId?: () => string;
  readonly batchSize?: number;
  /** Called with a per-candidate failure. Receives no reservation data beyond the id. */
  readonly onCandidateError?: (reservationId: string, error: unknown) => void;
}

export interface ExpirySweepResult {
  /** False when the interval is unset and the sweep did nothing (FR-051). */
  readonly ran: boolean;
  readonly candidates: number;
  readonly expired: number;
  /** Candidates another process already moved (guard matched 0 rows) or that are no longer past deadline. */
  readonly skipped: number;
  readonly failed: number;
}

const NOT_RUN: ExpirySweepResult = {
  ran: false,
  candidates: 0,
  expired: 0,
  skipped: 0,
  failed: 0,
};

/** Latest deadline that counts as passed. The grace period applies only when configured. */
export function expiryCutoff(
  now: Date,
  deadlineGraceMinutes: number | undefined,
): Date {
  if (deadlineGraceMinutes === undefined) return now;
  return new Date(now.getTime() - deadlineGraceMinutes * 60_000);
}

export async function runExpirySweep(
  deps: ExpirySweepDeps,
): Promise<ExpirySweepResult> {
  if (deps.policy.expiryPollIntervalMs === undefined) return NOT_RUN;
  const now = deps.now ?? ((): Date => new Date());
  const newEventId = deps.newEventId ?? randomUUID;
  const cutoff = expiryCutoff(now(), deps.policy.deadlineGraceMinutes);

  const ids = await deps.unitOfWork.run((ctx) =>
    ctx.repositories.reservations.lockExpiryCandidates(BYPASS, {
      now: cutoff,
      limit: deps.batchSize ?? DEFAULT_EXPIRY_BATCH_SIZE,
    }),
  );

  let expired = 0;
  let skipped = 0;
  let failed = 0;
  for (const id of ids) {
    try {
      const done = await deps.unitOfWork.run(async (ctx) => {
        const row = await ctx.repositories.reservations.findById(BYPASS, id);
        if (
          row === null ||
          (row.status !== "RESERVED" && row.status !== "ACCEPTED") ||
          row.collectionDeadline.getTime() >= cutoff.getTime()
        ) {
          return false;
        }
        const priorStatus = row.status;
        const count = await ctx.repositories.reservations.expire(BYPASS, id);
        if (count === 0) return false;
        const version = row.version + 1;
        await ctx.repositories.statusHistory.append(BYPASS, id, {
          fromStatus: priorStatus,
          toStatus: "EXPIRED",
          actor: SCHEDULER_ACTOR,
          reason: EXPIRE_REASON,
        });
        await ctx.audit.record({
          actor: SCHEDULER_ACTOR,
          action: EXPIRE_ACTION,
          resource: `reservation:${id}`,
          outcome: "SUCCESS",
          metadata: {
            reservationId: id,
            donationId: row.donationId,
            aggregateVersion: version,
            fromStatus: priorStatus,
            toStatus: "EXPIRED",
          },
        });
        const event: EventEnvelope = {
          eventId: newEventId(),
          eventType: "ReservationExpired",
          schemaVersion: 1,
          occurredAt: now().toISOString(),
          // No request context: the outbox writer assigns a valid correlation ID.
          correlationId: "",
          causationId: null,
          producer: EXPIRE_PRODUCER,
          aggregateId: id,
          payload: {
            ...buildReservationExpired({
              reservationId: id,
              donationId: row.donationId,
              ngoOrganizationId: row.ngoOrganizationId,
              priorStatus,
              aggregateVersion: version,
            }),
          },
        };
        await ctx.outbox.add(event);
        return true;
      });
      if (done) expired += 1;
      else skipped += 1;
    } catch (error) {
      failed += 1;
      deps.onCandidateError?.(id, error);
    }
  }
  return { ran: true, candidates: ids.length, expired, skipped, failed };
}

export interface ExpiryPoller {
  /** Starts polling. Calling it again while running does nothing. */
  start(): void;
  /** Stops polling and waits for a sweep in flight. */
  stop(): Promise<void>;
  isRunning(): boolean;
}

export interface ExpiryPollerOptions {
  readonly policy: Pick<ReservationPolicyConfig, "expiryPollIntervalMs">;
  readonly sweep: () => Promise<unknown>;
  readonly onError?: (error: unknown) => void;
}

/**
 * Timer wrapper around a sweep. Ticks never overlap: the next one is scheduled after the previous
 * finishes. With no interval configured, `start` does nothing and `isRunning` stays false (FR-051).
 */
export function createExpiryPoller(options: ExpiryPollerOptions): ExpiryPoller {
  const intervalMs = options.policy.expiryPollIntervalMs;
  let running = false;
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> = Promise.resolve();

  const schedule = (): void => {
    if (!running || intervalMs === undefined) return;
    timer = setTimeout(() => {
      inFlight = (async (): Promise<void> => {
        try {
          await options.sweep();
        } catch (error) {
          options.onError?.(error);
        } finally {
          schedule();
        }
      })();
    }, intervalMs);
    timer.unref();
  };

  return {
    start(): void {
      if (running || intervalMs === undefined) return;
      running = true;
      schedule();
    },
    async stop(): Promise<void> {
      running = false;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      await inFlight;
    },
    isRunning: () => running,
  };
}
