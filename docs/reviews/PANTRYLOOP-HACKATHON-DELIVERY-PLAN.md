# PantryLoop Hackathon Delivery Plan

**Audit date:** 2026-12-03  
**Deadline:** 2026-12-04 EOD  
**Status:** Blocked pending local service configuration and an Impact API contract

## Product Owner configuration validation (2026-12-03)

Subsequent non-intercepted checks authenticated the existing donor and NGO demo
accounts: `/me` and organization reads returned 200, with verified active
memberships. Both feature screens rendered in a browser, but donation and
marketplace reads returned 503 `UPSTREAM_UNAVAILABLE` through the gateway and
directly from their respective services. A read-only count found no matching
policy versions, active or inactive. Screenshots record the real feature error
states, not a successful donor-to-recipient journey.

The Product Owner confirms the existing Supabase project and approved policy
configuration already exist. No new project or configuration was created.
The Nx 24 `serve` environment-file search for the web, gateway and all six
services finds only the root `.env`; no values were displayed. Fulfillment
also explicitly loads that same file. The web development configuration is
valid JSON, but it is not the backend service policy configuration.

- `SUPABASE_URL`, `SUPABASE_JWKS_URL` and `SUPABASE_JWT_ISSUER` are valid
  HTTPS URLs with consistent origins; the unauthenticated JWKS endpoint returns
  200. `SUPABASE_DB_HOST` and `SUPABASE_DB_PORT` accept TCP connections.
  Remote database authentication and remote migrations were not tested.
- All six `*_DATABASE_URL` and `*_MIGRATION_DATABASE_URL` settings connect to
  local PostgreSQL/PostGIS using their expected runtime/migration roles.
  Catalog checks show runtime roles have own-schema usage without create
  permission and can select/insert their outbox; migration roles can create
  in their own schema; neither role has usage on the sampled other schema.
  Each service's finished migration names match its checked-in migration
  directories, with no incomplete/unresolved migration rows. These are
  read-only catalog checks, not exhaustive privilege tests.
- All application processes continue to respond; Reservation readiness remains
  degraded. Gateway downstream URLs were supplied from the checked-in local Nx
  ports to the running processes only; five downstream URL names remain absent
  from the root `.env`. Authenticated downstream routing remains unverified.
- `SERVICE_IDENTITY_PRIVATE_KEY` matches the `api-gateway` entry in
  `SERVICE_IDENTITY_PUBLIC_KEYS`. An authorized gateway-signed local
  organization membership request returned 200; no-token and insufficient-scope
  requests returned 401 and 403. The public-key registry has no entries for
  `organization-service`, `donation-service`, `matching-service`,
  `reservation-service` or `fulfillment-service`. A locally signed
  reservation-to-donation snapshot request returned 401. This does not
  establish a working reservation-to-donation identity.
- The six reservation/fulfillment `*_TOKEN_AUDIENCE` settings listed below are
  absent. The service composition explicitly requires them to construct
  outbound clients; no values were guessed or changed.
- The policy environment variable names listed below are absent from every
  discovered Nx `serve` environment file and the current shell overrides.
  Matching's local `policy_version` table contains zero active policies.
  The approved values and active policy must be made available to the existing
  services through the approved configuration path before the live workflow
  can be validated. Their absence locally does not dispute the Product Owner's
  confirmation that approved values exist elsewhere.
- `RABBITMQ_URL` and `REDIS_URL` are absent from the discovered configuration;
  RabbitMQ queues have zero consumers. Existing outbox events were not
  published or cleaned. The live donor/NGO journey and persistence after
  refresh remain unverified.

## Recovery update (2026-12-03)

The table below is the original audit, not the current runtime state. A separate
Node 24.23.0 runtime now runs the existing Nx web, gateway, organization,
donation, matching, reservation, fulfillment and impact serve targets. Gateway
and services respond on their checked-in ports, and the web sign-in page responds
at `http://localhost:4200` (the listener is IPv6 localhost). Readiness reports
reservation degraded because its expiry scheduler is down; optional
dependencies omitted from readiness are not proven healthy. Process-only
downstream URLs were supplied from the checked-in ports; `.env` was not changed.
Automatic demo seeding was disabled.

Read-only inspection found applied migration records consistent with the six
services' checked-in migration directories. It also found two possible
test-labelled organization profiles and pending organization/fulfillment outbox
rows. No cleanup was attempted. RabbitMQ queues had zero consumers; connecting
relays may publish existing events into a shared environment and needs an
isolation decision. The gateway-to-organization identity and authenticated
organization reads have since been verified, but application event delivery
remains unverified.

Approved Product Owner policy values must be located in the intended
configuration for donation catalogs, declarations and public coordinate
precision, reservation timing and consent, and fulfillment OTP/grant and
discrepancy policies. Matching eligibility also requires an active approved
policy. Do not guess missing values. The proposed
[minimal Impact summary design](PANTRYLOOP-IMPACT-SUMMARY-DESIGN.md) identifies
event attribution, correction and authorization decisions that block a safe API.

