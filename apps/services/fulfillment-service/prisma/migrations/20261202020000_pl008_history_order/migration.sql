ALTER TABLE "fulfillment_status_history"
  ADD COLUMN "aggregate_version" INTEGER NOT NULL DEFAULT 1
  CHECK ("aggregate_version" > 0);

WITH ordered AS (
  SELECT "id", row_number() OVER (
    PARTITION BY "fulfillment_id" ORDER BY "occurred_at", "id"
  ) AS version FROM "fulfillment_status_history"
)
UPDATE "fulfillment_status_history" AS history
SET "aggregate_version" = ordered.version FROM ordered
WHERE history.id = ordered.id;
