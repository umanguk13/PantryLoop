# PL-005 Design

Status: Proposed, waiting for Product Owner approval of `requirements.md`, this file and `tasks.md`, and specifically of the open decisions OD-01 through OD-12 in `requirements.md`. Depends on PL-000 (`services/ai-intelligence-service` skeleton, `database/ai/bootstrap.sql`, schema `ai`) and PL-002 (Gateway routing of `/api/v1/ai/**` under the `sensitive` rate-limit class). The Donation service's Image_Reference issuance contract does not exist yet; this design specifies the contract PL-005 expects and treats every reference as unverifiable until that service is implemented (OD-10). Items marked (proposal) are not yet Product Owner decisions.

## Overview

PL-005 turns the `ai-intelligence-service` skeleton into the AI Intelligence Service: four advisory Analysis_Operations behind one `AiProvider` abstraction, a Provider_Chain with timeout/retry/fallback, authorized server-side image retrieval, quotas, prompt-injection-resistant request construction, and an append-only `AiAnalysisRecord`. Every design choice below protects one invariant: **the AI_Service can suggest, but only the donor can decide, and the donor can always decide without the AI_Service.**

Four design choices shape everything below:

1. **The response schema is the enforcement mechanism for the advisory boundary**, not a code review convention. The skeleton's `ListingSuggestion`/`SuggestedItem` models (`app/schemas/suggestion.py`) already use `model_config = ConfigDict(extra="forbid")` and a closed `Uncertainty` literal; this spec extends the same pattern to every new response model, and a unit test enumerates every field name in every response model and asserts none matches a food-safety/expiry/temperature/quantity/allergen/eligibility pattern (mirroring the skeleton's existing `test_suggestion_models_have_no_safety_expiry_temperature_or_quantity_fields`). A Provider cannot inject a forbidden claim into a response because there is no field to put it in.
2. **The Provider abstraction is the only way code calls a model.** No application code imports an SDK directly; every call goes through `AiProvider` and `call_with_timeout`/a new `ProviderChain` wrapper, so timeout, retry, fallback and raw-error redaction happen in one place regardless of which Provider is configured.
3. **Donor confirmation is a separate, explicit write this service receives, never inferred.** A `Listing_Suggestion` response and an `AiAnalysisRecord` row exist the instant an Analysis_Operation completes, independent of whether the donor ever acts on it. The record only gains a `confirmation` sub-row through a distinct authenticated POST from the donor. No code path infers a confirmation from the fact that a suggestion was returned, viewed, or that a donation was later created.
4. **Every policy-dependent behavior fails closed.** Consistent with `business-rules.md` ("Not decided yet" values are never invented) and PL-003's precedent, an unset Quota, Provider_Chain or threshold returns `503 POLICY_NOT_CONFIGURED` for the dependent operation only; it never falls back to an unlimited or default-guessed value.

## Architecture

### Position in the system

```mermaid
flowchart LR
    subgraph Clients
        Web[Angular PWA / Capacitor / Electron - donor listing UI, later spec]
    end
    subgraph GW[API Gateway - PL-002]
        AUTHN[AuthN/AuthZ, sensitive rate limit]
    end
    subgraph AISVC[AI Intelligence Service - PL-005]
        PUB["Public API /api/v1/ai/**"]
        DOM[Application layer: operation orchestration, quota, injection guard]
        CHAIN[ProviderChain: timeout, retry, fallback]
        REPO[Repository: AiAnalysisRecord - schema ai]
    end
    subgraph PROVIDERS[Providers]
        STUB[StubProvider - always available]
        REAL[Real Provider(s) - OD-01, not configured by default]
    end
    DONSVC[Donation Service - future spec]
    PG[(PostgreSQL schema ai)]
    SUPA[Supabase Auth - JWKS]

    Web --> AUTHN --> PUB
    PUB --> DOM
    DOM --> CHAIN --> STUB
    CHAIN --> REAL
    DOM -. validates Image_Reference .-> DONSVC
    DOM --> REPO --> PG
    PUB -. verify user token itself .-> SUPA
```

The AI_Service re-validates the user token itself (`SEC-001`), consistent with `security.md`'s "each service validates the user token itself" and PL-003's precedent, even though it is a Python service and cannot import the Node `libs/backend/common` JWKS verifier. PL-005 implements its own minimal JWKS client (OD-08) against the same Supabase project. Until the Donation service exists, every Image_Reference the AI_Service receives is unverifiable by construction (no issuer to check against) and is rejected with `IMAGE_REFERENCE_INVALID`; PL-005's own tests use an `InMemoryImageReferenceValidator` test double that simulates a Donation-service-issued reference so the validation logic itself is fully exercised ahead of that service's existence.

### Component responsibilities

| Component | Responsibility |
|---|---|
| Public router (`app/api/ai.py`, new) | The six routes of the API route inventory: four Analysis_Operations, confirmation, history |
| AuthN (`app/core/auth.py`, new) | Re-validates the Supabase user token (JWKS fetch/cache/verify), extracts `sub` and membership claims the Gateway forwards (trusted headers, PL-002 pattern) or re-derives via a Donor-Organization membership check (OD-06 decides exact mechanism) |
| Application layer (`app/services/analysis_orchestrator.py`, new) | One use case per Analysis_Operation: validates input, resolves Image_Reference, applies the quota gate and the injection guard, calls the `ProviderChain`, writes the `AiAnalysisRecord`, shapes the response |
| `ProviderChain` (`app/providers/chain.py`, new) | Tries configured Providers in order; applies `call_with_timeout` per Provider; bounded retry with backoff on retriable failures; advances immediately on non-retriable failures; falls back to the stable `no_suggestion`/`AI_PROVIDER_UNAVAILABLE` outcome when the chain is exhausted |
| `AiProvider` implementations (`app/providers/*.py`) | `StubProvider` (existing, extended with the new operation methods, always returns `no_suggestion`); real Provider(s) added under OD-01, each wrapping one SDK call behind the same interface |
| Image reference validator (`app/services/image_reference.py`, new) | Validates an inbound `Image_Reference` (signature, expiry, organization binding) against the Donation-service contract defined below; fetches bytes server-side; discards them after the call |
| Quota gate (`app/services/quota.py`, new) | Per-Donor-Organization, per-operation, per-window counting; `POLICY_NOT_CONFIGURED` when unset; `AI_QUOTA_EXCEEDED` when exceeded |
| Injection guard (`app/services/injection_guard.py`, new) | Builds every Provider call with system instructions and donor content in separate, non-concatenated fields; bounds input length/size before any Provider call |
| Repository (`app/infrastructure/analysis_repository.py`, new) | Appends `AiAnalysisRecord` and `Confirmation` rows in schema `ai`; tenant-scoped reads |
| Idempotency store (`app/infrastructure/idempotency.py`, new) | `(callerId, Idempotency-Key)` keyed replay, mirroring PL-003's pattern in Python |
| Observability (`app/observability/*.py`, existing + extended) | Structured JSON logs through the existing allow-listed-field formatter; `/ready` extended with non-critical Provider and database checks |

