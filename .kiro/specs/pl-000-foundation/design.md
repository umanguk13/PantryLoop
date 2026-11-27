# PL-000 Design

Status: REVISION 2, waiting for Product Owner approval. Items marked (proposal) are not Product Owner decisions yet.

## Overview

### Scope split
PL-000 builds the backend and workspace foundation. Frontend projects are placeholders. PL-001 builds the Angular shell, shared Angular libraries, PWA, Capacitor, Electron and platform adapters.

### Hosting and environment (ADR-0001)
Baseline: AWS ap-south-1, 15,000 INR per month target, 20,000 INR per month ceiling, single EC2 Docker Compose for hackathon demonstration only, no Kubernetes, preferred Supabase PostgreSQL (Mumbai) after validation, fallback RDS. Alternatives and cost assumptions are in ADR-0001. Nothing is provisioned in PL-000.

## Architecture

### Target repository tree
```
pantryloop/
  apps/
    frontend/{web,mobile,desktop}          placeholders in PL-000
    api-gateway/
    services/{organization,donation,matching,reservation,fulfillment,notification,impact}-service/
  services/ai-intelligence-service/        FastAPI, Nx project.json
  libs/contracts/{api,events,schemas}
  libs/backend/{common,testing}
  libs/frontend/...                        created in PL-001
  infrastructure/{docker,compose,rabbitmq,redis,postgres,monitoring,deployment}
  database/<service>/                      bootstrap SQL only
  docs/{product,architecture,api,workflows,database,security,deployment}
  docs/architecture/adr/
  .kiro/{steering,specs,hooks,agents}
  tools/{generators,scripts}
  nx.json package.json tsconfig.base.json docker-compose.yml .env.example .gitignore LICENSE README.md
```
Each Node service has `src/`, `prisma/` (schema and migrations), `openapi.yaml`, tests and Dockerfile. `database/<service>/` holds only roles, schema creation, grants and extensions SQL.

### Dependency map
```
web/mobile/desktop (placeholders)  -> nothing in PL-000
api-gateway        -> libs/backend/common, libs/contracts
*-service          -> libs/backend/common, libs/contracts   (never another service)
ai-service         -> OpenAPI contract only (Python, registered in Nx by project.json)
```
Nx tags: `type:app`, `type:service`, `type:lib`, `scope:<service>`. `@nx/enforce-module-boundaries` forbids one `scope:` importing another.

### Cross-service behavior (proposal, finalized in PL-004 to PL-008)
Details are in architecture.md. Summary:
- **Lifecycle ownership:** each service owns the status of its own aggregate. Fulfillment alone emits `DonationCompleted`.
- **Reserve saga (choreography with compensation):** (1) Reservation validates synchronously (Donation reservability, Organization eligibility snapshot, Matching evaluation over those snapshots). (2) Reservation inserts the reservation and an outbox row in one transaction under a partial unique index on active reservations per donation. (3) Donation consumes `DonationReserved` and marks the donation unavailable. (4) If Donation cannot comply (for example it was paused in between), it emits `ReservationRejectedByDonation`, and Reservation cancels and releases with a reason.
- **Fail closed:** if a synchronous dependency is unavailable, no reservation is created. The same idempotency key can be retried.
- **Projection consistency:** projections are for discovery and display, never the final authority. Events are applied by aggregate version, and stale or duplicate events are ignored. Rebuild from the owner's snapshot API. Aggregate version travels in the payload (proposal).
- **Reservation-time validation uses authoritative data**, not Matching's projection.

### Internal service-to-service authentication (proposal)
- User calls: the user's token is forwarded. Each service validates it (Supabase JWKS) and applies its own authorization.
- Service calls and event consumers: short-lived signed service tokens with caller, audience and scope claims, verified by the receiving service. Keys are per service and held outside source control.
- `/internal/v1` routes are on the private network only and are never routed by the gateway.
- PL-000 delivers the verifier interface and test doubles in `libs/backend/common`. PL-002 delivers the implementation.

