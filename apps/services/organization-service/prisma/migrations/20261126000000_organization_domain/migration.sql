-- PL-003 organization domain: generated DDL (prisma migrate diff against the PL-000 baseline) plus hand-written SQL below.
-- Run by organization_mig with search_path = organization. No grants here: default privileges apply.

-- CreateEnum
CREATE TYPE "organization_type" AS ENUM ('DONOR', 'NGO', 'DELIVERY_PARTNER');


-- CreateEnum
CREATE TYPE "organization_status" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED');


-- CreateEnum
CREATE TYPE "organization_role" AS ENUM ('DONOR_ADMIN', 'DONOR_STAFF', 'NGO_ADMIN', 'NGO_STAFF', 'DELIVERY_ADMIN', 'DELIVERY_OPERATOR');


-- CreateEnum
CREATE TYPE "membership_status" AS ENUM ('ACTIVE', 'REMOVED');


-- CreateEnum
CREATE TYPE "invitation_status" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');


-- CreateEnum
CREATE TYPE "verification_case_status" AS ENUM ('DRAFT', 'SUBMITTED', 'IN_REVIEW', 'APPROVED', 'REJECTED');


-- CreateTable
CREATE TABLE "organization" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_type" "organization_type" NOT NULL,
    "status" "organization_status" NOT NULL DEFAULT 'PENDING',
    "status_before_suspension" "organization_status",
    "aggregate_version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "organization_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "public_profile" (
    "organization_id" UUID NOT NULL,
    "display_name" TEXT NOT NULL,
    "public_label" TEXT,
    "description" TEXT,

    CONSTRAINT "public_profile_pkey" PRIMARY KEY ("organization_id")
);


-- CreateTable
CREATE TABLE "private_profile" (
    "organization_id" UUID NOT NULL,
    "legal_name" TEXT NOT NULL,

    CONSTRAINT "private_profile_pkey" PRIMARY KEY ("organization_id")
);


-- CreateTable
CREATE TABLE "private_contact" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "private_contact_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "location_public" (
    "location_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "approx_lat" DOUBLE PRECISION NOT NULL,
    "approx_lng" DOUBLE PRECISION NOT NULL,
    "public_label" TEXT,
    "storefront_address" TEXT,

    CONSTRAINT "location_public_pkey" PRIMARY KEY ("location_id")
);


-- CreateTable
CREATE TABLE "location_private" (
    "location_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "exact_address" TEXT NOT NULL,
    "exact_lat" DOUBLE PRECISION NOT NULL,
    "exact_lng" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "location_private_pkey" PRIMARY KEY ("location_id")
);


-- CreateTable
CREATE TABLE "location" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "location_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "storefront_designation" (
    "location_id" UUID NOT NULL,
    "consent_record_id" UUID NOT NULL,
    "activated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "storefront_designation_pkey" PRIMARY KEY ("location_id")
);


-- CreateTable
CREATE TABLE "consent_record" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "user_id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_record_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "service_area" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "center_lat" DOUBLE PRECISION,
    "center_lng" DOUBLE PRECISION,
    "radius_meters" DOUBLE PRECISION,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_area_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "capability_version" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "codes" TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "capability_version_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "membership" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" "organization_role" NOT NULL,
    "status" "membership_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "membership_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "membership_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "membership_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" "organization_role" NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "membership_history_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "invitation" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "role" "organization_role" NOT NULL,
    "code_hash" TEXT NOT NULL,
    "status" "invitation_status" NOT NULL DEFAULT 'PENDING',
    "created_by_user_id" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invitation_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "verification_case" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "status" "verification_case_status" NOT NULL DEFAULT 'DRAFT',
    "reviewer_user_id" TEXT,
    "decision_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(3),

    CONSTRAINT "verification_case_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "verification_document" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "verification_case_id" UUID NOT NULL,
    "document_type" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "uploaded_by_user_id" TEXT NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_document_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "status_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "from_status" TEXT NOT NULL,
    "to_status" TEXT NOT NULL,
    "reason" TEXT,
    "actor_user_id" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "status_history_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "account_status" (
    "user_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "changed_by_user_id" TEXT NOT NULL,
    "changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_status_pkey" PRIMARY KEY ("user_id")
);