Node 24 recovery checks: web tests 106 passed; fulfillment and delivery UI tests
2 each passed; production web build passed with the existing 836-byte warning;
frontend and donation secret scans passed. Focused donation, matching and
fulfillment tests passed 63 with 8 database-gated skips; reservation and
fulfillment tests passed 34 with database-gated lifecycle/concurrency cases
skipped. These are synthetic or isolated tests, not live journey evidence.
Real PostgreSQL concurrency tests intentionally leave rows behind and were not
run against the shared database.

Additional Node 24 checks used disposable databases: organization, donation and
matching integration tests passed 61 cases; reservation concurrency and
fulfillment lifecycle tests passed 10 cases. Seven matching event-consumption
tests passed with synthetic messages on per-run exchanges and queues on the
existing broker and a disposable database. Pending application events were not
replayed. Two attempts at a disposable broker timed out; the second reported an
Erlang-cookie permission error. These results do not establish that the running
application relays consume events or that the live journey works.

The following local environment variables were absent when checked by name,
without displaying values:

- Donation: `DONATION_CATEGORY_CATALOG`, `DONATION_UNIT_CATALOG`,
  `DONATION_FOOD_CONDITION_CATALOG`, `DONATION_ALLERGEN_CATALOG`,
  `DONATION_STORAGE_CATALOG`, `DONATION_HANDLING_CATALOG`,
  `DONATION_PUBLIC_COORDINATE_PRECISION_METERS` and
  `DONATION_DECLARATION_POLICY_VERSION`.
- Reservation: `RESERVATION_DEADLINE_GRACE_MINUTES`,
  `RESERVATION_EXPIRY_POLL_INTERVAL_MS`, `RESERVATION_PICKUP_WINDOW_MINUTES`,
  `RESERVATION_NO_SHOW_APPEAL_WINDOW_HOURS` and
  `RESERVATION_CONSENT_POLICY_VERSION`.
- Fulfillment: `OTP_HASH_SECRET`, `OTP_FORMAT`, `OTP_TTL_SECONDS`,
  `OTP_MAX_ATTEMPTS`, `FULFILLMENT_LOCATION_GRANT_TTL_SECONDS` and
  `FULFILLMENT_MATERIAL_DISCREPANCY_THRESHOLD`.
- Technical integration: `RABBITMQ_URL`, `REDIS_URL`,
  `RESERVATION_DONATION_TOKEN_AUDIENCE`,
  `RESERVATION_ORGANIZATION_TOKEN_AUDIENCE`,
  `RESERVATION_MATCHING_TOKEN_AUDIENCE`,
  `FULFILLMENT_DONATION_TOKEN_AUDIENCE`,
  `FULFILLMENT_ORGANIZATION_TOKEN_AUDIENCE` and
  `FULFILLMENT_RESERVATION_TOKEN_AUDIENCE`. Do not infer working identity from
  variable presence or readiness.

Supply secrets through an approved secure local mechanism, not this document or
chat. Policy values require Product Owner approval. Other feature-specific
configuration may also be necessary.

This plan records an implementation/runtime audit, not a change to PL-001 through
PL-008 history. The delivery acceptance record is
[PANTRYLOOP-HACKATHON-FINAL-STATUS.md](../submission/PANTRYLOOP-HACKATHON-FINAL-STATUS.md).

## Repository and runtime audit

| Area                    | Finding                                                                                                                                                                                                                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Branch/worktree         | Branch `pl-005`; worktree already contains uncommitted frontend remediation work. It was preserved.                                                                                                                                                                     |
| Frontend                | Angular/Nx web app with lazy feature routes for organization, donations, AI assistance, marketplace, reservations, fulfillment, and delivery operations. The Impact Service has no corresponding frontend feature.                                                      |
| Local process endpoints | Probes to gateway `3000`, services `3001`–`3007`, and web `4200` returned unavailable. No service URLs are reported as live.                                                                                                                                            |
| Docker Compose          | The committed Compose file starts infrastructure only, not application services. PostgreSQL/PostGIS, Redis and RabbitMQ containers were up and reported healthy. Their host ports were `5434`, `6380`, and `5673` respectively.                                         |
| API Gateway             | Gateway service registry supports downstream service URL configuration. The local `.env` does not configure the P0 downstream service URLs other than the Organization Service URL.                                                                                     |
| Services                | Nx serve targets exist for gateway and backend services; the checkout has code for Donation, Matching, Reservation, Fulfillment and Impact. Their existence is not evidence that they are running or integrated.                                                        |
| Impact                  | Impact Service OpenAPI documents health, readiness and metrics only. It explicitly says domain endpoints are not yet added; a verified-impact dashboard cannot be implemented against a nonexistent summary contract without inventing backend behavior.                |
| Database/migrations     | No bootstrap, seed or migration was run. The Organization Service backend suite was started but stopped while executing its privacy integration test; whether that test created local fixtures is unverified. Do not clean or reset the DB without inspecting it first. |
| Demo authentication     | Local `.env` contains configured auth/demo settings, but they were not printed, changed, or used to create accounts. No credentials are included in this repository documentation.                                                                                      |
| Environment template    | Replaced a committed credential-like PostgreSQL example value with the existing local-only Compose placeholder. No local `.env` values were changed.                                                                                                                    |
| AI/notifications        | Secondary to the required MVP journey. Existing AI UI is advisory text assistance; image analysis remains blocked by the opaque image-reference contract documented in the frontend tracker.                                                                            |