### Local development
Docker Compose services:
- `postgres`: PostGIS image (proposal: `postgis/postgis`, version matching the chosen Supabase or RDS major version). Init scripts create schemas, runtime roles and migration roles.
- `redis`: single instance.
- `rabbitmq`: management image. Definitions create exchange `pantryloop.events` (topic), per-consumer queues and dead-letter queues.
Each has a health check. Node services run from `pnpm nx serve <project>` or as containers.

### Observability baseline
JSON logs, correlation ID across gateway, services and RabbitMQ headers, `/health`, `/ready`, `/metrics`. OpenTelemetry tracing is optional in PL-000 and wired in PL-012.

### File-change plan
New: `package.json`, `pnpm-workspace.yaml`, `nx.json`, `tsconfig.base.json`, `.nvmrc`, `.python-version`, `.editorconfig`, `.gitignore`, `LICENSE` (placeholder), `.env.example`, `docker-compose.yml`, `apps/**`, `services/ai-intelligence-service/**`, `libs/contracts/**`, `libs/backend/**`, `infrastructure/**`, `database/**`, `.github/workflows/**`, `.kiro/hooks/**`, `docs/**`.
Modified: `README.md` (setup section only).
Never modified: git history, existing README content outside the setup section.

## Components and Interfaces

### Service ownership matrix (proposal)
| Service | Business responsibility | Owned data (schema) | Database roles | Authorization |
|---|---|---|---|---|
| API Gateway | Routing, token check, rate limits, request IDs | none | none | Validates token, forwards it. Services re-validate |
| Organization | Organizations, profiles, memberships, verification, capabilities, service areas | `organization` | `organization_rt`, `organization_mig` | Org admin, platform admin |
| Donation | Donations, listing lifecycle, images, public and private location | `donation` | `donation_rt`, `donation_mig` | Donor roles, internal reads by scoped service token |
| Matching | Eligibility rules, scoring, explanations, marketplace discovery | `matching` | `matching_rt`, `matching_mig` | NGO roles for reads, internal evaluate by Reservation |
| Reservation | Reservations, uniqueness, deadlines, cancel/release, donor approval | `reservation` | `reservation_rt`, `reservation_mig` | NGO and donor roles |
| Fulfillment | Mode, tasks, grants, OTP, handover, receipt, reconciliation, incidents, completion | `fulfillment` | `fulfillment_rt`, `fulfillment_mig` | Assigned operator, authorized NGO members, donor staff |
| Notification | Templates, preferences, delivery attempts, in-app activity | `notification` | `notification_rt`, `notification_mig` | Owner of the notification |
| Impact | Projections of verified completion, reports, audit and dashboard read models (D9) | `impact` | `impact_rt`, `impact_mig` | Role-based dashboards, platform admin for audit |
| AI Intelligence | Suggestions with confidence and metadata | own analysis records only, schema `ai` (empty in PL-000) | `ai_rt`, `ai_mig` | Authenticated donors via gateway, rate limited |

Roles: `*_rt` is the runtime role (DML on its own schema, no DDL). `*_mig` is the migration role (DDL on its own schema). Neither has rights on any other service schema. Services never read another service's tables.

