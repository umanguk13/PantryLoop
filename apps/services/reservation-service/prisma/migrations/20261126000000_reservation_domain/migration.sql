-- PL-007 reservation domain for schema "reservation".
-- Run by reservation_mig with search_path = reservation (Prisma ?schema=reservation). No grants here:
-- default privileges from the bootstrap give reservation_rt DML. Append-only trimming of
-- status_history and consent_record is handled in database/reservation/bootstrap.sql (task 3.3).

-- CreateTable
CREATE TABLE "reservation" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "donation_id" UUID NOT NULL,
    "donor_organization_id" UUID NOT NULL,
    "ngo_organization_id" UUID NOT NULL,
    "fulfillment_mode" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "collection_deadline" TIMESTAMPTZ(3) NOT NULL,
    "donation_aggregate_version" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "status_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reservation_id" UUID NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "no_show_record" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reservation_id" UUID NOT NULL,
    "reported_by" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "appeal_status" TEXT NOT NULL DEFAULT 'PENDING',
    "appeal_statement" TEXT,
    "appealed_at" TIMESTAMPTZ(3),
    "resolved_by" TEXT,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "no_show_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_record" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reservation_id" UUID NOT NULL,
    "user_id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_record" (
    "key" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "response_status" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_record_pkey" PRIMARY KEY ("key","user_id")
);

-- CreateTable
CREATE TABLE "donation_projection_checkpoint" (
    "donation_id" UUID NOT NULL,
    "aggregate_version" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "donation_projection_checkpoint_pkey" PRIMARY KEY ("donation_id")
);

-- CreateIndex
CREATE INDEX "reservation_donation_id_idx" ON "reservation"("donation_id");

-- CreateIndex
CREATE INDEX "reservation_ngo_organization_id_idx" ON "reservation"("ngo_organization_id");

-- CreateIndex
CREATE INDEX "reservation_donor_organization_id_idx" ON "reservation"("donor_organization_id");

-- CreateIndex
CREATE INDEX "reservation_status_collection_deadline_idx" ON "reservation"("status", "collection_deadline");

-- CreateIndex
CREATE INDEX "status_history_reservation_id_occurred_at_idx" ON "status_history"("reservation_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "no_show_record_reservation_id_key" ON "no_show_record"("reservation_id");

-- AddForeignKey
ALTER TABLE "status_history" ADD CONSTRAINT "status_history_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "no_show_record" ADD CONSTRAINT "no_show_record_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_record" ADD CONSTRAINT "consent_record_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written SQL below: Prisma's DSL cannot express these.

-- Invariant 1 (ADR-0006 section 1): at most one active reservation per donation, whole quantity.
CREATE UNIQUE INDEX "reservation_one_active_per_donation_key"
    ON "reservation" ("donation_id")
    WHERE "status" IN ('RESERVED', 'ACCEPTED');

-- Enumeration check constraints.
ALTER TABLE "reservation"
    ADD CONSTRAINT "reservation_status_check"
    CHECK ("status" IN ('RESERVED', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'NO_SHOW'));

ALTER TABLE "reservation"
    ADD CONSTRAINT "reservation_fulfillment_mode_check"
    CHECK ("fulfillment_mode" IN ('NGO_SELF_PICKUP', 'DELIVERY_PARTNER'));

ALTER TABLE "status_history"
    ADD CONSTRAINT "status_history_to_status_check"
    CHECK ("to_status" IN ('RESERVED', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'NO_SHOW'));

ALTER TABLE "status_history"
    ADD CONSTRAINT "status_history_from_status_check"
    CHECK ("from_status" IS NULL OR "from_status" IN ('RESERVED', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'NO_SHOW'));

ALTER TABLE "no_show_record"
    ADD CONSTRAINT "no_show_record_appeal_status_check"
    CHECK ("appeal_status" IN ('PENDING', 'APPEALED', 'UPHELD', 'OVERTURNED'));
