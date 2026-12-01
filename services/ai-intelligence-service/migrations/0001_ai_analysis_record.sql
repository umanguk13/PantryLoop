-- PL-005 task 8.1: AI analysis records, confirmations and quota counters.
-- Apply as ai_mig (owner of schema ai). Plain SQL: the Python service does not use Prisma.
-- Idempotent: safe to rerun.
-- Requirements: DO-001, DO-002, SEC-007, SEC-008.
-- Stored data is metadata only: no image bytes, URLs, signatures, addresses or contacts.

CREATE TABLE IF NOT EXISTS ai.ai_analysis_record (
    analysis_id            uuid PRIMARY KEY,
    organization_id        uuid NOT NULL,
    requested_by_user_id   uuid NOT NULL,
    operation              text NOT NULL CHECK (operation IN (
        'IMAGE_FOOD_ANALYSIS', 'NAME_CATEGORY_SUGGESTION',
        'DESCRIPTION_GENERATION', 'STRUCTURED_LISTING_SUGGESTION')),
    image_reference_id     text NULL,          -- opaque id only; never a URL or signature
    provider_name          text NOT NULL,
    model_identifier       text NOT NULL,
    model_version          text NOT NULL,
    usage_metadata         jsonb NULL,         -- absent (NULL), never fabricated
    outcome                text NOT NULL CHECK (outcome IN ('suggested', 'uncertain', 'provider_unavailable')),
    suggestion_payload     jsonb NULL,         -- schema-validated before write
    confidence             double precision NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
    uncertainty            text NOT NULL CHECK (uncertainty IN
        ('none', 'low_confidence', 'unknown_item', 'no_suggestion', 'provider_unavailable')),
    idempotency_key        text NULL,
    correlation_id         text NOT NULL,
    created_at             timestamptz NOT NULL DEFAULT now()
);

-- Idempotency replay lookup; NULL keys never collide (partial index).
CREATE UNIQUE INDEX IF NOT EXISTS ai_analysis_record_idem_uq
    ON ai.ai_analysis_record (organization_id, requested_by_user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ai_analysis_record_org_created_idx
    ON ai.ai_analysis_record (organization_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai.analysis_confirmation (
    analysis_id            uuid PRIMARY KEY REFERENCES ai.ai_analysis_record (analysis_id),
    decision               text NOT NULL CHECK (decision IN ('accepted', 'edited_then_accepted', 'rejected')),
    edited_fields          text[] NOT NULL DEFAULT '{}',  -- field names only, never values
    confirmed_by_user_id   uuid NOT NULL,
    confirmed_at           timestamptz NOT NULL DEFAULT now()
);

-- Mutable by design (a counter, not a record of what happened). Keeps default ai_rt DML.
CREATE TABLE IF NOT EXISTS ai.quota_counter (
    organization_id        uuid NOT NULL,
    operation              text NOT NULL,
    window_start           timestamptz NOT NULL,
    call_count             integer NOT NULL DEFAULT 0,
    PRIMARY KEY (organization_id, operation, window_start)
);

-- Append-only for the runtime role (SEC-008).
-- The pl_admin event trigger only covers tables named audit_event, so it does not cover these two.
-- ai_mig owns the tables and revokes directly. See docs/database/ai-append-only-runbook.md.
REVOKE ALL ON TABLE ai.ai_analysis_record FROM PUBLIC;
REVOKE ALL ON TABLE ai.ai_analysis_record FROM ai_rt;
GRANT SELECT, INSERT ON TABLE ai.ai_analysis_record TO ai_rt;

REVOKE ALL ON TABLE ai.analysis_confirmation FROM PUBLIC;
REVOKE ALL ON TABLE ai.analysis_confirmation FROM ai_rt;
GRANT SELECT, INSERT ON TABLE ai.analysis_confirmation TO ai_rt;