### REST ownership (proposal, paths refined in each service spec)
| Service | Public routes (via gateway, `/api/v1`) | Internal routes (`/internal/v1`, not exposed by gateway) |
|---|---|---|
| Organization | `/organizations`, `/memberships`, `/verifications`, `/service-areas`, `/capabilities` | eligibility snapshot, membership check, organization snapshot |
| Donation | `/donations` (public listing fields only), `/donations/{id}/images`, donor-side donation management | reservability snapshot, private pickup location (ADR-0002), donation snapshot |
| Matching | `/marketplace`, `/matches`, `/match-policies` | `eligibility/evaluate` (pure function over supplied snapshots) |
| Reservation | `/reservations`, `/reservations/{id}/approve`, cancel, no-show | reservation snapshot |
| Fulfillment | `/fulfillments`, `/delivery-tasks`, `/delivery-tasks/{id}/route-details`, `/reservations/{id}/pickup-details` (routed here by the gateway, ADR-0002), handover, receipt, incidents | grant check |
| Notification | `/notifications`, `/activity`, `/preferences` | none |
| Impact | `/impact`, `/dashboards`, `/audit` (if D9 accepted) | none |
| AI Intelligence | `/api/v1/ai/analyze-food` | none |
Blueprint example paths are kept. Only the service that serves each is proposed here.

### Events: producers and consumers (proposal)
Names marked BP come from the blueprint list. NEW marks a proposed addition needed for projections or compensation. `Fulfillment` spelling follows the naming decision.

| Event | Producer | Consumers | Origin |
|---|---|---|---|
| OrganizationVerified | Organization | Matching, Notification | BP |
| OrganizationSuspended | Organization | Matching, Donation, Reservation, Fulfillment, Notification | BP |
| NgoCapabilitiesChanged | Organization | Matching | NEW |
| OrganizationServiceAreaChanged | Organization | Matching | NEW |
| MembershipChanged | Organization | Reservation, Fulfillment, Notification | NEW |
| DonationPublished | Donation | Matching, Impact, Notification | BP |
| DonationUpdated | Donation | Matching, Reservation | NEW |
| DonationPaused | Donation | Matching, Reservation, Fulfillment, Notification | BP |
| DonationCancelled | Donation | Matching, Reservation, Fulfillment, Notification | NEW |
| DonationExpired | Donation | Matching, Reservation | NEW |
| DonationReserved | Reservation | Donation, Matching, Impact, Notification | BP (producer proposed) |
| ReservationAccepted | Reservation | Fulfillment, Notification | NEW |
| ReservationRejectedByDonation | Donation | Reservation, Notification | NEW (compensation) |
| ReservationExpired | Reservation | Donation, Matching, Fulfillment, Notification | BP |
| ReservationCancelled | Reservation | Donation, Matching, Fulfillment, Notification | BP |
| PickupDetailsAuthorized | Reservation | Fulfillment, Notification | BP |
| PickupDetailsRevoked | Fulfillment | Notification | NEW |
| DeliveryTaskAssigned | Fulfillment | Notification | BP |
| DeliveryTaskReassigned | Fulfillment | Notification | BP |
| FulfillmentPickedUp | Fulfillment | Impact, Notification | BP (spelling normalized) |
| FulfillmentDelivered | Fulfillment | Impact, Notification | BP (spelling normalized) |
| RecipientReceiptConfirmed | Fulfillment | Reservation, Impact, Notification | BP |
| DonationCompleted | Fulfillment | Donation, Matching, Impact, Notification | BP |
| QuantityDiscrepancyReported | Fulfillment | Impact, Notification | BP |
| IncidentOpened | Fulfillment | Donation, Reservation, Notification | BP |
| IncidentResolved | Fulfillment | Donation, Reservation, Notification | BP |
| AuditEventRecorded | every service | audit read model host (D9) | NEW |

Required projection events: NgoCapabilitiesChanged, OrganizationServiceAreaChanged, MembershipChanged, DonationUpdated, DonationCancelled, DonationExpired. Without them Matching and Reservation cannot keep projections current.
No event carries a private address or contact detail.

