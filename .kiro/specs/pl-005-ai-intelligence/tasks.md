# Implementation Plan: PL-005 AI Intelligence

## Overview

Status: The Product Owner approved the current documented OD-01 to OD-12 assumptions and proposals on 2026-12-02. Task completion remains unverified; task 4.5 is still blocked pending the Donation Image_Reference contract. Implementation language is Python 3.13 (FastAPI, Pydantic), matching the `services/ai-intelligence-service` skeleton and the design, so no language selection is needed.

The plan extends the PL-000 `ai-intelligence-service` skeleton (`/health`, `/ready`, `/metrics`, correlation ID, safe error envelope, structured JSON logging, the `stub` Provider, `SuggestionRequest`/`ListingSuggestion` Pydantic models) without changing accepted PL-000 decisions. It depends on pieces that are not yet implemented in other specs (PL-002's real Gateway routing/rate-limit entries for `/api/v1/ai`, and the Donation service's Image_Reference issuance contract, which has no owning spec yet). Tasks that need them are marked BLOCKED and use documented test doubles (`InMemoryImageReferenceValidator`, an `InMemoryAuthVerifier`) for development until the real pieces land. This spec does not install a real AI Provider SDK, does not call a real model API, does not provision a cloud resource, and does not implement the Donation service. All database work runs against the local Docker Compose PostgreSQL container with the existing `ai`/`ai_rt`/`ai_mig` bootstrap.

### Task type legend

Every sub-task starts with one of these tags. A task has exactly one primary tag. A task may also name a gate.

