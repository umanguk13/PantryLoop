-- PL-006 task 8.2: resume state of a projection rebuild (FR-007).
-- One row per projection kind. A batch of projection rows and the advance of "cursor" commit in one
-- transaction, so a reader of this table always sees a cursor that matches the rows already replaced.
-- status RUNNING means the projection is mid-rebuild and must not be treated as the final state. COMPLETED
-- means every page of the owner's snapshot API was applied.
-- No grants here: default privileges from the bootstrap give matching_rt DML on every table in this schema.
-- No data is inserted.

-- CreateTable
CREATE TABLE "projection_rebuild_state" (
    "projection_kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "cursor" TEXT,
    "rows_applied" INTEGER NOT NULL DEFAULT 0,
    "rows_skipped" INTEGER NOT NULL DEFAULT 0,
    "batches" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "projection_rebuild_state_pkey" PRIMARY KEY ("projection_kind")
);

-- Hand-written constraints that Prisma cannot express.
ALTER TABLE "projection_rebuild_state"
    ADD CONSTRAINT "projection_rebuild_state_kind_check"
    CHECK ("projection_kind" IN ('donation', 'organization'));
ALTER TABLE "projection_rebuild_state"
    ADD CONSTRAINT "projection_rebuild_state_status_check"
    CHECK ("status" IN ('RUNNING', 'COMPLETED'));