### Environment variable inventory (names only)
Shared: `NODE_ENV`, `LOG_LEVEL`, `SERVICE_NAME`, `PORT`, `METRICS_ENABLED`.
Database: `<SERVICE>_DATABASE_URL` (runtime, pooled allowed), `<SERVICE>_MIGRATION_DATABASE_URL` (direct connection).
Redis: `REDIS_URL`. RabbitMQ: `RABBITMQ_URL`.
Auth: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (server only), `SUPABASE_JWKS_URL`.
Internal auth: `SERVICE_IDENTITY_PRIVATE_KEY` (server only), `SERVICE_IDENTITY_PUBLIC_KEYS`, `INTERNAL_TOKEN_TTL_SECONDS`.
Gateway: `CORS_ALLOWED_ORIGINS`, `RATE_LIMIT_*`, `*_SERVICE_URL`.
Storage: `STORAGE_BUCKET_DONATION_IMAGES`, `STORAGE_SIGNED_URL_TTL_SECONDS`.
OTP (used in PL-008): `OTP_MAX_ATTEMPTS`, `OTP_TTL_SECONDS`, `OTP_HASH_SECRET` (server only).
Messaging: `OUTBOX_POLL_INTERVAL_MS`, `CONSUMER_MAX_RETRIES`, `CONSUMER_BACKOFF_MS`.
AI: `AI_PROVIDER`, `AI_API_KEY`, `AI_TIMEOUT_MS`.
Maps: `ROUTING_PROVIDER`, `ROUTING_BASE_URL`.
Observability: `OTEL_EXPORTER_OTLP_ENDPOINT` (optional).
`.env.example` has placeholders and no default values for policy settings.

### Service skeleton
`libs/backend/common` provides: config loader with schema validation, JSON logger, correlation ID middleware (HTTP `x-correlation-id`, AMQP header `correlationId`), error envelope, health/ready router, metrics endpoint (Prometheus text format, proposal), graceful shutdown, outbox and inbox interfaces with in-memory doubles, service identity verifier interface.
Each Node service adds `openapi.yaml` listing health, ready, metrics and the error envelope.

### Contracts
- Error envelope: `{ error: { code, message, correlationId, details? } }`. `code` is stable.
- Event envelope: eventId, eventType, schemaVersion, occurredAt, correlationId, causationId, producer, aggregateId, payload.
- Compatibility rule (proposal): additive changes within a schemaVersion. Breaking changes bump the version, and both run during a deprecation window.
- OpenAPI 3.x per Node service and the gateway, linted in CI. Runtime responses of skeleton endpoints are validated against the spec.

### Messaging reliability
Outbox written in the same transaction as the state change. A relay publishes to RabbitMQ with the correlation ID header and marks rows sent. Consumers record `eventId` in the inbox and skip duplicates. Bounded retries with exponential backoff, then dead-letter. Counts and delays are chosen in PL-012. In PL-000 only the interfaces, the topology and the verification of correlation and dead-lettering are built.

## Data Models

### Data access (decided)
- Services access only their own schema. Cross-service data moves through service APIs or events.
- Clients never access the database. The Supabase Data API must be disabled or unexposed for service schemas, and `anon` and `authenticated` roles have no privileges on them.
- Prisma uses the runtime role at runtime. Migrations use the migration role over a direct (non-pooled) connection.
- PostGIS queries are explicit SQL behind repository interfaces and tested against real PostGIS.

### Baseline database objects per service
Baseline migration (via the migration role) creates in the service schema:
- `outbox` (event id, type, payload, headers, created, published_at).
- `inbox` (event id, consumer, processed_at) with a unique key on event id and consumer.
- `audit_event` (append-only: id, occurred_at, actor, action, resource, outcome, correlation_id, metadata without private data). Runtime role: insert and select only.
Grants and role creation are in `database/<service>/` bootstrap SQL.

### Privacy design hooks
Public and private location data are separate tables from the first Donation migration (PL-004). `LocationAccessGrant` is owned by Fulfillment, consent records are written by the service that records the approval, and audit tables exist in every service from the baseline migration. Cross-service disclosure flow: ADR-0002.

