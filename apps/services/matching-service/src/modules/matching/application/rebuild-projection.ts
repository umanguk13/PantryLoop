import {
  ProjectionRebuildRepository,
  type ProjectionKind,
  type RebuildState,
  type ReplaceResult,
} from "../infrastructure/prisma/projection-rebuild.repository.ts";
import type { DonationProjectionRecord } from "../infrastructure/prisma/donation-projection.repository.ts";
import type { NgoProjectionRecord } from "../infrastructure/prisma/ngo-projection.repository.ts";
import type { MatchingUnitOfWork } from "../infrastructure/prisma/repositories.ts";
import {
  SnapshotSourceError,
  type SnapshotSource,
} from "./ports/snapshot-source.ts";

export type { ProjectionKind, RebuildState };

/**
 * Projection rebuild from the owning service's bulk snapshot API (task 8.2, FR-007, AC-016).
 *
 * How the three FR-007 promises are kept:
 * - Paging by cursor: each loop reads one page from the `SnapshotSource` (outside any transaction), then
 *   replaces that page's rows and advances the cursor in ONE transaction.
 * - Resume: the cursor of the last committed batch is stored in `projection_rebuild_state`. A rebuild that
 *   stopped (source unreachable, process killed, database error) leaves its state RUNNING at that cursor, and
 *   the next call continues from there. Committed batches are never rolled back.
 * - No partial state as final: a batch is atomic (all its rows and the cursor, or none), so a reader never sees
 *   half a batch. Between batches the projection is a mix of rebuilt and not yet rebuilt rows, and the state
 *   row says RUNNING. Only COMPLETED, set in the transaction of the last batch, means the rebuild is final.
 *   `readRebuildState` is how a reader or the admin endpoint tells the two apart.
 *
 * A snapshot never lowers a row: a row with a higher version than the snapshot is kept (see
 * `ProjectionRebuildRepository`). Rows that exist in the projection but not in the snapshot are not deleted:
 * the owning services never delete organizations or donations.
 */
export interface RebuildProjectionDeps {
  readonly uow: MatchingUnitOfWork;
  readonly sources: {
    readonly donation: SnapshotSource<DonationProjectionRecord>;
    readonly organization: SnapshotSource<NgoProjectionRecord>;
  };
  /**
   * Snapshots requested per page, and rows replaced per transaction. A technical setting without a default:
   * the caller decides. The owning service may lower it (Organization allows at most 200 per page).
   */
  readonly batchSize: number;
  /** Injected for tests. */
  readonly now?: () => Date;
}

export interface RebuildProjectionInput {
  readonly kind: ProjectionKind;
  /** Audit actor: the Platform_Admin's user id, or a system name for a job. */
  readonly actor: string;
  readonly correlationId?: string;
  /** Discards an unfinished run and starts from the first page. Default false: resume. */
  readonly restart?: boolean;
}

export interface RebuildResult {
  readonly kind: ProjectionKind;
  /** True when this call continued an unfinished run instead of starting one. */
  readonly resumed: boolean;
  /** The cursor this call started from. Null when it started at the first page. */
  readonly resumedFromCursor: string | null;
  /** Batches committed by this call. */
  readonly batches: number;
  /** Rows written by this call. */
  readonly rowsApplied: number;
  /** Rows this call left alone (not projectable, or the stored row had a higher version). */
  readonly rowsSkipped: number;
  /** The persisted state after the last commit of this call. COMPLETED on success. */
  readonly state: RebuildState;
}

/** The state row changed while this call was between two batches: another rebuild is running for `kind`. */
export class RebuildConflictError extends Error {
  readonly kind: ProjectionKind;
  constructor(kind: ProjectionKind) {
    super(`Another rebuild of the ${kind} projection changed its state`);
    this.name = "RebuildConflictError";
    this.kind = kind;
  }
}

interface FetchedBatch {
  readonly nextCursor: string | null;
  apply(repository: ProjectionRebuildRepository): Promise<ReplaceResult>;
}

type FetchBatch = (cursor: string | null) => Promise<FetchedBatch>;

