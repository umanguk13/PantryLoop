-- CreateEnum
CREATE TYPE "FulfillmentModeCode" AS ENUM ('NGO_SELF_PICKUP', 'DELIVERY_PARTNER');

-- CreateEnum
CREATE TYPE "CompletionOutcome" AS ENUM ('PENDING', 'COMPLETED', 'UNRECONCILED', 'ENDED_WITHOUT_COMPLETION');

-- CreateTable
CREATE TABLE "donation_impact_state" (
    "donation_id" UUID NOT NULL,
    "donor_organization_id" UUID NOT NULL,
    "ngo_organization_id" UUID,
    "delivery_organization_id" UUID,
    "reservation_id" UUID,
    "fulfillment_mode" "FulfillmentModeCode",
    "category_code" TEXT,
    "locality_label" TEXT,
    "approx_grid_cell" TEXT,
    "listed_quantity" DECIMAL(12,3),
    "listed_unit_code" TEXT,
    "reserved_quantity" DECIMAL(12,3),
    "reserved_unit_code" TEXT,
    "handed_over_quantity" DECIMAL(12,3),
    "handed_over_unit_code" TEXT,
    "partner_collected_quantity" DECIMAL(12,3),
    "partner_collected_unit_code" TEXT,
    "delivered_quantity" DECIMAL(12,3),
    "delivered_unit_code" TEXT,
    "recipient_confirmed_quantity" DECIMAL(12,3),
    "recipient_confirmed_unit_code" TEXT,
    "verified_completed_quantity" DECIMAL(12,3),
    "verified_completed_unit_code" TEXT,
    "completion_outcome" "CompletionOutcome" NOT NULL DEFAULT 'PENDING',
    "completed_at" TIMESTAMPTZ(3),
    "published_at" TIMESTAMPTZ(3),
    "pending_discrepancy" JSONB,
    "last_applied_versions" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "donation_impact_state_pkey" PRIMARY KEY ("donation_id")
);

-- CreateTable
CREATE TABLE "quantity_discrepancy_adjustment" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "donation_id" UUID NOT NULL,
    "previous_quantity" DECIMAL(12,3) NOT NULL,
    "previous_unit_code" TEXT NOT NULL,
    "new_quantity" DECIMAL(12,3) NOT NULL,
    "new_unit_code" TEXT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "source_event_id" UUID NOT NULL,
    "applied_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quantity_discrepancy_adjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_aggregate_daily" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID,
    "time_bucket" TEXT NOT NULL,
    "unit_code" TEXT,
    "fulfillment_mode" "FulfillmentModeCode",
    "locality_label" TEXT,
    "category_code" TEXT,
    "listed_quantity_sum" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "reserved_quantity_sum" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "handed_over_quantity_sum" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "partner_collected_quantity_sum" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "delivered_quantity_sum" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "recipient_confirmed_quantity_sum" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "verified_completed_quantity_sum" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "completed_donation_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "dashboard_aggregate_daily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "estimation_assumption" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "estimate_type" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "factor" DECIMAL(12,6) NOT NULL,
    "source_citation" TEXT NOT NULL,
    "effective_from" TIMESTAMPTZ(3) NOT NULL,
    "effective_to" TIMESTAMPTZ(3),
    "approved_by_note" TEXT,

    CONSTRAINT "estimation_assumption_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "donation_impact_state_donor_organization_id_idx" ON "donation_impact_state"("donor_organization_id");

-- CreateIndex
CREATE INDEX "donation_impact_state_ngo_organization_id_idx" ON "donation_impact_state"("ngo_organization_id");

-- CreateIndex
CREATE INDEX "donation_impact_state_delivery_organization_id_idx" ON "donation_impact_state"("delivery_organization_id");

-- CreateIndex
CREATE INDEX "donation_impact_state_reservation_id_idx" ON "donation_impact_state"("reservation_id");

-- CreateIndex
CREATE INDEX "donation_impact_state_completion_outcome_idx" ON "donation_impact_state"("completion_outcome");

-- CreateIndex
CREATE INDEX "donation_impact_state_published_at_idx" ON "donation_impact_state"("published_at");

-- CreateIndex
CREATE INDEX "quantity_discrepancy_adjustment_donation_id_idx" ON "quantity_discrepancy_adjustment"("donation_id");

-- CreateIndex
CREATE INDEX "dashboard_aggregate_daily_time_bucket_idx" ON "dashboard_aggregate_daily"("time_bucket");

-- CreateIndex
CREATE UNIQUE INDEX "dashboard_aggregate_daily_organization_id_time_bucket_unit__key" ON "dashboard_aggregate_daily"("organization_id", "time_bucket", "unit_code", "fulfillment_mode", "locality_label", "category_code");

-- CreateIndex
CREATE UNIQUE INDEX "estimation_assumption_estimate_type_version_key" ON "estimation_assumption"("estimate_type", "version");

-- AddForeignKey
ALTER TABLE "quantity_discrepancy_adjustment" ADD CONSTRAINT "quantity_discrepancy_adjustment_donation_id_fkey" FOREIGN KEY ("donation_id") REFERENCES "donation_impact_state"("donation_id") ON DELETE RESTRICT ON UPDATE CASCADE;

