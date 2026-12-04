ALTER TABLE "pickup_authorization"
  ADD COLUMN "consent_reference_id" UUID;

CREATE TABLE "source_event_checkpoint" (
  "source" TEXT NOT NULL,
  "aggregate_id" UUID NOT NULL,
  "version" INTEGER NOT NULL CHECK ("version" >= 0),
  "occurred_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "source_event_checkpoint_pkey" PRIMARY KEY ("source", "aggregate_id")
);