function batchFetcher(
  deps: RebuildProjectionDeps,
  kind: ProjectionKind,
): FetchBatch {
  const { sources, batchSize } = deps;
  if (kind === "donation") {
    return async (cursor) => {
      const page = await sources.donation.fetchPage(cursor, batchSize);
      return {
        nextCursor: page.nextCursor,
        apply: (repository) =>
          repository.replaceDonations(page.items, page.skipped),
      };
    };
  }
  return async (cursor) => {
    const page = await sources.organization.fetchPage(cursor, batchSize);
    return {
      nextCursor: page.nextCursor,
      apply: (repository) => repository.replaceNgos(page.items, page.skipped),
    };
  };
}

/** The persisted state of `kind`, or undefined when no rebuild ever ran. */
export function readRebuildState(
  deps: Pick<RebuildProjectionDeps, "uow">,
  kind: ProjectionKind,
): Promise<RebuildState | undefined> {
  return deps.uow.run((ctx) =>
    new ProjectionRebuildRepository(ctx.tx).findState(kind),
  );
}

export async function rebuildProjection(
  deps: RebuildProjectionDeps,
  input: RebuildProjectionInput,
): Promise<RebuildResult> {
  if (!Number.isInteger(deps.batchSize) || deps.batchSize < 1) {
    throw new RangeError("batchSize must be an integer of 1 or more");
  }
  const { kind } = input;
  const now = deps.now ?? (() => new Date());
  const fetchBatch = batchFetcher(deps, kind);
  const auditBase = {
    actor: input.actor,
    resource: `projection_rebuild:${kind}`,
    ...(input.correlationId === undefined
      ? {}
      : { correlationId: input.correlationId }),
  };

  // Begin or resume. The state row is locked, so two callers cannot both start a run.
  const begin = await deps.uow.run(async (ctx) => {
    const repository = new ProjectionRebuildRepository(ctx.tx);
    const existing = await repository.lockState(kind);
    const resume =
      existing?.status === "RUNNING" && input.restart !== true
        ? existing
        : undefined;
    if (resume === undefined) await repository.startRun(kind, now());
    await ctx.audit.record({
      ...auditBase,
      action: "PROJECTION_REBUILD_REQUESTED",
      outcome: resume === undefined ? "STARTED" : "RESUMED",
      metadata: { projectionKind: kind },
    });
    return { resumed: resume !== undefined, cursor: resume?.cursor ?? null };
  });

  const resumedFromCursor = begin.cursor;
  let cursor = begin.cursor;
  let batches = 0;
  let rowsApplied = 0;
  let rowsSkipped = 0;
  for (;;) {
    // The network read is outside the transaction. A failure here leaves the state at the last cursor.
    const batch = await fetchBatch(cursor);
    if (batch.nextCursor !== null && batch.nextCursor === cursor) {
      throw new SnapshotSourceError(
        "SNAPSHOT_SOURCE_INVALID",
        "The snapshot cursor did not advance",
      );
    }
    const done = batch.nextCursor === null;
    const committed = await deps.uow.run(async (ctx) => {
      const repository = new ProjectionRebuildRepository(ctx.tx);
      const state = await repository.lockState(kind);
      if (
        state === undefined ||
        state.status !== "RUNNING" ||
        state.cursor !== cursor
      ) {
        throw new RebuildConflictError(kind);
      }
      const result = await batch.apply(repository);
      const at = now();
      if (batch.nextCursor === null) {
        await repository.complete(kind, result, at);
        await ctx.audit.record({
          ...auditBase,
          action: "PROJECTION_REBUILD_COMPLETED",
          outcome: "SUCCESS",
          metadata: {
            projectionKind: kind,
            rowCount: state.rowsApplied + result.applied,
          },
        });
      } else {
        await repository.advance(kind, batch.nextCursor, result, at);
      }
      return result;
    });
    batches += 1;
    rowsApplied += committed.applied;
    rowsSkipped += committed.skipped;
    if (done) break;
    cursor = batch.nextCursor;
  }

  const state = await readRebuildState(deps, kind);
  if (state === undefined) throw new RebuildConflictError(kind);
  return {
    kind,
    resumed: begin.resumed,
    resumedFromCursor,
    batches,
    rowsApplied,
    rowsSkipped,
    state,
  };
}
