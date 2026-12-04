/**
 * Injection point for the admin-triggered projection rebuild (FR-007, task 8.3). The router calls this
 * function and knows nothing about snapshot clients, cursors or batches. The composition root passes the
 * function built from `application/rebuild-projection.ts`.
 */
export type RebuildProjectionTarget = "donation" | "organization";

/** The Platform_Admin who asked for the rebuild, taken from the verified token. */
export interface RebuildProjectionActor {
  readonly userId: string;
}

/**
 * Runs or schedules the rebuild. Errors must be `AppError`s with stable codes: anything else becomes a
 * generic 500. Its resolved value is not returned to the client.
 */
export type RebuildProjectionFunction = (
  target: RebuildProjectionTarget,
  actor: RebuildProjectionActor,
) => Promise<unknown>;