Configuration was checked by variable name/presence only; secret values were not
displayed. Required route variables are defined by the Gateway config and the
service mappings in its application composition. The repo's current local config
does not provide a complete set for Donation, Matching, Reservation, Fulfillment
or Impact. Do not fill missing service URLs or policy values by guesswork.
The installed runtime is Node.js 26.13.1 while the repo requires Node.js 24; use a
supported runtime for release certification.

## Blockers and dependencies

1. Restore/approve the isolated local demo configuration and verify the configured
   Supabase project is the intended demo project. Do not use production credentials.
2. Obtain the Product Owner-approved policy values required by donation,
   reservation and fulfillment operations (including consent and OTP settings).
   Missing policy configuration is intentionally fail-closed.
3. Configure and start each service using its existing Nx target and database
   ownership/migration scripts. Confirm readiness checks, gateway routing,
   service identities and event consumption; a running process alone is not
   acceptance.
4. Define and implement an approved Impact Service read contract based only on
   verified completion events/quantities. Its current published contract has no
   business read endpoint.
5. Once dependencies work, run a live donor-to-NGO self-collection journey,
   verify persistence after refresh, and prove that only verified quantities
   reach impact reporting.

## MVP scope and order

| Order | Work                                                                                                                  | Evidence required                                                              |
| ----- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| P0.1  | Restore isolated runtime/configuration; validate DB ownership and readiness                                           | No secrets in output; service health/readiness and gateway downstream checks   |
| P0.2  | Donation create, edit draft, publish and read-back                                                                    | Real Donation Service requests and persisted state                             |
| P0.3  | NGO discovery, eligibility, approximate location and reservation                                                      | Real Matching/Reservation APIs, conflict behavior and persisted reservation    |
| P0.4  | NGO self-collection, authorized collector/consent, private location grant, pickup/OTP/handover/receipt/reconciliation | Fulfillment state transitions and authorization verified against live services |
| P0.5  | Impact dashboard backed by an approved Impact API/read model                                                          | Rescued quantity derived only from verified completion                         |
| P0.6  | Build, secret scan, production-browser E2E and demo walkthrough                                                       | Complete workflow succeeds without intercepted APIs                            |
| P1    | AI text assistance (existing); image AI only if opaque reference contract is supplied                                 | Advisory labeling and safe fallback                                            |
| P2    | Delivery partner, native packaging and nonessential analytics                                                         | Only after P0 acceptance                                                       |

## Validation during this audit

- Production web build succeeds, with an initial-bundle warning 836 bytes above
  the configured warning budget.
- Web suite: 106 passed; web lint, typecheck, translation checks, production
  bundle secret scan and no-TestKit guard passed.
- API Gateway tests: 443 passed, 2 repository-marked TODO gaps.
- Impact Service operational tests: 10 passed. They cover health/readiness/metrics
  only and do not provide evidence of impact-domain functionality.
- Organization Service suite was interrupted while executing its privacy
  integration test. The remaining organization, donation, matching, reservation
  and fulfillment backend suites were not run.
- Local application endpoints did not respond; no live workflow or live E2E was
  validated.
- Commands used Node.js 26.13.1 although the repository requires Node.js 24.
  Repeat relevant checks under Node.js 24 before release certification.

## Effort estimate

Estimate is engineering effort after access/configuration decisions are supplied;
it is not a completion claim.

| Work                                                                      |                                                               Estimate |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------: |
| Runtime/configuration restoration and safe readiness validation           |                                                              0.5–1 day |
| P0 donor/NGO journey integration and defect fixes                         |                                                               1–2 days |
| Approved Impact API/read-model implementation and verification            |                                                               1–2 days |
| Live E2E, persistence, authorization, production build and demo rehearsal |                                                              0.5–1 day |
| **Total**                                                                 | **2–6 engineering days**, excluding external access/decision wait time |

The remaining time before the deadline is shorter than the conservative estimate.
The current state is therefore not safe to represent as a working end-to-end demo.
No migrations, database reset, synthetic seed, service URL changes, paid resources,
or PL-009/PL-015 work were started as part of this audit. The interrupted
Organization Service privacy test may have written temporary local fixtures; its
database effects were not checked or cleaned.