### Migration plan
Baseline migration per service creates outbox, inbox and audit tables. Roles and schemas come from bootstrap SQL run as a database admin. Migrations are forward-only with a documented recovery step. CI applies all migrations to a clean PostGIS container. Production runs take a backup first (PL-013).

## Correctness Properties

Requirement references use X.Y numbering: 1.n is functional requirement Rn, 2.n is non-functional requirement Nn, 3.n is acceptance criterion An in `requirements.md`.


### Property 1: Schema isolation
Each service reads and writes only its own schema. The runtime role has no DDL, and neither role has rights on another service schema.
**Validates: Requirements 1.10, 3.6, 2.2**

### Property 2: No private data leakage
No event, log or audit record carries a private address or contact detail.
**Validates: Requirements 2.3**

### Property 3: Single active reservation
At most one active reservation exists per donation, enforced by a partial unique index.
**Validates: Requirements 1.11, 1.10**

### Property 4: Idempotent projection updates
Applying the same event twice, or an older aggregate version, leaves projection state unchanged.
**Validates: Requirements 1.7, 3.7, 3.11**

### Property 5: Fail closed on dependency failure
A synchronous dependency failure creates no reservation, and the same idempotency key can be retried.
**Validates: Requirements 1.4**

### Property 6: Correlation ID propagation
Every request, log line and AMQP message carries a correlation ID.
**Validates: Requirements 1.7, 3.3, 3.7, 2.3**

### Property 7: Single completion emitter
Only Fulfillment emits DonationCompleted.
**Validates: Requirements 1.12**

### Property 8: Invalid configuration blocks startup
An invalid configuration prevents the service from starting.
**Validates: Requirements 1.7**

## Error Handling

### Failure modes
| Failure | Behavior |
|---|---|
| RabbitMQ down | Outbox rows stay unpublished, `/ready` reports degraded, relay retries |
| PostgreSQL down | `/ready` fails, requests return the safe error envelope |
| Redis down | `/ready` reports degraded. Rate-limit behavior decided in PL-002 |
| Duplicate event | Inbox skips it |
| Poison message | Retries exhausted, then dead-letter queue |
| Missing correlation ID | Generated, logged and returned |
| Invalid configuration | Service refuses to start with a clear error |
| Failed migration | Migrations run in a transaction where possible. Take a backup first. Recover by restore. Rehearsed in PL-013 |
| Supabase pooler incompatibility | Migrations use the direct connection. Runtime uses the pooler only after validation |

### Risks
- Prisma with Supabase pooler needs a direct connection for migrations and may restrict some features. Validate first.
- Per-service roles on Supabase need validation.
- Prisma and PostGIS require raw SQL behind repositories.
- Node 24 is pinned while the dev machine runs Node 26.
- Staging and production separation on a single host is weak isolation (D11).
- Projection consistency and compensation add complexity. The unique index remains the final safeguard.

## Testing Strategy

### Test plan
Unit: common library, schema validation. Integration: database role isolation, outbox and inbox, RabbitMQ correlation and dead-letter. Contract: OpenAPI lint and runtime check, event schemas. Python: pytest. Workspace: boundary lint failure fixture, `nx affected` selecting the Python project, `git ls-files .kiro`. Full list is in `testing.md`.

### CI plan
GitHub Actions (proposal). Jobs: install with cache using the pinned pnpm, Node 24 and Python 3.13; `nx affected` for format check, lint, typecheck, test, build; OpenAPI lint and event schema validation; migration apply test against a PostGIS service container; database role tests; RabbitMQ correlation and dead-letter tests against a RabbitMQ service container; Python lint and test; dependency audit. Hooks in `.kiro/hooks` stay lightweight.

### Verification plan
Run and report real output for: `docker compose up` health, each service health, ready and metrics, gateway correlation ID trace, AMQP correlation test, dead-letter test, database role tests, OpenAPI lint, boundary lint failure test, `nx affected` with the Python project, `git ls-files .kiro`, format, lint, typecheck, test, build, CI run.
