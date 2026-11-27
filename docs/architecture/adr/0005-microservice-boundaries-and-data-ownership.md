# ADR-0005: Microservice boundaries and data ownership

Status: Proposed. Awaiting Product Owner acceptance. The ownership matrix is a proposal in `design.md`. Widening any service's blueprint responsibility needs change control (see open decision D9).
Date: 2026-11-25

## Context

Phase 1 uses domain microservices: Organization, Donation, Matching, Reservation, Fulfillment, Notification and Impact, plus the API Gateway and the Python AI Intelligence Service. The locked baseline forbids more services than the defined domains, event sourcing and distributed transactions. One PostgreSQL cluster is acceptable initially.

## Decision (proposal)

### 1. Boundaries

| Service         | Owns                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| API Gateway     | Token validation, routing, request IDs, rate limits, versioning, error envelope. No data.                                            |
| Organization    | Organizations, profiles, private contacts, memberships, roles, verification, service areas, NGO capabilities                         |
| Donation        | Donations, images, listing lifecycle, food declarations, public and private location, quantity history                               |
| Matching        | Eligibility policy versions, deterministic scoring, explanations, discovery projection                                               |
| Reservation     | Reservations, active-reservation integrity, deadlines, cancellation, release, donor approval                                         |
| Fulfillment     | Mode, tasks, assignment, OTP and evidence, location access grants, handover, receipt, reconciliation, incidents, verified completion |
| Notification    | Templates, preferences, delivery attempts                                                                                            |
| Impact          | Projections from verified events only                                                                                                |
| AI Intelligence | Suggestions and metadata only. No donation truth, no eligibility.                                                                    |

### 2. Data ownership

- Each service has its own schema, one runtime role (DML on its own schema, no DDL) and one migration role (DDL on its own schema only).
- Neither role has rights on another service's schema.
- A service never reads or writes another service's tables. Other data is reached through that service's API or through events and local projections.
- Prisma schema and migrations live in each service's `prisma/` folder. `database/<service>/` holds only bootstrap SQL (schemas, roles, grants, extensions, seed).
- Clients never access the database. The Supabase Data API is disabled or all service schemas are unexposed, and `anon` and `authenticated` have no privileges.

### 3. Code boundaries

- Services never import another service's code or ORM models. They share only `libs/contracts` and `libs/backend/common`.
- Nx tags (`type:*`, `scope:<service>`) and `@nx/enforce-module-boundaries` enforce this in lint.
- Each Node service uses `src/modules/<domain>/{domain,application,infrastructure,presentation}`. The domain layer has no framework or ORM imports.

### 4. Communication

- Synchronous: REST `/api/v1` through the gateway, and `/internal/v1` on the private network only. The gateway never routes `/internal/v1`.
- Asynchronous: RabbitMQ events (ADR-0007).
- No distributed transactions. Cross-service flows use choreography with compensating steps (ADR-0003).
- Projections are eventually consistent and never authorize a state change.

### 5. Baseline objects in every service schema

`outbox`, `inbox` and an append-only `audit_event` table. The runtime role has insert and select only on `audit_event`.

## Alternatives considered

- Modular monolith: simpler operations, but contradicts the locked microservice baseline. Rejected without change control.
- Shared database with cross-schema reads: breaks ownership and role isolation. Rejected.
- Separate database per service: stronger isolation, higher cost and operations burden against the budget. Not needed in Phase 1. Revisit with ADR-0001 if the hosting decision changes.
- Additional services (for example a separate Audit service): beyond the defined domains. Hosting the consolidated audit read model in Impact is open decision D9. The alternative is gateway fan-out queries.

## Consequences

- Eight Node deployables and one Python service is a large footprint. PL-000 builds skeletons only.
- Cross-service reads need internal APIs or projections, which adds events and testing (stale, out-of-order and replayed events).
- Role isolation depends on the database host supporting per-service roles. This is unvalidated on Supabase (ADR-0001). Fallback is Amazon RDS PostgreSQL.
- Database tests must prove: a runtime role cannot read another schema or run DDL, a migration role cannot read another schema, and audit tables reject update and delete.
