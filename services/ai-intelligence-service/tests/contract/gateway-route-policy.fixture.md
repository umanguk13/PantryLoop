# Gateway change request: route `/api/v1/ai/**` to ai-intelligence-service

- Spec: PL-005 task 14.3. Requirements: API-001, SEC-005 (also SEC-001, SEC-002, SEC-006, FR-053).
- Status: PROPOSED. **This change request requires Product Owner approval before any Gateway change is made.** Nothing in `apps/api-gateway` was edited by PL-005. The Gateway belongs to PL-002, and a change to its route table is handled under the change control in `architecture.md`.

## Why

The AI Intelligence service (PL-005) serves donor-facing AI suggestions under `/api/v1/ai`. Clients reach services only through the Gateway, so the Gateway needs a route to the service. PL-002's design anticipates `/api/v1/ai` as one `sensitive`-class entry. This request records the exact paths and the behavior PL-005 depends on, so PL-002 can confirm its route table covers all of them.

## Routes to be routed (all public, `/api/v1`)

| Method | Path | Actors |
|---|---|---|
| POST | `/api/v1/ai/analyze-food-image` | DONOR_ADMIN, DONOR_STAFF |
| POST | `/api/v1/ai/suggest-name-category` | DONOR_ADMIN, DONOR_STAFF |
| POST | `/api/v1/ai/generate-description` | DONOR_ADMIN, DONOR_STAFF |
| POST | `/api/v1/ai/suggest-listing` | DONOR_ADMIN, DONOR_STAFF |
| POST | `/api/v1/ai/analyses/{analysisId}/confirmation` | DONOR_ADMIN, DONOR_STAFF |
| GET | `/api/v1/ai/analyses` | DONOR_ADMIN, DONOR_STAFF, PLATFORM_ADMIN |
| GET | `/api/v1/ai/analyses/{analysisId}` | DONOR_ADMIN, DONOR_STAFF, PLATFORM_ADMIN |

The prefix `/api/v1/ai` maps to one upstream: `ai-intelligence-service`. `/internal/v1/**` is never routed. The service defines no internal route. `/health`, `/ready` and `/metrics` are not routed through `/api/v1`. Note: `pl-000-foundation/design.md` lists the example path `/api/v1/ai/analyze-food`. PL-005's route set replaces that example.

## Required Gateway behavior

1. **Token validation.** The Gateway validates the user's Supabase token and rejects unauthenticated requests with the safe error envelope. It forwards the `Authorization` header unchanged. The AI service validates the token again with its own JWKS verification, so the Gateway is not the only check (SEC-001, `security.md`).
2. **Membership claim (proposal, OD-06, not finalized).** The Gateway forwards a trusted organization/membership claim in the header `x-pl-membership`. The exact header name and structure are a proposal pending OD-06 and OD-08. The Gateway must strip any client-supplied `x-pl-membership` before setting its own. The AI service treats this claim as a hint only. It re-derives authorization from the authenticated context and never trusts a client-supplied organization ID alone (SEC-002).
3. **Rate limiting and coexistence with the service quota.** The Gateway applies the `sensitive` rate-limit class to `/api/v1/ai/**` as abuse protection. The AI service enforces its own per-organization, per-operation quota from its own accounting (FR-050 to FR-053). The two limits are independent. The service does not read Gateway counters or headers, and the Gateway limit is not a substitute for the quota. A Gateway 429 and a service `AI_QUOTA_EXCEEDED` 429 (with `Retry-After`) may both occur. The Gateway passes the service's 429 and `Retry-After` through unchanged. The Gateway limit should not be configured so low that it hides the service quota. Values come from the Product Owner and are not invented here.
4. **Correlation ID.** The Gateway sets `x-correlation-id` when absent, forwards it to the service, and returns it on the response. The service logs it and returns it.
5. **Headers forwarded.** `Authorization`, `x-correlation-id`, `Idempotency-Key` (required by the service on every analysis `POST`), `Content-Type`, and `x-pl-membership` as above.
6. **No caching.** `/api/v1/ai/**` responses must not be cached by the Gateway or any intermediary. The service sends `Cache-Control: no-store` on every suggestion or record response (SEC-006). The Gateway preserves that header and must not override it.
7. **Errors.** Downstream errors pass through in the safe error envelope with stable codes. The Gateway must not add stack traces or private data.
8. **Logging.** The Gateway must not log request or response bodies for these routes (they carry donor text and image references).
9. **CORS.** The existing CORS allowlist applies. Headers `Idempotency-Key` and `x-correlation-id` must be allowed for these routes.

## Affected parties

- Services: API Gateway (PL-002, route table and policy), AI Intelligence service (PL-005). Donation service is unaffected here.
- Contracts: `services/ai-intelligence-service/openapi.yaml` (the route inventory above) and the Gateway `openapi.yaml`, which PL-002 must update for the proxied paths.
- Tests: Gateway route-policy and contract tests (PL-002) for the seven path/method entries, sensitive-class rate limiting, header stripping and forwarding, correlation ID propagation, and `no-store` pass-through. PL-005's `test_openapi_sync.py` and its Cache-Control and correlation tests already cover the service side.
- Open decisions that touch this request: OD-06 (membership claim shape and whether DONOR_STAFF differs from DONOR_ADMIN), OD-08 (Python JWKS verification approach).

## Alternatives considered

1. **Wildcard prefix entry `/api/v1/ai/**` in the `sensitive` class (recommended).** Matches PL-002's anticipated design. Smallest change. Default-deny stays intact for every other path.
2. **Explicit per-path route entries (the seven rows above).** Stricter, since a new AI route needs a Gateway change. More maintenance, and the Gateway and service contracts can drift.
3. **Clients call the AI service directly.** Rejected. It bypasses the Gateway's token validation, rate limits, CORS and correlation handling, and breaks the architecture rule that clients use only the Gateway.
4. **Route through the Donation service as a proxy.** Rejected. It widens the Donation service's responsibility, which is a change-control item, and couples listing creation to AI availability, against the manual-fallback guarantee (FR-082).
5. **Gateway forwards no membership claim; the service calls the Organization service for membership.** Possible under OD-06. It adds a synchronous dependency and latency to every AI request. Kept as the fallback if the Product Owner rejects the header proposal.

## Approval

Product Owner approval is required for: adding the route, the `x-pl-membership` header proposal (OD-06), and the Gateway rate-limit values. Until approval, the Gateway is unchanged and the AI service is reachable only inside the private network. Decision: **PENDING**.
