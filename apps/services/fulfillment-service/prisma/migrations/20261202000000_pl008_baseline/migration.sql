-- CreateTable
CREATE TABLE "fulfillment" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reservation_id" UUID NOT NULL,
    "donation_id" UUID NOT NULL,
    "ngo_organization_id" UUID NOT NULL,
    "donor_organization_id" UUID NOT NULL,
    "fulfillment_mode" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "is_held" BOOLEAN NOT NULL DEFAULT false,
    "donation_paused" BOOLEAN NOT NULL DEFAULT false,
    "reserved_quantity" DECIMAL(12,3) NOT NULL,
    "handed_over_quantity" DECIMAL(12,3),
    "partner_collected_quantity" DECIMAL(12,3),
    "delivered_quantity" DECIMAL(12,3),
    "recipient_received_quantity" DECIMAL(12,3),
    "verified_completed_quantity" DECIMAL(12,3),
    "unit_code" TEXT NOT NULL,
    "collector_user_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "donation_completed_emitted_at" TIMESTAMPTZ(3),

    CONSTRAINT "fulfillment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pickup_authorization" (
    "reservation_id" UUID NOT NULL,
    "policy_version" TEXT NOT NULL,
    "authorized_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pickup_authorization_pkey" PRIMARY KEY ("reservation_id")
);

-- CreateTable
CREATE TABLE "delivery_task" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fulfillment_id" UUID NOT NULL,
    "claimed_by_org_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assignment" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "delivery_task_id" UUID NOT NULL,
    "partner_org_id" UUID NOT NULL,
    "operator_user_id" UUID NOT NULL,
    "assignment_mode" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "end_reason" TEXT,

    CONSTRAINT "assignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_record" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fulfillment_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "location_access_grant" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fulfillment_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "organization_id" UUID NOT NULL,
    "authorized_user_id" UUID NOT NULL,
    "consent_record_id" UUID NOT NULL,
    "granted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_reason" TEXT,

    CONSTRAINT "location_access_grant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "otp" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fulfillment_id" UUID NOT NULL,
    "authorized_user_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "invalidated_at" TIMESTAMPTZ(3),

    CONSTRAINT "otp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_item" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fulfillment_id" UUID NOT NULL,
    "step" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "content_hash" TEXT NOT NULL,
    "uploaded_by_user_id" UUID NOT NULL,
    "uploaded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "incident" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fulfillment_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "opened_by_user_id" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_by_user_id" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "outcome" TEXT,
    "resolution_reason" TEXT,

    CONSTRAINT "incident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quantity_adjustment" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fulfillment_id" UUID NOT NULL,
    "before_value" DECIMAL(12,3) NOT NULL,
    "after_value" DECIMAL(12,3) NOT NULL,
    "reason" TEXT NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "corrected_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quantity_adjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fulfillment_status_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fulfillment_id" UUID NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fulfillment_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_record" (
    "user_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "response_body" JSONB NOT NULL,
    "status_code" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_record_pkey" PRIMARY KEY ("user_id","key")
);

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_reservation_id_key" ON "fulfillment"("reservation_id");

-- CreateIndex
CREATE INDEX "fulfillment_ngo_organization_id_idx" ON "fulfillment"("ngo_organization_id");

-- CreateIndex
CREATE INDEX "fulfillment_donor_organization_id_idx" ON "fulfillment"("donor_organization_id");

-- CreateIndex
CREATE INDEX "fulfillment_donation_id_idx" ON "fulfillment"("donation_id");

-- CreateIndex
CREATE INDEX "fulfillment_status_idx" ON "fulfillment"("status");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_task_fulfillment_id_key" ON "delivery_task"("fulfillment_id");

-- CreateIndex
CREATE INDEX "assignment_operator_user_id_ended_at_idx" ON "assignment"("operator_user_id", "ended_at");

-- CreateIndex
CREATE INDEX "assignment_partner_org_id_idx" ON "assignment"("partner_org_id");

-- CreateIndex
CREATE UNIQUE INDEX "consent_record_id_fulfillment_id_key" ON "consent_record"("id", "fulfillment_id");

-- CreateIndex
CREATE INDEX "location_access_grant_fulfillment_id_purpose_idx" ON "location_access_grant"("fulfillment_id", "purpose");

-- CreateIndex
CREATE INDEX "location_access_grant_authorized_user_id_idx" ON "location_access_grant"("authorized_user_id");

-- CreateIndex
CREATE INDEX "otp_fulfillment_id_purpose_idx" ON "otp"("fulfillment_id", "purpose");

-- CreateIndex
CREATE INDEX "incident_fulfillment_id_idx" ON "incident"("fulfillment_id");

-- CreateIndex
CREATE INDEX "fulfillment_status_history_fulfillment_id_occurred_at_idx" ON "fulfillment_status_history"("fulfillment_id", "occurred_at");