### Project structure (delta within `services/ai-intelligence-service/app`)

```
app/
  api/
    operations.py            # existing: /health, /ready, /metrics (unchanged)
    ai.py                     # new: /api/v1/ai/** routes
  core/
    config.py                 # extended: provider chain config, quota config, JWKS config, idempotency window
    correlation.py             # existing, unchanged
    errors.py                  # extended: new AppError factories for FS-004 to FS-016
    middleware.py               # existing, unchanged
    auth.py                       # new: JWKS verification, membership check
  providers/
    base.py                        # extended: new abstract methods for the 4 operations
    stub.py                          # extended: implements the new methods, always no_suggestion
    chain.py                          # new: ProviderChain (ordering, timeout, retry, fallback)
    factory.py                         # extended: builds a ProviderChain per operation from config
  schemas/
    suggestion.py                       # extended: new response/request models per operation, all extra="forbid"
    analysis.py                          # new: AiAnalysisRecord read/write DTOs, Confirmation DTOs
  services/
    readiness.py                          # existing, unchanged
    analysis_orchestrator.py               # new: one use case per Analysis_Operation
    image_reference.py                      # new: Image_Reference validation and fetch
    quota.py                                 # new: quota gate
    injection_guard.py                        # new: instruction/content separation, size bounds
  infrastructure/
    db.py                                      # new: PostgreSQL connection (schema ai, role ai_rt)
    analysis_repository.py                      # new: AiAnalysisRecord/Confirmation persistence
    idempotency.py                               # new: idempotency store
  observability/
    logging.py                                    # existing, unchanged
    metrics.py                                      # existing, unchanged
  main.py                                           # extended: wires new routers, config, repository, provider factory
```

No change to the existing `/health`, `/ready`, `/metrics` response shapes beyond `/ready` gaining non-critical checks (NFR-009). The domain-level orchestration logic (quota decision, provider chain ordering, injection-safety construction) has no FastAPI or SQL import, consistent with `coding-standards.md`'s "domain layer has no framework or ORM imports" applied to this service's application layer (NFR-002).

### Dependency map

`ai-intelligence-service` stays tagged `scope:ai-intelligence`, depending on no other service's code (DO-004). This spec installs no new PyPI package until OD-02 and OD-08 are approved: the real-Provider SDK (OD-01/OD-02) and the JWKS/JWT verification library (OD-08). Until then, the `AI_PROVIDER` setting stays restricted to `"stub"` as the skeleton already enforces, and `SEC-001`'s own-token-verification is implemented against a documented interface with a test double (`InMemoryAuthVerifier`) so the application logic is complete and tested ahead of the dependency approval.

## Components and Interfaces

### Provider abstraction (extended)

```python
class AiProvider(ABC):
    name: str

    @abstractmethod
    async def suggest_listing(self, request: SuggestionRequest) -> ListingSuggestion: ...

    @abstractmethod
    async def analyze_food_image(self, request: ImageAnalysisRequest) -> ListingSuggestion: ...

    @abstractmethod
    async def suggest_name_category(self, request: NameCategoryRequest) -> ListingSuggestion: ...

    @abstractmethod
    async def generate_description(self, request: DescriptionRequest) -> DescriptionSuggestion: ...

    @abstractmethod
    async def is_ready(self) -> bool: ...
```

`suggest_listing` (existing) becomes the `STRUCTURED_LISTING_SUGGESTION` operation's provider method; the other three are new. `StubProvider` implements all four, every one returning the appropriate `no_suggestion`/empty shape, exactly like the existing `suggest_listing` stub.

### Provider chain (new)

```python
@dataclass(frozen=True)
class ProviderAttempt:
    provider_name: str
    outcome: Literal["success", "timeout", "retriable_error", "non_retriable_error"]

@dataclass(frozen=True)
class ChainResult:
    suggestion: ListingSuggestion | DescriptionSuggestion
    model_metadata: ModelMetadata          # which provider/model actually produced it
    attempts: tuple[ProviderAttempt, ...]  # for AiAnalysisRecord.providerAttempts

class ChainExhausted(ProviderError):
    code = "AI_PROVIDER_UNAVAILABLE"

async def run_chain(
    providers: Sequence[AiProvider],
    call: Callable[[AiProvider], Awaitable[ListingSuggestion | DescriptionSuggestion]],
    *,
    timeout_ms: int,
    max_attempts_per_provider: int,
    backoff: BackoffPolicy,
) -> ChainResult:
    """Try each provider in order. Retry a provider up to max_attempts_per_provider times
    on a retriable outcome (timeout, connection failure, provider-reported rate limit).
    Advance immediately to the next provider on a non-retriable outcome (auth failure,
    malformed-request rejection, content-policy refusal). Raise ChainExhausted only after
    every provider has been tried to its retry limit."""
```

`run_chain` is pure with respect to I/O: the `call` callback is the only place a real network call happens, so a property test can substitute a fake `call` that returns a scripted sequence of outcomes without any network or asyncio-timeout flakiness (consistent with the existing `SlowProvider`/`BrokenProvider` test pattern in `test_provider_and_schemas.py`, generalized). `run_chain` never raises the Provider's own exception type or includes its message; every exit is `ChainResult` or `ChainExhausted`/`ProviderTimeoutError` carrying only the stable code (FR-025).

### Image reference validation (new)

```python
class ImageReferenceClaims(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference_id: str          # opaque; this is the only field persisted to AiAnalysisRecord
    donation_draft_id: str
    organization_id: str
    issued_at: datetime
    expires_at: datetime
    issuer: Literal["donation-service"]

class ImageReferencePort(Protocol):
    async def validate(self, raw_reference: str, caller_organization_id: str) -> ImageReferenceClaims: ...
    async def fetch_bytes(self, claims: ImageReferenceClaims) -> bytes: ...
```

`validate` checks (FR-041, FR-042): the reference is well-formed and its signature/claims verify against the Donation-service's published signing mechanism (contract below); `expires_at` has not passed; `organization_id` equals the caller's own `TenantScope`. A failure at any of these raises `ImageReferenceInvalid` (`IMAGE_REFERENCE_INVALID`, 422) before `fetch_bytes` is ever called, so no Provider call and no byte fetch happens for an invalid reference (FR-042). `fetch_bytes` returns bytes that the orchestrator passes directly to a Provider call and discards immediately after; nothing between `validate` and the end of the request handler persists the bytes (FR-043, PRV-002). Two implementations: `InMemoryImageReferenceValidator` (test double, used by every automated test, including PL-005's own CI) and `HttpDonationServiceImageReferenceValidator` (real, calls the Donation service's `/internal/v1` validation endpoint once that service exists; not implemented in PL-005, since the Donation service does not exist yet — this adapter is a documented extension point, not shipped code, per OD-10).