-- CreateTable
CREATE TABLE "platform_role_assignment" (
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'PLATFORM_ADMIN',

    CONSTRAINT "platform_role_assignment_pkey" PRIMARY KEY ("user_id")
);


-- CreateTable
CREATE TABLE "idempotency_record" (
    "key" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "response_status" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_record_pkey" PRIMARY KEY ("user_id","key")
);


-- CreateIndex
CREATE INDEX "private_contact_organization_id_idx" ON "private_contact"("organization_id");


-- CreateIndex
CREATE INDEX "location_public_organization_id_idx" ON "location_public"("organization_id");


-- CreateIndex
CREATE INDEX "location_private_organization_id_idx" ON "location_private"("organization_id");


-- CreateIndex
CREATE INDEX "location_organization_id_idx" ON "location"("organization_id");


-- CreateIndex
CREATE INDEX "consent_record_organization_id_idx" ON "consent_record"("organization_id");


-- CreateIndex
CREATE INDEX "service_area_organization_id_idx" ON "service_area"("organization_id");


-- CreateIndex
CREATE UNIQUE INDEX "capability_version_organization_id_version_key" ON "capability_version"("organization_id", "version");


-- CreateIndex
CREATE INDEX "membership_user_id_idx" ON "membership"("user_id");


-- CreateIndex
CREATE INDEX "membership_organization_id_idx" ON "membership"("organization_id");


-- CreateIndex
CREATE INDEX "membership_history_organization_id_idx" ON "membership_history"("organization_id");


-- CreateIndex
CREATE INDEX "invitation_organization_id_idx" ON "invitation"("organization_id");


-- CreateIndex
CREATE INDEX "invitation_code_hash_idx" ON "invitation"("code_hash");


-- CreateIndex
CREATE UNIQUE INDEX "verification_case_organization_id_attempt_number_key" ON "verification_case"("organization_id", "attempt_number");


-- CreateIndex
CREATE INDEX "verification_document_verification_case_id_idx" ON "verification_document"("verification_case_id");


-- CreateIndex
CREATE INDEX "status_history_organization_id_idx" ON "status_history"("organization_id");


-- AddForeignKey
ALTER TABLE "public_profile" ADD CONSTRAINT "public_profile_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "private_profile" ADD CONSTRAINT "private_profile_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "private_contact" ADD CONSTRAINT "private_contact_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "location_public" ADD CONSTRAINT "location_public_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "location_private" ADD CONSTRAINT "location_private_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "location" ADD CONSTRAINT "location_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "service_area" ADD CONSTRAINT "service_area_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "capability_version" ADD CONSTRAINT "capability_version_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "membership" ADD CONSTRAINT "membership_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "verification_case" ADD CONSTRAINT "verification_case_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "verification_document" ADD CONSTRAINT "verification_document_verification_case_id_fkey" FOREIGN KEY ("verification_case_id") REFERENCES "verification_case"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "status_history" ADD CONSTRAINT "status_history_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ===========================================================================
-- Hand-written SQL (not expressible in schema.prisma). Reviewed for PL-003 task 3.2.
-- PostGIS lives in the public schema. Prisma connects with ?schema=organization (search_path = organization only),\n-- so every PostGIS type and function below is schema-qualified with public.
-- ===========================================================================

-- FR-042: at most one ACTIVE membership per (organization, user). Concurrent inserts: exactly one wins.
CREATE UNIQUE INDEX "membership_active_organization_id_user_id_key"
    ON "membership"("organization_id", "user_id")
    WHERE "status" = 'ACTIVE';

-- One open verification case per organization (FR-070). Open means DRAFT, SUBMITTED or IN_REVIEW.
CREATE UNIQUE INDEX "verification_case_open_organization_id_key"
    ON "verification_case"("organization_id")
    WHERE "status" IN ('DRAFT', 'SUBMITTED', 'IN_REVIEW');