-- AddForeignKey
ALTER TABLE "delivery_task" ADD CONSTRAINT "delivery_task_fulfillment_id_fkey" FOREIGN KEY ("fulfillment_id") REFERENCES "fulfillment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignment" ADD CONSTRAINT "assignment_delivery_task_id_fkey" FOREIGN KEY ("delivery_task_id") REFERENCES "delivery_task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_record" ADD CONSTRAINT "consent_record_fulfillment_id_fkey" FOREIGN KEY ("fulfillment_id") REFERENCES "fulfillment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "location_access_grant" ADD CONSTRAINT "location_access_grant_fulfillment_id_fkey" FOREIGN KEY ("fulfillment_id") REFERENCES "fulfillment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "location_access_grant" ADD CONSTRAINT "location_access_grant_consent_record_id_fulfillment_id_fkey" FOREIGN KEY ("consent_record_id", "fulfillment_id") REFERENCES "consent_record"("id", "fulfillment_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "otp" ADD CONSTRAINT "otp_fulfillment_id_fkey" FOREIGN KEY ("fulfillment_id") REFERENCES "fulfillment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_item" ADD CONSTRAINT "evidence_item_fulfillment_id_fkey" FOREIGN KEY ("fulfillment_id") REFERENCES "fulfillment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incident" ADD CONSTRAINT "incident_fulfillment_id_fkey" FOREIGN KEY ("fulfillment_id") REFERENCES "fulfillment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quantity_adjustment" ADD CONSTRAINT "quantity_adjustment_fulfillment_id_fkey" FOREIGN KEY ("fulfillment_id") REFERENCES "fulfillment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_status_history" ADD CONSTRAINT "fulfillment_status_history_fulfillment_id_fkey" FOREIGN KEY ("fulfillment_id") REFERENCES "fulfillment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One current assignment and one completion event per fulfillment, including concurrent writers.
CREATE UNIQUE INDEX "assignment_one_current_per_task"
  ON "assignment" ("delivery_task_id") WHERE "ended_at" IS NULL;
CREATE UNIQUE INDEX "outbox_one_donation_completed_per_fulfillment"
  ON "outbox" (("payload" -> 'payload' ->> 'fulfillmentId'))
  WHERE "event_type" = 'DonationCompleted';
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_completion_identity_required" CHECK (
  "event_type" <> 'DonationCompleted' OR (
    "payload" -> 'payload' ->> 'fulfillmentId' IS NOT NULL AND
    "payload" -> 'payload' ->> 'completionId' IS NOT NULL AND
    length("payload" -> 'payload' ->> 'fulfillmentId') > 0 AND
    "payload" -> 'payload' ->> 'fulfillmentId' = "payload" -> 'payload' ->> 'completionId'
  )
);
ALTER TABLE "fulfillment" ADD CONSTRAINT "fulfillment_mode_status_valid" CHECK (
  ("fulfillment_mode" = 'NGO_SELF_PICKUP' AND "status" IN (
    'CREATED', 'COLLECTOR_DESIGNATED', 'PICKUP_CONFIRMED', 'HANDED_OVER',
    'RECEIPT_CONFIRMED', 'COMPLETED', 'CANCELLED', 'FAILED_PICKUP'
  )) OR
  ("fulfillment_mode" = 'DELIVERY_PARTNER' AND "status" IN (
    'TASK_OPEN', 'TASK_ASSIGNED', 'OPERATOR_ACCEPTED', 'PICKUP_CONFIRMED',
    'HANDED_OVER', 'PICKED_UP', 'DELIVERED', 'RECEIPT_CONFIRMED', 'COMPLETED',
    'CANCELLED', 'FAILED_PICKUP', 'FAILED_DELIVERY'
  ))
);
ALTER TABLE "fulfillment" ADD CONSTRAINT "fulfillment_quantities_valid" CHECK (
  "reserved_quantity" > 0 AND
  ("handed_over_quantity" IS NULL OR "handed_over_quantity" > 0 AND "handed_over_quantity" <= "reserved_quantity") AND
  ("partner_collected_quantity" IS NULL OR "partner_collected_quantity" > 0 AND "handed_over_quantity" IS NOT NULL AND "partner_collected_quantity" <= "handed_over_quantity") AND
  ("delivered_quantity" IS NULL OR "delivered_quantity" > 0 AND "partner_collected_quantity" IS NOT NULL AND "delivered_quantity" <= "partner_collected_quantity") AND
  ("recipient_received_quantity" IS NULL OR "recipient_received_quantity" > 0 AND "recipient_received_quantity" <= "reserved_quantity") AND
  ("verified_completed_quantity" IS NULL OR "verified_completed_quantity" > 0 AND "verified_completed_quantity" <= "reserved_quantity")
);
ALTER TABLE "fulfillment" ADD CONSTRAINT "fulfillment_completion_requires_receipt" CHECK (
  "status" <> 'COMPLETED' OR (
    "recipient_received_quantity" IS NOT NULL AND
    "verified_completed_quantity" IS NOT NULL AND NOT "is_held" AND
    "donation_completed_emitted_at" IS NOT NULL
  )
);
ALTER TABLE "location_access_grant" ADD CONSTRAINT "grant_purpose_and_lifetime_valid" CHECK (
  "purpose" IN ('SELF_PICKUP_ADDRESS', 'DELIVERY_PICKUP_ADDRESS', 'DELIVERY_DROPOFF_ADDRESS') AND
  "expires_at" > "granted_at"
);
ALTER TABLE "assignment" ADD CONSTRAINT "assignment_mode_valid" CHECK (
  "assignment_mode" IN ('ADMIN_ASSIGNED', 'SELF_ASSIGNED')
);
ALTER TABLE "otp" ADD CONSTRAINT "otp_record_valid" CHECK (
  "purpose" IN ('PICKUP', 'DROPOFF') AND "attempts" >= 0 AND "max_attempts" > 0 AND
  "expires_at" > "issued_at" AND "code_hash" ~ '^[0-9a-f]{64}$'
);

-- Preserve the incident's opening facts. Only the resolution sub-state can be changed.
REVOKE UPDATE, DELETE ON "incident" FROM fulfillment_rt;
GRANT UPDATE ("resolved_by_user_id", "resolved_at", "outcome", "resolution_reason")
  ON "incident" TO fulfillment_rt;