**Donation-service contract PL-005 expects** (documented here because the Donation service's own spec has not yet defined it; this is the input to that spec's own `/internal/v1` design, not a PL-005 implementation):

| Field | Meaning |
|---|---|
| `referenceId` | Opaque identifier correlating back to the Donation service's own image record. The only field the AI_Service persists. |
| `signature` or short-lived token | Proves the reference was issued by the Donation service and has not been tampered with. |
| `organizationId` | The Donor_Organization the image belongs to; the AI_Service checks this equals the caller's own `TenantScope`. |
| `donationDraftId` | The draft the image is attached to; not persisted beyond correlation, carried so a future audit can trace which draft a suggestion was for. |
| `expiresAt` | A short TTL (minutes, not hours), consistent with `security.md`'s signed-URL pattern elsewhere in the system. |

### Quota gate (new)

```python
@dataclass(frozen=True)
class QuotaPolicy:
    operation: str
    max_calls: int
    window_seconds: int

class QuotaPort(Protocol):
    async def check_and_increment(self, organization_id: str, operation: str) -> QuotaDecision: ...

@dataclass(frozen=True)
class QuotaDecision:
    allowed: bool
    retry_after_seconds: int | None
```

`check_and_increment` is the only quota decision point (FR-053: it never reads a Gateway-supplied counter or header). When no `QuotaPolicy` is configured for an operation, the orchestrator short-circuits to `POLICY_NOT_CONFIGURED` before calling this port at all (FR-052), so an unconfigured quota is indistinguishable, from the caller's perspective, from "the feature doesn't exist yet," not "unlimited." The reference implementation is an in-process fixed-window counter keyed by `(organizationId, operation, windowStart)`; because there is one AI_Service instance planned in PL-000's Docker Compose topology and no stated requirement for multi-instance quota consistency in this phase, an in-memory counter is acceptable for Phase 1 (flagged as a risk below if the service is horizontally scaled later).

### Injection guard (new)

```python
@dataclass(frozen=True)
class ProviderCallPlan:
    system_instructions: str     # fixed, from code/config, never donor-supplied
    donor_content: DonorContent  # structured, always passed in the provider's "user content" channel

def build_call_plan(operation: AnalysisOperation, donor_input: DonorInput) -> ProviderCallPlan:
    """Bounds donor_input length/size (FR-063) and returns a plan whose system_instructions
    field never contains donor_input, and whose donor_content is passed to the Provider SDK's
    own user/content parameter, never concatenated into a single instruction string."""
```

Every `AiProvider` implementation receives a `ProviderCallPlan`, not a free-form prompt string, so a Provider implementation cannot accidentally interpolate donor content into the instruction channel even if the underlying SDK's string-prompt API would allow it (FR-060). `build_call_plan` rejects oversized `donor_input` with `VALIDATION_FAILED` before constructing a plan at all (FR-063), so the Provider is never invoked with an over-limit payload. The guard does not attempt to detect or strip injection phrases from `donor_content` (that would be a losing pattern-matching game); instead it relies on the structural separation and on FR-006's schema-level forbidden-field enforcement so that even if a Provider's output echoes or acts strangely on injected text, the output can only land in a `name`, `categoryHint` or `description` string field, never in a system-level or configuration-shaped field, and is simply re-labelled by the caller as untrusted suggestion text (FR-062).

### AiAnalysisRecord (application view; table definition in Data Models)

```python
class AiAnalysisRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")
    analysis_id: str
    organization_id: str
    requested_by_user_id: str
    operation: Literal[
        "IMAGE_FOOD_ANALYSIS", "NAME_CATEGORY_SUGGESTION",
        "DESCRIPTION_GENERATION", "STRUCTURED_LISTING_SUGGESTION",
    ]
    image_reference_id: str | None       # opaque id only, never the raw reference or URL
    model_metadata: ModelMetadata
    usage_metadata: UsageMetadata | None  # absent, never fabricated, when the provider reports none
    outcome: Literal["suggested", "uncertain", "provider_unavailable"]
    suggestion: ListingSuggestion | DescriptionSuggestion | None
    confidence: float
    uncertainty: Uncertainty
    created_at: datetime
    confirmation: Confirmation | None

class Confirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["accepted", "edited_then_accepted", "rejected"]
    edited_fields: tuple[str, ...]   # field names only, never the edited values (PRV-001 adjacent: no need to store donor-entered text twice)
    confirmed_by_user_id: str
    confirmed_at: datetime
```

### Authentication and authorization

Order of checks on every `/api/v1/ai/**` request:

1. Correlation ID resolved (existing `RequestContextMiddleware`, unchanged).
2. User token verified: signature, issuer, audience, `sub` non-empty, `role == "authenticated"` (SEC-001), using the AI_Service's own JWKS client (OD-08) against the same Supabase project PL-002 verifies against. Failure: `UNAUTHENTICATED` / `TOKEN_EXPIRED`.
3. Caller's Donor_Organization membership and role (`DONOR_ADMIN`/`DONOR_STAFF`) checked. Since the AI_Service does not own membership data (DO-004) and the Organization Service (PL-003) is the owner, the AI_Service accepts a Gateway-forwarded, PL-002-pattern trusted membership claim for the request's named organization and independently re-validates it is present and well-formed before trusting it, consistent with `security.md`'s "UI hiding is not authorization" and "authorization comes from the authenticated context" (SEC-002). Exact header/claim shape is OD-06/OD-08's implementation detail; the requirement (SEC-002) does not change regardless of the chosen mechanism.
4. Resource ownership: every `TenantScope`-bearing repository method (AiAnalysisRecord read, confirmation write) takes the caller's own `organization_id` as a mandatory argument, mirroring PL-003's `TenantScope` pattern, so a record id from another organization is simply not found (SEC-003).
5. Quota gate (FR-050 to FR-053), then Image_Reference validation for image-based operations (FR-040 to FR-042), then the Provider chain.