-- FR-032: PostGIS geography for service areas. "polygon" is set for kind POLYGON.
-- For kind RADIUS the point is derived on the fly from center_lat/center_lng; the expression GiST index below
-- serves ST_DWithin(point_expr, ..., radius_meters). Raw queries must use the identical expression to hit the index.
-- Both are accessed through tested raw SQL (tech.md).
ALTER TABLE "service_area"
    ADD COLUMN "polygon" public.geography(Polygon, 4326);

CREATE INDEX "service_area_polygon_gist_idx" ON "service_area" USING GIST ("polygon");
CREATE INDEX "service_area_center_gist_idx" ON "service_area" USING GIST (
    (public.ST_SetSRID(public.ST_MakePoint("center_lng", "center_lat"), 4326)::public.geography)
);

ALTER TABLE "service_area"
    ADD CONSTRAINT "service_area_kind_check" CHECK ("kind" IN ('RADIUS', 'POLYGON')),
    ADD CONSTRAINT "service_area_center_lat_range_check" CHECK ("center_lat" IS NULL OR "center_lat" BETWEEN -90 AND 90),
    ADD CONSTRAINT "service_area_center_lng_range_check" CHECK ("center_lng" IS NULL OR "center_lng" BETWEEN -180 AND 180),
    ADD CONSTRAINT "service_area_radius_positive_check" CHECK ("radius_meters" IS NULL OR "radius_meters" > 0),
    ADD CONSTRAINT "service_area_geometry_shape_check" CHECK (
        ("kind" = 'RADIUS'
            AND "center_lat" IS NOT NULL AND "center_lng" IS NOT NULL AND "radius_meters" IS NOT NULL
            AND "polygon" IS NULL)
        OR
        ("kind" = 'POLYGON'
            AND "polygon" IS NOT NULL
            AND "center_lat" IS NULL AND "center_lng" IS NULL AND "radius_meters" IS NULL
            AND public.ST_IsValid("polygon"::public.geometry))
    );

-- Check constraints for text-typed enumerations (Prisma native enums already constrain the rest).
ALTER TABLE "consent_record"
    ADD CONSTRAINT "consent_record_action_check" CHECK ("action" IN ('GRANTED', 'REVOKED'));

ALTER TABLE "membership_history"
    ADD CONSTRAINT "membership_history_action_check" CHECK ("action" IN ('ROLE_CHANGED', 'REMOVED', 'LEFT'));

ALTER TABLE "status_history"
    ADD CONSTRAINT "status_history_from_status_check" CHECK ("from_status" IN ('PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED')),
    ADD CONSTRAINT "status_history_to_status_check" CHECK ("to_status" IN ('PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED'));

-- A row in account_status means DISABLED (absence means ACTIVE).
ALTER TABLE "account_status"
    ADD CONSTRAINT "account_status_status_check" CHECK ("status" IN ('DISABLED'));

ALTER TABLE "platform_role_assignment"
    ADD CONSTRAINT "platform_role_assignment_role_check" CHECK ("role" IN ('PLATFORM_ADMIN'));

-- Range and shape checks.
ALTER TABLE "organization"
    ADD CONSTRAINT "organization_aggregate_version_check" CHECK ("aggregate_version" >= 1);

ALTER TABLE "capability_version"
    ADD CONSTRAINT "capability_version_version_check" CHECK ("version" >= 1);

ALTER TABLE "verification_case"
    ADD CONSTRAINT "verification_case_attempt_number_check" CHECK ("attempt_number" >= 1);

ALTER TABLE "verification_document"
    ADD CONSTRAINT "verification_document_size_bytes_check" CHECK ("size_bytes" >= 0);

ALTER TABLE "location_public"
    ADD CONSTRAINT "location_public_approx_lat_check" CHECK ("approx_lat" BETWEEN -90 AND 90),
    ADD CONSTRAINT "location_public_approx_lng_check" CHECK ("approx_lng" BETWEEN -180 AND 180);

ALTER TABLE "location_private"
    ADD CONSTRAINT "location_private_exact_lat_check" CHECK ("exact_lat" BETWEEN -90 AND 90),
    ADD CONSTRAINT "location_private_exact_lng_check" CHECK ("exact_lng" BETWEEN -180 AND 180);