- **REQUIRED**: must be done for PL-005 to be complete. Includes every test that `testing.md` makes mandatory for this service (schema, uncertainty, provider failure, no-safety-claim, manual-fallback contract, Python layer).
- **OPTIONAL**: marked with `*` after the checkbox. Property-based tests and extra examples that add confidence but do not gate completion. These must not be skipped silently. A skipped optional task is recorded in the checkpoint report.
- **BLOCKED**: cannot be finished until a named dependency exists (another spec's artifact, an implemented Donation service, or an approved Product Owner decision). Work that does not need the dependency may proceed with a test double, and the task names which part is blocked.
- **PO-APPROVAL**: needs an explicit Product Owner decision before the work starts (new dependency, new contract, policy value, LOCKED-decision change). The task names the OD identifier.

Gates use the identifiers of `requirements.md` (for example `OD-01`). A gate on a policy value never means "invent a default." The code fails closed with `POLICY_NOT_CONFIGURED` until the Product Owner supplies the value.

## Tasks

- [x] 1. Confirm skeleton baseline and extend configuration
  - [x] 1.1 [REQUIRED] Confirm the skeleton's Nx registration and baseline tests still pass
    - Depends on: none
    - Run the existing `lint`, `typecheck`, `test` and `build` Nx targets for `ai-intelligence-service` unmodified, and confirm the service is registered in the Nx project graph (the skeleton's `README.md` notes it was "Not registered in Nx until task 13" of PL-000; confirm that registration landed). Report actual output. If the project is not registered, this task is BLOCKED on the PL-000 registration step and the report names that gap instead of silently working around it
    - Files: none changed by this task (verification only)
    - _Requirements: NFR-001, NFR-009_
  - [x] 1.2 [REQUIRED] Extend `app/core/config.py` with the new policy and technical settings
    - Depends on: 1.1
    - Add `AiPolicyConfig` from the design (`provider_chains`, `per_provider_timeout_ms`, `max_attempts_per_provider`, `quota_policies`, `low_confidence_threshold`, `idempotency_window_seconds`, each `None`-default with no invented value, per OD-01, OD-03, OD-04, OD-05, OD-07) and the two engineering-default fields (`max_donor_text_length`, `max_image_bytes`, OD-12). Add technical settings the service needs to start: database connection string/role for schema `ai`, JWKS URL/issuer/audience placeholders (OD-08 names the exact verification library later; the config fields themselves are added now). Technical values are validated at startup; the service refuses to start on an invalid technical value; policy values left unset do not block startup (NFR-008)
    - Add placeholders only to `.env.example`, alongside the existing `AI_PROVIDER`/`AI_API_KEY`/`AI_TIMEOUT_MS` entries
    - Files: `services/ai-intelligence-service/app/core/config.py`, `.env.example`
    - Tests: unit tests for startup validation (invalid technical value refuses start, unset policy value starts), and a test that `.env.example` holds no value for any policy variable
    - _Requirements: NFR-008, A-08-equivalent, FR-052, OD-01, OD-03, OD-04, OD-07, OD-08, OD-12_
  - [x] 1.3 [REQUIRED] Add PL-005 error factories
    - Depends on: none
    - Extend `app/core/errors.py` with the new stable codes of the failure-scenario table (FS-004 to FS-016): `imageReferenceInvalid`, `aiQuotaExceeded` (with `Retry-After`), `policyNotConfigured`, `idempotencyKeyRequired`, `idempotencyKeyReused`, `confirmationAlreadyRecorded`, reusing the existing `AppError`/`error_response` pattern
    - Files: `services/ai-intelligence-service/app/core/errors.py`
    - Tests: one unit test per factory asserting code, status and a body with no stack trace or echoed donor text
    - _Requirements: API-003, FS-004 to FS-016_

- [x] 2. Response and request schemas (the advisory-boundary enforcement layer)
  - [x] 2.1 [REQUIRED] Add new Pydantic request and response models
    - Depends on: none
    - Extend `app/schemas/suggestion.py` with `ImageAnalysisRequest`, `NameCategoryRequest`, `DescriptionRequest`, `DescriptionSuggestion`, `StructuredListingSuggestion`; add `app/schemas/analysis.py` with `ModelMetadata`, `UsageMetadata`, `AnalysisResponse`, `AiAnalysisRecord` (read DTO), `Confirmation` (request/read DTO). Every model uses `model_config = ConfigDict(extra="forbid")` and the same `Uncertainty` literal and `is_suggestion_only: Literal[True] = True` pattern as the existing `ListingSuggestion`/`SuggestedItem`
    - Files: `services/ai-intelligence-service/app/schemas/suggestion.py`, `.../app/schemas/analysis.py`
    - _Requirements: FR-005, FR-006, FR-010, FR-030 to FR-033_
  - [x] 2.2 [REQUIRED] Write the forbidden-field scan unit test
    - Depends on: 2.1
    - Extend the existing `test_suggestion_models_have_no_safety_expiry_temperature_or_quantity_fields` pattern to enumerate every model added in 2.1 and assert no field name matches a food-safety/expiry/temperature/quantity/contamination/allergen pattern, and that every `is_suggestion_only` field rejects `False`
    - Files: `services/ai-intelligence-service/tests/test_schemas.py`
    - Acceptance: AC-002
    - _Requirements: FR-006, FR-007_
  - [x] 2.3 [OPTIONAL] Write property test for schema invariants
    - Depends on: 2.1
    - **Property 1: Response schemas never carry a forbidden claim and always mark suggestions as suggestions**
    - **Property 2: Confidence is always in [0, 1] and construction outside that range always fails**
    - **Validates: Requirements FR-005, FR-006, FR-007, FR-010**

- [x] 3. Provider abstraction extension and chain
  - [x] 3.1 [REQUIRED] Extend `AiProvider` and `StubProvider` with the four operation methods
    - Depends on: 2.1
    - Add `analyze_food_image`, `suggest_name_category`, `generate_description` to `AiProvider` (`app/providers/base.py`); `suggest_listing` (existing) becomes the `STRUCTURED_LISTING_SUGGESTION` method. Implement all four on `StubProvider`, each returning the appropriate empty/`no_suggestion` shape, exactly like the existing `suggest_listing` stub
    - Files: `services/ai-intelligence-service/app/providers/base.py`, `.../app/providers/stub.py`
    - _Requirements: FR-001 to FR-004, FR-013, FR-031_
  - [x] 3.2 [REQUIRED] Implement `ProviderChain` (`run_chain`)
    - Depends on: 3.1
    - Create `app/providers/chain.py`: `ProviderAttempt`, `ChainResult`, `ChainExhausted`, `run_chain` per the design's pseudocode — ordered Provider list, per-Provider `call_with_timeout` (extending the existing helper), bounded retry on retriable outcomes (timeout, connection failure, provider-reported rate limit), immediate advancement on non-retriable outcomes (auth failure, malformed-request rejection, content-policy refusal), raising `ChainExhausted`/`ProviderTimeoutError` only after every configured Provider is exhausted, with the raised error carrying only the stable code, never the underlying Provider's message
    - Files: `services/ai-intelligence-service/app/providers/chain.py`
    - _Requirements: FR-021 to FR-026_
  - [x] 3.3 [REQUIRED] Write unit tests for the provider chain
    - Depends on: 3.2
    - Extend the existing `SlowProvider`/`BrokenProvider` test doubles (`tests/test_provider_and_schemas.py`) with a scripted-outcome fake Provider; cover: first-success-in-order, retry-then-advance on a retriable failure, immediate-advance on a non-retriable failure, full exhaustion, and the existing "error message never leaks" assertion generalized to an arbitrary secret-bearing message
    - Files: `services/ai-intelligence-service/tests/test_provider_chain.py`
    - Acceptance: AC-004, AC-005
    - _Requirements: FR-021 to FR-026, FS-011, FS-012_
  - [x] 3.4 [OPTIONAL] Write property tests for the provider chain
    - Depends on: 3.3
    - **Property 3: The provider chain returns the first success in order, and model metadata names the provider that actually produced it**
    - **Property 4: Retry and advancement follow the retriable/non-retriable classification**
    - **Property 5: Provider failures never leak raw error content**
    - **Validates: Requirements FR-021, FR-022, FR-023, FR-024, FR-025, FR-026, FR-030, FR-031**
  - [x] 3.5 [PO-APPROVAL] Build `ProviderChain` instances from configuration via the factory
    - Depends on: 3.2, 1.2. Needs OD-01 (which real Provider, if any) and OD-04 (timeout/retry values). Until approved, `create_provider_chain` returns a chain containing only `StubProvider` for every operation, and every operation that would need a real Provider instead reports `POLICY_NOT_CONFIGURED` per FR-052 when `provider_chains` is unset for it
    - Files: `services/ai-intelligence-service/app/providers/factory.py`
    - _Requirements: FR-020, FR-052, OD-01, OD-04_

- [x] 4. Image reference validation
  - [x] 4.1 [REQUIRED] Define `ImageReferenceClaims` and the `ImageReferencePort` interface
    - Depends on: none
    - Create `app/services/image_reference.py` with `ImageReferenceClaims` (Pydantic, `extra="forbid"`), the `ImageReferencePort` protocol (`validate`, `fetch_bytes`), and `ImageReferenceInvalid` (maps to `IMAGE_REFERENCE_INVALID`)
    - Files: `services/ai-intelligence-service/app/services/image_reference.py`
    - _Requirements: FR-040 to FR-044, FR-090_
  - [x] 4.2 [REQUIRED] Implement `InMemoryImageReferenceValidator`
    - Depends on: 4.1
    - A test double that simulates Donation-service-issued references: well-formed/wrong-organization/expired/malformed/unknown-issuer cases, used by every automated test in this spec. `validate` never calls `fetch_bytes` internally; the orchestrator (task 6) is responsible for calling them in sequence and only after a successful validation
    - Files: `services/ai-intelligence-service/app/services/image_reference.py` (double lives alongside the port, test-importable)
    - _Requirements: FR-041, FR-042_
  - [x] 4.3 [REQUIRED] Write unit tests for image reference validation
    - Depends on: 4.2
    - Every claim-mutation case (wrong organization, expired, malformed, unknown issuer) is rejected with `IMAGE_REFERENCE_INVALID` before any byte fetch; a valid reference validates and `fetch_bytes` returns the simulated bytes
    - Files: `services/ai-intelligence-service/tests/test_image_reference.py`
    - Acceptance: AC-006
    - _Requirements: FR-040 to FR-042, FR-090, FS-008_
  - [x] 4.4 [OPTIONAL] Write property test for image reference validation
    - Depends on: 4.3
    - **Property 7: Image_Reference validation is exactly the declared rule, and no byte fetch or Provider call happens for an invalid reference**
    - **Validates: Requirements FR-040, FR-041, FR-042, FR-090**
  - [x] 4.5 [BLOCKED] Implement `HttpDonationServiceImageReferenceValidator`
    - Depends on: 4.1. Blocked until the Donation service exists and publishes its Image_Reference issuance contract (no owning spec yet; OD-10). Not implemented in PL-005; this task stays open as a named extension point. The factory that selects between the in-memory double and the real adapter (task 6.1) defaults to the in-memory double until this task is unblocked
    - Files: none (documented placeholder only; no code is written until unblocked)
    - _Requirements: FR-090, OD-10_

- [x] 5. Quota gate and injection guard
  - [x] 5.1 [REQUIRED] Implement the quota gate
    - Depends on: 1.2
    - Create `app/services/quota.py`: `QuotaPolicy`, `QuotaPort` protocol, `QuotaDecision`, and `InMemoryQuotaGate` (fixed-window counter keyed by `(organizationId, operation, windowStart)`, matching the design's in-process counter choice for the single-instance Phase 1 topology). The orchestrator (task 6) checks `AiPolicyConfig.quota_policies` for `None` before calling this port at all
    - Files: `services/ai-intelligence-service/app/services/quota.py`
    - _Requirements: FR-050 to FR-053_
  - [x] 5.2 [REQUIRED] Write unit and concurrency tests for the quota gate
    - Depends on: 5.1
    - Exact-at-limit behavior with a fake clock; two concurrent calls at the boundary (`N`th and `N+1`th) resolve to exactly `N` allowed; window rollover resets the count
    - Files: `services/ai-intelligence-service/tests/test_quota.py`
    - Acceptance: AC-008, AC-015
    - _Requirements: FR-050 to FR-053, FS-009, FS-010_
  - [x] 5.3 [OPTIONAL] Write property test for the quota gate
    - Depends on: 5.2
    - **Property 9: Quota enforcement matches the configured limit exactly, and an unconfigured quota always fails closed**
    - **Validates: Requirements FR-050, FR-051, FR-052, FR-053**
  - [x] 5.4 [REQUIRED] Implement the injection guard
    - Depends on: 2.1
    - Create `app/services/injection_guard.py`: `ProviderCallPlan`, `DonorContent`, `build_call_plan`, enforcing `max_donor_text_length`/`max_image_bytes` from `AiPolicyConfig` before constructing a plan, and keeping `system_instructions` free of any donor-supplied value by construction (no string concatenation of donor content into the instructions field)
    - Files: `services/ai-intelligence-service/app/services/injection_guard.py`
    - _Requirements: FR-060, FR-061, FR-062, FR-063_
  - [x] 5.5 [REQUIRED] Write unit tests for the injection guard
    - Depends on: 5.4
    - Oversized text and oversized image are rejected with `VALIDATION_FAILED` before a plan is built; a plan's `system_instructions` field never contains a substring of the donor input used to build it, for a fixed set of example injection phrases
    - Files: `services/ai-intelligence-service/tests/test_injection_guard.py`
    - Acceptance: AC-009
    - _Requirements: FR-060 to FR-063, FS-016_
  - [x] 5.6 [OPTIONAL] Write property tests for the injection guard
    - Depends on: 5.5
    - **Property 10: Donor-supplied content never alters the service's own configured behavior or appears as configuration in a response**
    - **Property 11: Oversized input is rejected before any Provider call**
    - **Validates: Requirements FR-060, FR-061, FR-062, FR-063**

- [x] 6. Checkpoint: pure application logic
  - Ensure all tests pass, ask the user if questions arise. Run ruff, mypy and pytest through the existing Nx targets. Report the actual output and list any skipped optional task.

- [x] 7. Authentication
  - [x] 7.1 [BLOCKED] Implement the AuthVerifierPort and an in-memory test double
    - Depends on: none. Blocked on OD-08 (choice of Python JWKS/JWT library) for the real implementation. Development and every automated test proceed with `InMemoryAuthVerifier`
    - Create `app/core/auth.py`: `AuthVerifierPort` protocol (`verify(token: str) -> AuthClaims`), `AuthClaims` (`sub`, `role`), `InMemoryAuthVerifier` (a configurable fake used by every test). Also define the Gateway-forwarded trusted-membership-claim shape this service expects (header name and structure proposed per OD-06, documented here, not finalized)
    - Files: `services/ai-intelligence-service/app/core/auth.py`
    - _Requirements: SEC-001, SEC-002, OD-06, OD-08_
  - [x] 7.2 [BLOCKED] Implement `JwksAuthVerifier`
    - Depends on: 7.1. Blocked until OD-08 is approved and the chosen library is added under OD-02's approval gate. Not implemented until then; the factory defaults to `InMemoryAuthVerifier` in every environment until a real verifier is wired
    - Files: `services/ai-intelligence-service/app/core/auth.py`
    - _Requirements: SEC-001, OD-08_
  - [x] 7.3 [REQUIRED] Implement authentication/authorization middleware wiring (using the test double)
    - Depends on: 7.1
    - A FastAPI dependency that verifies the bearer token via the configured `AuthVerifierPort`, re-checks the forwarded membership claim names the caller's organization and role (`DONOR_ADMIN`/`DONOR_STAFF`), and raises the stable `UNAUTHENTICATED`/`TOKEN_EXPIRED`/`FORBIDDEN` errors of FS-001 to FS-003
    - Files: `services/ai-intelligence-service/app/api/dependencies.py`
    - Tests: missing token, expired token, wrong role, missing/malformed membership claim
    - Files (tests): `services/ai-intelligence-service/tests/test_auth.py`
    - Acceptance: FS-001, FS-002, FS-003
    - _Requirements: SEC-001, SEC-002_

- [x] 8. Analysis repository and idempotency store
  - [x] 8.1 [REQUIRED] Write the plain-SQL migration for schema `ai`
    - Depends on: none
    - Create `services/ai-intelligence-service/migrations/0001_ai_analysis_record.sql` with `ai.ai_analysis_record`, `ai.analysis_confirmation`, `ai.quota_counter` and their indexes/constraints exactly as in the design's Data Models section, applied by `ai_mig`. Confirm the existing `pl_admin` append-only event-trigger mechanism (`database/README.md`) applies automatically to the two new append-only tables; if the target database forbids event triggers, add the documented `SELECT pl_admin.enforce_audit_append_only();` follow-up step to the migration runbook instead of skipping the protection
    - Files: `services/ai-intelligence-service/migrations/0001_ai_analysis_record.sql`
    - Acceptance: migration applies cleanly on an empty schema `ai`
    - _Requirements: DO-001, DO-002, SEC-007, SEC-008_
  - [x] 8.2 [REQUIRED] Write database integration tests against the real PostgreSQL container
    - Depends on: 8.1
    - `ai_rt` cannot run DDL, cannot read another service's schema, cannot `UPDATE`/`DELETE` `ai_analysis_record` or `analysis_confirmation`. `ai_mig` cannot read another service's schema. Two concurrent inserts with the same `(organizationId, userId, idempotencyKey)` : exactly one succeeds
    - Files: `services/ai-intelligence-service/tests/integration/test_database_roles.py`, `.../tests/integration/test_constraints.py`
    - Acceptance: `testing.md` Database tests
    - _Requirements: SEC-007, SEC-008, Property 12 (write-count part, backed by this constraint)_
  - [x] 8.3 [REQUIRED] Implement the repository and idempotency store
    - Depends on: 8.1
    - Create `app/infrastructure/db.py` (connection using role `ai_rt`), `app/infrastructure/analysis_repository.py` (insert/read `AiAnalysisRecord`, insert `Confirmation`, tenant-scoped reads taking `organization_id` as a mandatory argument), `app/infrastructure/idempotency.py` (lookup/insert against the unique partial index)
    - Files: `services/ai-intelligence-service/app/infrastructure/{db,analysis_repository,idempotency}.py`
    - _Requirements: FR-070 to FR-075, API-006, API-007, SEC-003_
  - [x] 8.4 [REQUIRED] Write repository and idempotency integration tests
    - Depends on: 8.3, 8.2
    - Write-then-read round trip, `usage_metadata` absent vs. present, tenant-scoped read returns nothing for another organization's record, idempotent replay writes no second row
    - Files: `services/ai-intelligence-service/tests/integration/test_repository.py`
    - Acceptance: AC-010, AC-012
    - _Requirements: FR-070, FR-074, SEC-003_
  - [x] 8.5 [OPTIONAL] Write property tests for the repository
    - Depends on: 8.4
    - **Property 6: Usage metadata is a faithful passthrough, never fabricated**
    - **Property 12: Exactly one AiAnalysisRecord per completed operation, with idempotent replay writing none extra**
    - **Property 14: AiAnalysisRecord reads are isolated by organization**
    - **Validates: Requirements FR-032, FR-033, FR-070, FR-074, SEC-003, API-006, API-007**

- [x] 9. Checkpoint: infrastructure and database
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the full service test suite. Report the actual output.

- [x] 10. Analysis orchestrator and routes
  - [x] 10.1 [REQUIRED] Implement the orchestrator for the four Analysis_Operations
    - Depends on: 3.5, 4.2, 5.1, 5.4, 7.3, 8.3
    - Create `app/services/analysis_orchestrator.py`: one use case per operation (`analyze_food_image`, `suggest_name_category`, `generate_description`, `suggest_listing`), each: checks idempotency replay first, then the quota gate, then (for image operations) validates the Image_Reference and fetches bytes, builds the call plan through the injection guard, calls `run_chain`, discards fetched bytes immediately after the call, writes exactly one `AiAnalysisRecord`, and returns the shaped `AnalysisResponse`
    - Files: `services/ai-intelligence-service/app/services/analysis_orchestrator.py`
    - _Requirements: FR-001 to FR-004, FR-008, FR-070, FR-080 to FR-082_
  - [x] 10.2 [REQUIRED] Implement the four Analysis_Operation routes
    - Depends on: 10.1
    - Create `app/api/ai.py`: `POST /api/v1/ai/analyze-food-image`, `POST /api/v1/ai/suggest-name-category`, `POST /api/v1/ai/generate-description`, `POST /api/v1/ai/suggest-listing`, each requiring `Idempotency-Key` (FS-006), authenticated via task 7.3's dependency, setting `Cache-Control: no-store` on every response
    - Files: `services/ai-intelligence-service/app/api/ai.py`
    - Acceptance: AC-001, AC-003
    - _Requirements: API-001, API-006, API-007, SEC-006_
  - [x] 10.3 [REQUIRED] Write unit and integration tests for the orchestrator and routes
    - Depends on: 10.2
    - Happy path per operation against the stub chain; quota-exceeded path; invalid-Image_Reference path; exhausted-chain path; missing-Idempotency-Key path; replay path; `no-store` header present on every success
    - Files: `services/ai-intelligence-service/tests/test_ai_routes.py`
    - Acceptance: AC-001, AC-003, AC-004 to AC-010
    - _Requirements: FR-001 to FR-004, FR-013, FR-021, FR-040 to FR-042, FR-050 to FR-053, FR-070, API-006, API-007, SEC-006_
  - [x] 10.4 [OPTIONAL] Write property test for Cache-Control
    - Depends on: 10.3
    - **Property 15: Every suggestion- or record-bearing response sets `Cache-Control: no-store`**
    - **Validates: Requirements SEC-006**

- [x] 11. Donor confirmation and analysis history
  - [x] 11.1 [REQUIRED] Implement confirmation recording
    - Depends on: 8.3, 7.3
    - Create the confirmation use case and `POST /api/v1/ai/analyses/{analysisId}/confirmation`: tenant-scoped lookup of the analysis, reject with `NOT_FOUND` if it belongs to another organization, reject with `CONFIRMATION_ALREADY_RECORDED` if already confirmed, otherwise insert the `Confirmation` row
    - Files: `services/ai-intelligence-service/app/api/ai.py` (route), `app/services/analysis_orchestrator.py` or a new `app/services/confirmation.py` (use case)
    - Acceptance: AC-011
    - _Requirements: FR-072, FR-073, FS-014, FS-015_
  - [x] 11.2 [REQUIRED] Implement analysis history reads
    - Depends on: 8.3, 7.3
    - `GET /api/v1/ai/analyses` (own organization, cursor pagination per `NFR-006`) and `GET /api/v1/ai/analyses/{analysisId}` (own organization, or any organization for `PLATFORM_ADMIN`), excluding image bytes, raw Image_Reference and raw Provider error text from every response, per the design's Property 8
    - Files: `services/ai-intelligence-service/app/api/ai.py`
    - Acceptance: AC-012
    - _Requirements: FR-074, FR-075, NFR-006, SEC-003, SEC-006_
  - [x] 11.3 [REQUIRED] Write tests for confirmation and history
    - Depends on: 11.1, 11.2
    - Concurrent double-confirmation resolves to exactly one recorded confirmation; cross-organization read returns `NOT_FOUND`/omits from the list; `PLATFORM_ADMIN` can read any organization's record; response never contains a forbidden field (reuse the task 2.2 scan against these response shapes too)
    - Files: `services/ai-intelligence-service/tests/test_confirmation.py`, `.../tests/test_analysis_history.py`
    - Acceptance: AC-011, AC-012
    - _Requirements: FR-072 to FR-075, SEC-003_
  - [x] 11.4 [OPTIONAL] Write property tests for confirmation and history
    - Depends on: 11.3
    - **Property 8: No image byte, signed reference, or raw provider text is ever persisted, logged or returned after the originating request**
    - **Property 13: Donor confirmation is recorded exactly once per analysis and never inferred**
    - **Validates: Requirements FR-043, FR-044, FR-072, FR-073, FR-075, PRV-002, PRV-003, PRV-004, FS-015**

- [x] 12. Checkpoint: public API behavior
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck and the service tests, report actual output, and list every task still BLOCKED or waiting for a Product Owner decision.

- [x] 13. Observability, readiness and privacy hardening
  - [x] 13.1 [REQUIRED] Extend `/ready` with non-critical Provider and database checks
    - Depends on: 10.1
    - Register a `ReadinessCheck` per configured Provider (`critical=False`, consistent with the existing `provider-stub` check) and a database check (`critical=True`, since a database outage prevents even writing a failure record). No change to the `/health`/`/metrics` response shapes
    - Files: `services/ai-intelligence-service/app/main.py`, `app/services/readiness.py` (no signature change expected; registration only)
    - Tests: `/ready` reports `degraded` when a configured Provider is down, `fail` when the database is down
    - _Requirements: NFR-009, FS-013_
  - [x] 13.2 [REQUIRED] Extend structured logging allow-list and add the log-capture privacy test
    - Depends on: 13.1
    - Confirm `ALLOWED_FIELDS` in `app/observability/logging.py` needs no new field for this spec's logging (operation kind, outcome, confidence, uncertainty, provider — already expressible with existing allow-listed keys plus any new key explicitly added here only if required); extend the existing `LogCapture` test fixture (`tests/conftest.py`) into a suite-wide scan for forbidden content (donor free text, image bytes, raw Image_Reference, raw Provider error text), adapting the private-data-guard pattern into Python
    - Files: `services/ai-intelligence-service/app/observability/logging.py` (only if a new allow-listed key is genuinely needed), `services/ai-intelligence-service/tests/test_log_privacy.py`
    - Acceptance: AC-007
    - _Requirements: NFR-004, PRV-002, PRV-003, PRV-004_
  - [x] 13.3 [REQUIRED] Write the mandatory AI test suite required by `testing.md`
    - Depends on: 10.3, 11.3, 13.2
    - Consolidate (by reference, not duplication) the tests that satisfy `testing.md`'s "AI tests": schema validation including confidence/uncertainty (task 2.2, 2.3), low-confidence/unknown-item returns uncertainty not a guess (task 3.3), provider timeout/failure returns a stable error (task 3.3), AI output never contains a food-safety/expiry/temperature/quantity claim (task 2.2). Add the one test this task introduces net-new: a contract-level assertion that no route this service defines is a precondition for Donation-service listing creation (checks the OpenAPI document's description fields per design's API-004-equivalent note, since the real end-to-end manual-fallback E2E test is owned jointly with the Donation service's own spec and cannot be written until that service exists)
    - Files: `services/ai-intelligence-service/tests/test_manual_fallback_contract.py`
    - Acceptance: `testing.md` AI tests
    - _Requirements: FR-080 to FR-082_

- [x] 14. OpenAPI and contract validation
  - [x] 14.1 [REQUIRED] Update `openapi.yaml`
    - Depends on: 10.2, 11.1, 11.2
    - Document every route of the API route inventory: request/response schemas, `Idempotency-Key`, pagination, error codes, `no-store` header, and a description on each Analysis_Operation route stating it is optional for listing creation (FR-082)
    - Files: `services/ai-intelligence-service/openapi.yaml`
    - _Requirements: API-001 to API-007_
  - [x] 14.2 [REQUIRED] Extend `test_openapi_sync.py`
    - Depends on: 14.1
    - Every route response validates against the OpenAPI document; no route exists that is not documented
    - Files: `services/ai-intelligence-service/tests/test_openapi_sync.py`
    - Acceptance: AC-002 (schema), contract coverage of the full route inventory
    - _Requirements: API-004, API-005_
  - [x] 14.3 [PO-APPROVAL] Record the Gateway change request for `/api/v1/ai/**`
    - Depends on: 14.1. Needs confirmation that PL-002's `sensitive` rate-limit class and route table include every path this spec adds (PL-002's design already anticipates `/api/v1/ai` as a single sensitive-class entry; this task records the exact six paths as a change request). Does not edit `apps/api-gateway` files
    - Files: `services/ai-intelligence-service/tests/contract/gateway-route-policy.fixture.md` (or `.json`, matching whatever fixture format PL-002's own `tasks.md` task 6.1/10.1 expects)
    - _Requirements: API-001, SEC-005_

- [x] 15. Final checkpoint: completion gate
  - Ensure all tests pass, ask the user if questions arise. Run format, lint, strict typecheck, unit, integration, concurrency, contract, privacy and the mandatory AI/Python test suites, OpenAPI contract validation, migration validation and the Nx build for `ai-intelligence-service`. Report the actual output. Do not merge with a failing privacy or AI-claim-boundary test.

## Completion criteria

PL-005 is complete only when all of the following hold. This file marks no task complete. The implementing agent marks tasks as work lands.

1. Every REQUIRED task is done and its tests pass with output reported (never assumed).
2. Every acceptance criterion AC-001 to AC-015 maps to at least one passing test (see the traceability table).
3. Every PO-APPROVAL task has a recorded Product Owner decision, or the dependent endpoint demonstrably fails closed with `POLICY_NOT_CONFIGURED` and the open decision is listed in the final report.
4. Every BLOCKED task either is unblocked and done, or is listed in the final report with its blocking dependency. Tasks 4.5 and 7.2 stay blocked until the Donation service exists (OD-10) and a Python JWKS library is approved (OD-08) respectively.
5. The mandatory suites (schema, provider-failure, no-safety-claim, manual-fallback contract, privacy, concurrency, contract, database roles) pass.
6. No cloud resource was provisioned, no real Provider API key is in git, and no undecided value from `business-rules.md` or this spec's own open decisions was invented.
7. Optional tasks left undone are listed in the final report.

## Notes

- Tasks marked `*` are optional. Property tests use `hypothesis` (added as a dev-only dependency; does not call a real Provider and does not need OD-02's approval gate), at least 100 examples (`@settings(max_examples=100)`), and a tag comment of the form `# Feature: pl-005-ai-intelligence, Property N: <title>`.
- Mandatory suites required by `testing.md` (AI tests, Python test layer, privacy) are REQUIRED even though they are tests.
- A real Provider SDK, a Python JWKS/JWT library, and the Donation service's actual Image_Reference adapter all need approval or an upstream dependency under OD-01, OD-02, OD-08 and OD-10 respectively. No task installs or implements any of them before that approval or that dependency exists.
- Gateway changes belong to PL-002 and happen only through the recorded change request (task 14.3).
- Reference documents: `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md` for pagination and error codes, `database/README.md` for the append-only mechanism, ADR-0005 (Proposed) for the data-ownership resolution this spec's Introduction states.

## Acceptance criteria traceability

| Criterion | Verified by |
|---|---|
| AC-001 | 10.2, 10.3 |
| AC-002 | 2.2, 14.2 |
| AC-003 | 3.5, 10.3 |
| AC-004 | 3.3, 3.4 |
| AC-005 | 3.3, 3.4 |
| AC-006 | 4.3, 4.4 |
| AC-007 | 13.2 |
| AC-008 | 5.2, 5.3 |
| AC-009 | 5.5, 5.6 |
| AC-010 | 8.4, 8.5, 10.3 |
| AC-011 | 11.3, 11.4 |
| AC-012 | 8.4, 11.3 |
| AC-013 | 13.3 |
| AC-014 | 8.2 |
| AC-015 | 1.2, 5.2 |

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1", "4.1", "7.1", "8.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.2", "3.1", "4.2", "5.1", "5.4", "7.3", "8.3"] },
    { "id": 2, "tasks": ["2.3", "3.2", "4.3", "4.5", "5.2", "5.5", "7.2", "8.2"] },
    { "id": 3, "tasks": ["3.3", "4.4", "5.6"] },
    { "id": 4, "tasks": ["3.4", "3.5", "5.3", "8.4"] },
    { "id": 5, "tasks": ["8.5"] },
    { "id": 6, "tasks": ["6"] },
    { "id": 7, "tasks": ["10.1"] },
    { "id": 8, "tasks": ["10.2", "11.1", "11.2"] },
    { "id": 9, "tasks": ["10.3", "11.3"] },
    { "id": 10, "tasks": ["10.4", "11.4"] },
    { "id": 11, "tasks": ["9"] },
    { "id": 12, "tasks": ["13.1"] },
    { "id": 13, "tasks": ["13.2"] },
    { "id": 14, "tasks": ["13.3"] },
    { "id": 15, "tasks": ["12"] },
    { "id": 16, "tasks": ["14.1"] },
    { "id": 17, "tasks": ["14.2", "14.3"] },
    { "id": 18, "tasks": ["15"] }
  ]
}
```
