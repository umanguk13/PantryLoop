CREATE TABLE "template" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "notification_type" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "title_pattern" TEXT NOT NULL,
    "body_pattern" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "template_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "template_notification_type_locale_version_key"
    ON "template"("notification_type", "locale", "version");
CREATE INDEX "template_notification_type_locale_is_active_idx"
    ON "template"("notification_type", "locale", "is_active");

CREATE TABLE "preference" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" TEXT,
    "organization_id" TEXT,
    "category" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "preference_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "preference_one_owner_check"
        CHECK (("user_id" IS NOT NULL) <> ("organization_id" IS NOT NULL))
);

CREATE UNIQUE INDEX "preference_user_category_channel_key"
    ON "preference"("user_id", "category", "channel") WHERE "user_id" IS NOT NULL;
CREATE UNIQUE INDEX "preference_organization_category_channel_key"
    ON "preference"("organization_id", "category", "channel") WHERE "organization_id" IS NOT NULL;

CREATE TABLE "notification" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" TEXT NOT NULL,
    "organization_id" TEXT,
    "notification_type" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "deep_link" TEXT NOT NULL,
    "read_state" TEXT NOT NULL DEFAULT 'UNREAD',
    "read_at" TIMESTAMPTZ(3),
    "source_event_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notification_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "notification_user_id_organization_id_created_at_idx"
    ON "notification"("user_id", "organization_id", "created_at");
CREATE INDEX "notification_user_id_organization_id_category_read_state_idx"
    ON "notification"("user_id", "organization_id", "category", "read_state");

CREATE TABLE "delivery_attempt" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "notification_id" UUID,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempt_number" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "delivery_attempt_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "delivery_attempt_notification_id_idx" ON "delivery_attempt"("notification_id");