| Capability | DONOR_ADMIN / DONOR_STAFF (own org) | PLATFORM_ADMIN | Other authenticated |
|---|---|---|---|
| Request an Analysis_Operation | yes | no | no |
| Confirm/reject a suggestion | yes (own org's record) | no | no |
| Read own org's AiAnalysisRecord history | yes | yes (any org, audit) | no |

OD-06 governs whether `DONOR_STAFF` is narrower than `DONOR_ADMIN`; this design treats them identically per A-02 until decided.

## Data Models

### PostgreSQL schema `ai` (new; the PL-000 skeleton leaves schema `ai` empty)

```sql
-- database/ai/bootstrap.sql already creates schema ai, roles ai_rt/ai_mig (unchanged by this spec).
-- Prisma does not apply here (Python service); migrations are plain SQL, versioned under
-- services/ai-intelligence-service/migrations/, applied by ai_mig, matching the "explicit tested SQL"
-- allowance in tech.md for non-Prisma services (the blueprint's Prisma requirement is Node-specific).

CREATE TABLE ai.ai_analysis_record (
    analysis_id            uuid PRIMARY KEY,
    organization_id        uuid NOT NULL,
    requested_by_user_id   uuid NOT NULL,
    operation              text NOT NULL CHECK (operation IN (
        'IMAGE_FOOD_ANALYSIS', 'NAME_CATEGORY_SUGGESTION',
        'DESCRIPTION_GENERATION', 'STRUCTURED_LISTING_SUGGESTION')),
    image_reference_id     text NULL,          -- opaque id only; never a URL or signature
    provider_name          text NOT NULL,
    model_identifier        text NOT NULL,
    model_version            text NOT NULL,
    usage_metadata             jsonb NULL,       -- absent (NULL), never fabricated
    outcome                      text NOT NULL CHECK (outcome IN ('suggested', 'uncertain', 'provider_unavailable')),
    suggestion_payload             jsonb NULL,    -- the ListingSuggestion/DescriptionSuggestion, schema-validated before write
    confidence                      double precision NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
    uncertainty                       text NOT NULL CHECK (uncertainty IN
        ('none', 'low_confidence', 'unknown_item', 'no_suggestion', 'provider_unavailable')),
    idempotency_key                    text NULL,
    correlation_id                      text NOT NULL,
    created_at                           timestamptz NOT NULL DEFAULT now()
);
-- Idempotency replay lookup; NULL keys never collide (partial index).
CREATE UNIQUE INDEX ai_analysis_record_idem_uq
    ON ai.ai_analysis_record (organization_id, requested_by_user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
CREATE INDEX ai_analysis_record_org_created_idx
    ON ai.ai_analysis_record (organization_id, created_at DESC);

CREATE TABLE ai.analysis_confirmation (
    analysis_id          uuid PRIMARY KEY REFERENCES ai.ai_analysis_record (analysis_id),
    decision              text NOT NULL CHECK (decision IN ('accepted', 'edited_then_accepted', 'rejected')),
    edited_fields           text[] NOT NULL DEFAULT '{}',  -- field names only, never values
    confirmed_by_user_id      uuid NOT NULL,
    confirmed_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai.quota_counter (
    organization_id      uuid NOT NULL,
    operation              text NOT NULL,
    window_start             timestamptz NOT NULL,
    call_count                 integer NOT NULL DEFAULT 0,
    PRIMARY KEY (organization_id, operation, window_start)
);
```

`ai.ai_analysis_record` and `ai.analysis_confirmation` are append-only from the application's perspective (FR-071): the application layer never issues an `UPDATE` or `DELETE` against either, and `ai_rt` is granted only `INSERT`/`SELECT` on both (SEC-008), using the same `pl_admin.enforce_audit_append_only()` mechanism `database/README.md` documents, extended to these two tables alongside the existing `audit_event` pattern. `ai.quota_counter` is mutable by design (it is a counter, not a record of what happened) and keeps the default `ai_rt` DML privileges.

### Response models (extend `app/schemas/suggestion.py`, new `app/schemas/analysis.py`)

```python
class ModelMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: str = Field(min_length=1, max_length=40)
    model: str = Field(min_length=1, max_length=80)
    model_version: str = Field(min_length=1, max_length=40)

class UsageMetadata(BaseModel):
    model_config = ConfigDict(extra="forbid")
    input_units: int = Field(ge=0)
    output_units: int = Field(ge=0)
    estimated_cost: float = Field(ge=0)
    cost_currency: str = Field(min_length=3, max_length=3)  # ISO 4217, e.g. "USD" or "INR"

class DescriptionSuggestion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    description: str = Field(min_length=0, max_length=1000)
    confidence: float = Field(ge=0.0, le=1.0)
    uncertainty: Uncertainty
    is_suggestion_only: Literal[True] = True

class StructuredListingSuggestion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name_suggestion: SuggestedItem | None
    description_suggestion: DescriptionSuggestion | None
    overall_confidence: float = Field(ge=0.0, le=1.0)
    uncertainty: Uncertainty
    provider: str = Field(min_length=1, max_length=40)
    is_suggestion_only: Literal[True] = True

class AnalysisResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    analysis_id: str
    model_metadata: ModelMetadata
    usage_metadata: UsageMetadata | None
    result: ListingSuggestion | DescriptionSuggestion | StructuredListingSuggestion
```

Every model above is `extra="forbid"` and every field is one this design, the requirements and `security.md` can account for; none is named or documented as a safety, expiry, temperature, quantity, contamination, allergen-absence or eligibility claim (FR-006). The automated field-name scan (Testing Strategy) runs against this exact set of classes on every CI run, so a future addition that violates the rule fails CI immediately rather than at review time.

### Policy configuration (fails closed when unset)

```python
class AiPolicyConfig(BaseModel):
    model_config = ConfigDict(frozen=True)
    provider_chains: dict[AnalysisOperation, tuple[str, ...]] | None = None   # OD-01
    per_provider_timeout_ms: dict[str, int] | None = None                      # OD-04
    max_attempts_per_provider: int | None = None                                # OD-04
    quota_policies: dict[AnalysisOperation, QuotaPolicy] | None = None            # OD-03
    low_confidence_threshold: float | None = None                                 # OD-05-adjacent, per-operation
    idempotency_window_seconds: int | None = None                                  # OD-07
    max_donor_text_length: int = 4000       # engineering default, A-08-equivalent (OD-12 may adjust)
    max_image_bytes: int = 8_388_608         # 8 MiB engineering default (OD-12 may adjust)
```

Every field with no engineering-default comment above is `None` by default and stays `None` until the Product Owner supplies it; the orchestrator checks for `None` before touching the quota gate, provider chain or threshold logic for the affected operation, and returns `POLICY_NOT_CONFIGURED` immediately (AC-015). `max_donor_text_length` and `max_image_bytes` are engineering/technical limits under `business-rules.md`'s allowance ("Technical limits ... are engineering values that may change without a Product Owner decision"), not policy values subject to `POLICY_NOT_CONFIGURED`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Response schemas never carry a forbidden claim and always mark suggestions as suggestions

For any instance constructible from any response model this service defines (`ListingSuggestion`, `SuggestedItem`, `DescriptionSuggestion`, `StructuredListingSuggestion`, `AnalysisResponse`), the set of field names SHALL contain none matching a food-safety, expiry, freshness, shelf-life, temperature, quantity, contamination or allergen-absence pattern, and every model that carries an `is_suggestion_only` field SHALL have that field fixed to `True`, rejecting any attempt to construct it as `False` or omit it.

**Validates: Requirements FR-005, FR-006, FR-007, AC-002**

### Property 2: Confidence is always in [0, 1] and construction outside that range always fails

For any float value, constructing a `SuggestedItem`, `ListingSuggestion`, `DescriptionSuggestion` or `AnalysisResponse` with that value as a confidence field SHALL succeed if and only if the value lies in the closed interval `[0, 1]`.

**Validates: Requirements FR-010, AC-001**

### Property 3: The provider chain returns the first success in order, and model metadata names the provider that actually produced it

For any configured ordered list of Providers and any sequence of per-Provider outcomes (success, timeout, retriable failure, non-retriable failure) assigned to them, the chain SHALL return the result of the first Provider in order that eventually succeeds (after its configured retries), the returned `ModelMetadata.provider` SHALL equal that Provider's name, and when every Provider in the chain fails, the chain SHALL raise the stable `AI_PROVIDER_UNAVAILABLE` or `AI_PROVIDER_TIMEOUT` outcome with no partial or fabricated result.

**Validates: Requirements FR-021, FR-026, FR-030, FR-031, AC-004**

### Property 4: Retry and advancement follow the retriable/non-retriable classification

For any Provider and any sequence of outcomes it produces across attempts, the chain SHALL retry that Provider up to the configured maximum attempts only when an outcome is classified retriable (timeout, connection failure, provider-reported rate limit), SHALL advance to the next Provider immediately without retrying on the first non-retriable outcome (authentication failure, malformed-request rejection, content-policy refusal), and the total number of calls made to that Provider SHALL never exceed the configured maximum attempts.

**Validates: Requirements FR-022, FR-023, FR-024, AC-004**

### Property 5: Provider failures never leak raw error content

For any Provider failure whose underlying error message contains arbitrary content (including email-like or secret-like substrings), the stable error raised to the caller, every log line emitted while handling that failure, and the written `AiAnalysisRecord` SHALL contain none of that underlying message's content, only the stable code `AI_PROVIDER_UNAVAILABLE` or `AI_PROVIDER_TIMEOUT`.

**Validates: Requirements FR-025, AC-005**

### Property 6: Usage metadata is a faithful passthrough, never fabricated

For any completed Provider call that reports usage figures, the written `AiAnalysisRecord`'s `usage_metadata` SHALL equal exactly those figures; for any completed Provider call that reports no usage figures, `usage_metadata` SHALL be absent (`None`), never an estimated or default value.

**Validates: Requirements FR-032, FR-033**

### Property 7: Image_Reference validation is exactly the declared rule, and no byte fetch or Provider call happens for an invalid reference

For any Image_Reference claim set (valid, wrong-organization, expired, malformed, or unverifiable-because-unknown-issuer) and any caller organization, validation SHALL succeed if and only if the reference is well-formed, unexpired, and its `organization_id` equals the caller's own organization; for every invalid case, the request SHALL be rejected with `IMAGE_REFERENCE_INVALID` and SHALL result in zero byte fetches and zero Provider calls.

**Validates: Requirements FR-040, FR-041, FR-042, FR-090, AC-006**

### Property 8: No image byte, signed reference, or raw provider text is ever persisted, logged or returned after the originating request

For any image byte content and any Image_Reference used to fetch it, and for any Provider raw error text, no `AiAnalysisRecord` row, no later read response of that record, and no log line emitted by the service SHALL contain those bytes, that reference's raw signed form, or that raw error text; only the opaque reference identifier, stable codes, and allow-listed structured fields SHALL appear.

**Validates: Requirements FR-043, FR-044, FR-075, PRV-002, PRV-003, PRV-004, NFR-004, AC-007**

### Property 9: Quota enforcement matches the configured limit exactly, and an unconfigured quota always fails closed

For any configured quota of `N` calls per window for an operation, any sequence of calls from one Donor_Organization within a single window SHALL have exactly the first `N` succeed past the quota gate and every call after the `N`th rejected with `AI_QUOTA_EXCEEDED` and zero Provider calls; for any operation with no configured quota, every call for that operation SHALL be rejected with `POLICY_NOT_CONFIGURED` regardless of call count.

**Validates: Requirements FR-050, FR-051, FR-052, FR-053, AC-008, AC-015**

### Property 10: Donor-supplied content never alters the service's own configured behavior or appears as configuration in a response

For any donor-supplied text containing an instruction-like phrase directed at the service (for example, text asking to ignore prior instructions, reveal configuration, or change timeout/retry/quota behavior), the request's effective timeout, retry count, Provider_Chain order and quota decision SHALL be identical to an equivalent request with ordinary food-description text, and the response SHALL contain no configuration value, secret, or system-instruction text, the injected phrase appearing, if at all, only as inert content inside a suggestion's `name`, `categoryHint` or `description` field.

**Validates: Requirements FR-060, FR-061, FR-062, AC-009**

### Property 11: Oversized input is rejected before any Provider call

For any donor-supplied text length or referenced image size, the request SHALL be forwarded to a Provider if and only if the text length is within the configured maximum length and the image size is within the configured maximum size; for every value outside those bounds, the request SHALL be rejected with `VALIDATION_FAILED` and SHALL result in zero Provider calls.

**Validates: Requirements FR-063, FS-016**

### Property 12: Exactly one AiAnalysisRecord per completed operation, with idempotent replay writing none extra

For any sequence of Analysis_Operation invocations, each with a caller, an `Idempotency-Key` and a payload, the number of `AiAnalysisRecord` rows written SHALL equal the number of distinct `(caller, key, payload-hash)` triples, so that repeating the same `(caller, key, payload)` any number of times within the idempotency window SHALL write exactly one row and make exactly one Provider call, while a different payload under the same key SHALL be rejected with `IDEMPOTENCY_KEY_REUSED` and write nothing.

**Validates: Requirements FR-070, API-006, API-007, AC-010**

### Property 13: Donor confirmation is recorded exactly once per analysis and never inferred

For any `AiAnalysisRecord`, the first confirmation action (accept, edit-then-accept, or reject) received for it SHALL be recorded and linked to it; any subsequent confirmation action received for the same record, regardless of its decision, SHALL be rejected with `CONFIRMATION_ALREADY_RECORDED`; and no `AiAnalysisRecord` SHALL ever acquire a `Confirmation` through any code path other than this explicit action.

**Validates: Requirements FR-072, FR-073, FS-015, AC-011**

### Property 14: AiAnalysisRecord reads are isolated by organization

For any two distinct Donor_Organizations A and B and any `AiAnalysisRecord` owned by B, a caller whose only membership is in A requesting that record directly or through the history list endpoint SHALL receive `NOT_FOUND` for the direct read and SHALL never see that record in the list response, regardless of the record's identifier being supplied correctly.

**Validates: Requirements FR-074, SEC-003, AC-012**

### Property 15: Every suggestion- or record-bearing response sets `Cache-Control: no-store`

For any successful response from any Analysis_Operation endpoint, the confirmation endpoint, or the history read endpoints, the response SHALL carry `Cache-Control: no-store`.

**Validates: Requirements SEC-006**

### Reflection on property coverage

Properties were checked for redundancy before being finalized. The "unknown item" and "no provider configured" scenarios (prework 1.4) do not get their own property: they are two of the finite outcome branches Property 3 already covers exhaustively (every Provider in the chain fails, or the chain is empty, both collapse to the same `ChainExhausted` path), so a dedicated property would duplicate Property 3's generator over a subset of its own input space. Model-metadata attribution (prework 1.8) folded into Property 3 rather than standing alone, since "which provider succeeded" is a direct output of the same chain-ordering behavior Property 3 already asserts about; splitting it would mean generating the exact same Provider-outcome sequences twice. The read-path leakage check (prework 1.19) folded into Property 8 together with the write-path check (1.11) and the logging check (1.25), because all three assert the identical invariant — "raw bytes, raw signed references and raw provider text never survive past the request that produced them" — over different observation points (a database row, a later HTTP read, a log line) of the same underlying rule; testing them as three properties would re-run the same byte/URL/text generators three times for no additional confidence. FR-090 (prework 1.21) folded into Property 7 as one more case in that property's already-finite set of invalid-reference shapes ("unverifiable because the issuer is unknown" is simply another way a reference fails validation), rather than a distinct behavior. Properties 1.13 (quota data source), 1.16's database-role half (append-only enforcement), 1.20 (manual fallback) and 1.24 (wall-clock budget arithmetic) are not properties: 1.13 and 1.16's DB half are infrastructure/configuration assertions better suited to a single integration test against the real database role (parallel to PL-003's treatment of its own `SEC-009`/`SEC-010`), 1.20 cannot be exercised as a varying-input property because the Donation service it depends on does not exist yet, and 1.24 is a timing-budget arithmetic check best done with a fake clock in a small number of unit tests rather than 100+ real-timed iterations.

## Error Handling

### Failure modes

| Failure | Behavior |
|---|---|
| Missing, malformed or wrong-role token | `UNAUTHENTICATED` (401) (FS-001) |
| Expired token | `TOKEN_EXPIRED` (401) (FS-002) |
| Caller lacks `DONOR_ADMIN`/`DONOR_STAFF` membership in the named organization | `FORBIDDEN` (403) (FS-003) |
| Resource (Image_Reference, analysis, organization) belongs to another tenant | `NOT_FOUND` (404) (FS-004, Property 7, Property 14) |
| Invalid request body or query | `VALIDATION_FAILED` (400) (FS-005) |
| Analysis `POST` without `Idempotency-Key` | `IDEMPOTENCY_KEY_REQUIRED` (400) (FS-006) |
| `Idempotency-Key` reused with a different payload | `IDEMPOTENCY_KEY_REUSED` (422) (FS-007, Property 12) |
| Image_Reference malformed, expired, wrong organization or unverifiable | `IMAGE_REFERENCE_INVALID` (422) (FS-008, Property 7) |
| Donor_Organization quota exceeded | `AI_QUOTA_EXCEEDED` (429) with `Retry-After` (FS-009, Property 9) |
| Quota, Provider_Chain or threshold not configured for the operation | `POLICY_NOT_CONFIGURED` (503) (FS-010, Property 9) |
| Every configured Provider timed out | `AI_PROVIDER_TIMEOUT` (503) (FS-011, Property 3) |
| Every configured Provider failed for another reason | `AI_PROVIDER_UNAVAILABLE` (503) (FS-012, Property 3, Property 5) |
| Database unavailable while writing an AiAnalysisRecord | `UPSTREAM_UNAVAILABLE` (503) (FS-013) |
| Confirmation for an analysis the caller's organization does not own | `NOT_FOUND` (404) (FS-014, Property 14) |
| Confirmation submitted twice for the same analysis | `CONFIRMATION_ALREADY_RECORDED` (409) (FS-015, Property 13) |
| Oversized donor text or referenced image | `VALIDATION_FAILED` (400) (FS-016, Property 11) |
| Gateway `sensitive`-class rate limit exceeded (handled upstream) | `RATE_LIMITED` (429) (FS-017) |

### Risks

- **The Donation service does not exist yet.** Every design decision about Image_Reference validation (FR-040 to FR-044, FR-090) is written against a documented contract this spec expects, not against a running implementation. When the Donation service's own spec lands, its actual issuance mechanism must be checked against this contract, and a mismatch is a change request against this spec (mirroring PL-003's treatment of PL-002's not-yet-complete pieces), not a silent reinterpretation here.
- **The AI_Service must re-implement JWKS verification in Python** because `libs/backend/common`'s `AuthProvider` is a TypeScript module this service cannot import (OD-08). Until a library is approved, `SEC-001` is implemented against an `AuthVerifierPort` interface with an in-memory test double, exactly as PL-003 does for PL-002's not-yet-real `ServiceIdentityVerifier`.
- **No real Provider is selected (OD-01).** Every Analysis_Operation presently has only the `stub` Provider available, so FR-001 to FR-004 are fully implementable and testable, but every real-world suggestion is `no_suggestion`/`AI_PROVIDER_UNAVAILABLE` until a Provider is approved, configured and added to a Provider_Chain. This is intended fail-closed behavior, not a gap in this design.
- **In-memory quota counters do not survive a restart or scale past one instance** (component responsibilities, Quota gate). Acceptable for the single-instance Phase 1 Compose topology; flagged for revisit if the service is ever run with more than one replica, at which point the counter needs to move to Redis or PostgreSQL (`tech.md` already lists Redis as the cache/rate-limit baseline, so that is the natural next step, not decided here).
- **Pydantic strict schemas are necessary but not sufficient against prompt injection.** FR-006's schema enforcement stops a forbidden *field* from appearing, and the injection guard's structural separation (FR-060) stops donor content from reaching the instruction channel, but neither mechanism inspects the semantic content of a `description` or `name` string for a clever claim phrased as ordinary suggestion text (for example, a Provider echoing "this looks fresh" inside a description field, which is technically just text, not a forbidden *field*). The donor-review-and-confirm step (FR-073, Donor_Confirmation) is the designed backstop: no suggestion reaches a donation without a human reading it first.

## Testing Strategy

### Unit tests (pure application logic, no I/O)

- `run_chain` ordering, retry classification and exhaustion: scripted outcome sequences via a fake `call` callback (no real asyncio timeout), extending the existing `SlowProvider`/`BrokenProvider` pattern.
- `build_call_plan`: system instructions never contain donor input; oversized input rejected before a plan is built.
- Quota gate: fixed-window counting arithmetic with a fake clock (window boundaries, exact-at-limit behavior).
- Wall-clock budget arithmetic (NFR-010): sum of configured per-Provider timeouts and retries never exceeds the configured maximum, checked with representative configurations, not timed execution.
- Response-model field-name scan: every response model's field set contains no forbidden-pattern name (extends the skeleton's existing `test_suggestion_models_have_no_safety_expiry_temperature_or_quantity_fields`).
- Idempotency payload-hash comparison: identical payload, differently-ordered-but-equivalent JSON, and a changed field.

### Integration tests (real PostgreSQL container, per `testing.md`)

- `ai_rt` cannot run DDL, cannot read another service's schema, cannot `UPDATE`/`DELETE` `ai_analysis_record` or `analysis_confirmation`. `ai_mig` cannot read another service's schema.
- Unique idempotency index: two concurrent identical requests with the same `(organizationId, userId, key)` write exactly one row.
- AiAnalysisRecord write-then-read round trip through the repository, including `usage_metadata` absent vs. present.

### Contract tests

- Runtime responses of every route in `openapi.yaml` validate against the OpenAPI schemas, extending the existing `test_openapi_sync.py` pattern.
- Every response model validates against the strict `extra="forbid"` schemas with no undocumented field.

### Concurrency tests (`testing.md` pattern, applied to this service's own concurrency-sensitive writes)

- Two simultaneous identical Analysis_Operation requests with the same `Idempotency-Key` (Property 12).
- Two simultaneous confirmation submissions for the same analysis (Property 13).
- Calls at exactly the quota boundary submitted concurrently (Property 9, boundary case).

### AI tests (mandatory, per `testing.md` "AI tests")

- Every response validates against its Pydantic schema, including `confidence` and `uncertainty` fields (Property 1, Property 2).
- Low-confidence and unknown-item cases return uncertainty, not a guess (Property 3's `no_suggestion`/`unknown_item` branches).
- Provider timeout or failure returns a stable error, and a parallel test confirms the Donation-service-facing contract (FR-080 to FR-082) names no AI_Service call as a precondition for manual listing creation — the actual end-to-end manual-fallback E2E test is owned jointly with the Donation service's own spec once that service exists, and is tracked here as a cross-spec dependency, not implemented in PL-005's own suite.
- AI output never contains a food-safety, expiry, temperature, quantity or allergen claim (Property 1, field-name scan).

### Python test layer (`testing.md` "Python: pytest for schemas, uncertainty and provider failures")

- `pytest` with `pytest-asyncio`, extending the existing `tests/test_provider_and_schemas.py`, `tests/test_operations.py` and `tests/test_correlation_and_errors.py` files rather than replacing them.
- `jsonschema`/`pyyaml` (already dev dependencies) validate `openapi.yaml` against runtime responses, consistent with the existing `test_openapi_sync.py`.

### Privacy tests (mandatory, per `testing.md`)

- No image byte, raw Image_Reference, or raw Provider error text appears in any AiAnalysisRecord row, read response, or log line (Property 8).
- Organization A cannot read Organization B's AiAnalysisRecord by direct id or through the list endpoint (Property 14).
- Every suggestion- or record-bearing response is `no-store` (Property 15).
- A log-capture test (mirroring the skeleton's existing `LogCapture` fixture in `tests/conftest.py`) scans every log line emitted across the whole suite for the `private-data-guard`-equivalent forbidden patterns, adapted to Python.

### Property-based tests

Each Correctness Property above is implemented as a single property-based test using `hypothesis` (the Python-ecosystem equivalent of the workspace's `fast-check`, since this is the one Python service; needs adding as a dev dependency under the existing `[project.optional-dependencies].dev` group — a test-only addition, not a runtime dependency, and does not need OD-02's Provider-SDK approval gate since it never calls a real Provider). Minimum 100 iterations (`@settings(max_examples=100)`) per test. Each test is tagged in a docstring or comment:

```python
# Feature: pl-005-ai-intelligence, Property 3: The provider chain returns the first success in order
```

Generators: random ordered Provider-name lists with a random per-provider outcome sequence (Properties 3, 4, 5); random float values spanning and surrounding `[0, 1]` (Property 2); random field-name strings checked against the forbidden-pattern regex (Property 1); random `(organizationId, operation, callCount)` tuples against a configured quota (Property 9); random donor-text strings built from a corpus of injection-style phrases mixed with ordinary food-description text (Property 10); random byte buffers and reference-claim mutations (wrong org, expired, malformed) (Property 7, Property 8); random JSON-like structures scanned for forbidden keys/values (Property 8, extending the private-data-guard pattern into Python). None of these calls a real database, a real Provider, or the network; application-layer properties run against in-memory repository, quota and Provider test doubles, keeping them fast and deterministic, consistent with the workspace's existing `fast-check`-based property tests in `apps/services/organization-service` and `apps/api-gateway`.

### Dual testing approach

Unit tests cover one example per boundary condition (a specific malformed reference, a specific oversized payload) and the straightforward non-concurrent happy path for each of the four Analysis_Operations. Property tests cover the full input space of each universally-quantified behavior (every Provider-outcome sequence, every confidence value, every quota count, a wide corpus of injection-style text). Concurrency and privacy tests are a distinct mandatory layer per `testing.md` and are not folded into the property-test count, since they assert about the system under a racing or adversarial condition rather than about a pure function's input/output relationship.

## Deployment considerations

No new deployable is introduced; `services/ai-intelligence-service` already has a `Dockerfile` and an `project.json` (`lint`, `typecheck`, `test`, `build`, `docker-build` targets) and is already part of the workspace's Nx graph, though the PL-000 skeleton notes it is "Not registered in Nx until task 13" (`README.md`) — this spec assumes that registration has landed by PL-005's start, and flags it as a dependency check in task 1 if it has not. PL-005 adds: a plain-SQL migration path under `services/ai-intelligence-service/migrations/` (new, since this is the one service without Prisma), applied by `ai_mig`; new environment variables (Provider_Chain config, Quota config, idempotency window, JWKS settings) added to `.env.example` as empty placeholders only, consistent with the existing `AI_PROVIDER`/`AI_API_KEY`/`AI_TIMEOUT_MS` placeholders already present; no change to the Dockerfile; no new deployable; no cloud resource, model API account or API key provisioned by this spec (`tech.md`, Out of scope).

## Service boundaries and database ownership

| Concern | Owner | Boundary rule |
|---|---|---|
| Credentials, sessions, access tokens | Supabase Auth | AI_Service never stores a password or refresh credential; it only verifies the bearer token's claims on each request (DO-004-equivalent, restated for this service since PL-005 has no `DO-004` numbered item of its own namespace collision — see `DO-001`). |
| Donor-organization membership and role | Organization Service (PL-003) | AI_Service does not store membership data; it trusts the Gateway-forwarded, re-validated claim for the request's organization (SEC-002) and never reads PL-003's schema directly (DO-004). |
| Donation truth: confirmed food name, category, quantity, images | Donation Service (future spec) | AI_Service never stores these; it only stores what it suggested (DO-003). |
| AiAnalysisRecord, Confirmation, quota counters | AI_Service, schema `ai` | Single writer (DO-001). No other service reads schema `ai` directly; if ever needed, through an API this spec would add under change control. |
| Image bytes | Donation Service (future spec), private Supabase Storage bucket | AI_Service never stores image bytes; it fetches them transiently through a validated Image_Reference and discards them (DO-003, PRV-002). |
| Eligibility, matching, reservation, dispatch decisions | Matching, Reservation, Fulfillment | AI_Service has no field, endpoint or internal call that influences these (FR-007). |

Database facts PL-005 relies on and must not change: schema `ai`, runtime role `ai_rt` (DML on schema `ai`, no DDL), migration role `ai_mig` (DDL on schema `ai` only), per `database/ai/bootstrap.sql` and the shared `database/README.md` mechanism (SEC-007). The append-only enforcement trigger already applied to every service's `audit_event` table is extended, by this spec's migration, to `ai.ai_analysis_record` and `ai.analysis_confirmation` (SEC-008), using the exact mechanism `database/README.md` documents ("Task 16 migrations need no extra step" — PL-005's migration is the equivalent step for this service, run by `ai_mig`, after which the admin-owned event trigger handles the privilege trim automatically).

## API contracts

The authoritative route inventory is in `requirements.md` (section "API requirements"). This section records the contract rules the OpenAPI file must encode.

- **Base path.** Public `/api/v1/ai/**`, the only prefix the Gateway is expected to route to this service (API-001; `pl-000-foundation/design.md`'s REST ownership table already lists `/api/v1/ai/analyze-food` as this service's example path, generalized here to the full route set).
- **Headers.** Request: `Authorization: Bearer`, `x-correlation-id` (generated when absent, per the existing `app/core/correlation.py`), `Idempotency-Key` (required on every Analysis_Operation `POST`), the Gateway-forwarded trusted organization/membership claim (exact header name OD-06/OD-08). Response: `x-correlation-id` always (existing middleware behavior, unchanged); `Cache-Control: no-store` on every response carrying a suggestion or record (SEC-006, Property 15).
- **Pagination.** Cursor pagination on `GET /api/v1/ai/analyses`, following section 18 of `docs/architecture/PL-001-PL-002-INTEGRATION-CONTRACT.md`, with `listDefaultLimit`/`listMaxLimit` as engineering-value defaults (consistent with PL-003's `A-08` treatment of the same kind of value).
- **Errors.** One Safe_Error_Envelope with the stable codes of FS-001 to FS-017. Validation details list field paths only, never submitted donor text (consistent with the existing `app/core/errors.py` `_safe_location` helper).
- **Response shapes.** Each Analysis_Operation has its own typed response model (`ListingSuggestion`, `DescriptionSuggestion`, `StructuredListingSuggestion`), never a single untyped "any suggestion" shape, so the forbidden-field guarantee (Property 1) is enforced per-operation.
- **Versioning.** New optional fields are additive within `v1`. Removing or renaming a field, or adding a new forbidden-pattern-adjacent field, requires a Product Owner decision and, if genuinely needed, a `v2`.

## Additional sequence diagrams

### Image food analysis, happy path

```mermaid
sequenceDiagram
    participant D as Donor
    participant GW as Gateway
    participant S as AI_Service
    participant DON as Donation_Service (future)
    participant P as Provider_Chain
    participant DB as PostgreSQL schema ai
    D->>GW: POST /api/v1/ai/analyze-food-image (Idempotency-Key, imageRef)
    GW->>S: forward with user token, correlation ID, org claim
    S->>S: verify token, membership, quota check
    S->>S: validate imageRef (signature, expiry, organization binding)
    S->>DON: (conceptually) imageRef was issued by Donation_Service
    S->>S: fetch bytes server-side
    S->>P: build call plan (system instructions separate from donor content), call chain
    P-->>S: ListingSuggestion + ModelMetadata + UsageMetadata (or exhausted outcome)
    S->>S: discard image bytes
    S->>DB: insert AiAnalysisRecord (no bytes, no raw reference, no raw provider text)
    S-->>D: 200 AnalysisResponse (no-store)
```

### Provider chain exhaustion and fallback

```mermaid
sequenceDiagram
    participant S as AI_Service orchestrator
    participant P1 as Provider A (configured first)
    participant P2 as Provider B (configured second)
    participant Stub as StubProvider (implicit last)
    S->>P1: call (timeout_ms, attempt 1)
    P1--xS: timeout
    S->>P1: retry (attempt 2, within max_attempts_per_provider)
    P1--xS: timeout
    S->>P2: call (attempt 1)
    P2--xS: non-retriable error (no retry)
    S->>Stub: call
    Stub-->>S: no_suggestion, confidence 0
    S->>S: ModelMetadata.provider = "stub"
```

### Donor confirmation

```mermaid
sequenceDiagram
    participant D as Donor
    participant S as AI_Service
    participant DB as PostgreSQL schema ai
    D->>S: POST /api/v1/ai/analyses/{analysisId}/confirmation {decision, editedFields}
    S->>S: verify token, membership, tenant-scope the analysisId
    S->>DB: SELECT analysis_confirmation WHERE analysis_id = ...
    alt already confirmed
        S-->>D: 409 CONFIRMATION_ALREADY_RECORDED
    else analysis belongs to another organization
        S-->>D: 404 NOT_FOUND
    else not yet confirmed
        S->>DB: INSERT analysis_confirmation
        S-->>D: 200 confirmation recorded
    end
```

## Reliability

- **No distributed transaction.** Every write (AiAnalysisRecord, quota counter increment, confirmation) is a single-row or single-table insert inside one PostgreSQL transaction per request, consistent with the Phase 1 "no distributed transactions" baseline. There is no outbox/event emission in PL-005 (no event is defined in requirements.md), so there is no cross-service consistency concern to manage here.
- **Idempotency.** `(organizationId, userId, Idempotency-Key)` unique partial index backs replay detection for every Analysis_Operation `POST` (API-006, Property 12).
- **Timeouts and retries.** Bounded per-Provider timeout and retry count (FR-022, FR-023), bounded overall per-request wall-clock budget (NFR-010), so a caller is never left waiting past a known bound even when the full chain is exhausted.
- **Fail-closed policy.** Every policy-dependent path (quota, Provider_Chain, threshold) checks configuration presence before doing any work and returns `POLICY_NOT_CONFIGURED` rather than guessing (Property 9, Risks).
- **Degraded readiness, not failure, for an unconfigured or down Provider.** `/ready` reports a configured-but-unreachable Provider as a non-critical `down` dependency (`degraded`, not `fail`), consistent with the existing `ReadinessCheck(critical=False)` pattern already used for `provider-stub`; the database remains the only critical dependency, since an AI_Service that cannot reach the database cannot even write a failure record, while one that cannot reach a Provider can still return the stable stub fallback (FR-013).
