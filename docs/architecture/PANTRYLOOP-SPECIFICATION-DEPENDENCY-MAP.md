# PantryLoop Specification Dependency Map

Status: refreshed 2026-12-02 after the PL-000 to PL-007 task-sheet review, the PL-001 theme decision and verified PL-008 safe-path completion, including every optional task. This document reorders nothing inside the specs. It records how PL-001 to PL-014 depend on each other, what has to be decided or finalized first, and what can run in parallel.

Companions: `PANTRYLOOP-END-TO-END-WORKFLOWS.md` (the flows these dependencies serve) and `PANTRYLOOP-REQUIREMENTS-TRACEABILITY.md` (requirement to task to verification, gaps, open-decision register).

Existing material checked first: `PL-001-PL-002-REVIEW-REPORT.md` section 11 gives an execution order for PL-001 and PL-002 only. Nothing in `docs/architecture/` covers PL-003 to PL-014, so this document covers all of PL-001 to PL-014 and defers to that report for the detail of PL-001/PL-002.

## 1. Current state of each spec

Counts come from the checkboxes in each `tasks.md` (parents and sub-tasks together), recalculated on 2026-12-02 for PL-000 to PL-008. They are task-sheet bookkeeping, not proof of code-level completion; check each spec's evidence and test notes for validation details.

| Spec   | Topic                                     | Spec status                                                         | Tasks done / partial / open | Tagged tasks (required, optional, blocked, PO-approval) |
| ------ | ----------------------------------------- | ------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------- |
| PL-000 | Foundation                                | Revision 2, tasks complete                                          | 24 / 0 / 0                  | not tagged                                              |
| PL-001 | Frontend foundation                       | Proposed. Clean-room layout recorded; full-workspace checks pending | 221 / 0 / 2                 | Tasks 45 and 48 remain open                             |
| PL-002 | Gateway, auth, authorization              | Proposed. Amendment A1                                              | 106 / 0 / 0                 | 13 optional. Tasks 23.3 PO-APPROVAL, 25.1 BLOCKED       |
| PL-003 | Organization, membership, verification    | Proposed                                                            | 80 / 0 / 0                  | 37, 9, 6, 12                                            |
| PL-004 | Donation                                  | Proposed                                                            | 86 / 0 / 0                  | 44, 12, 6, 6                                            |
| PL-005 | AI intelligence (Python)                  | Proposed                                                            | 59 / 0 / 0                  | 31, 8, 3, 2                                             |
| PL-006 | Marketplace and matching                  | Proposed                                                            | 61 / 0 / 0                  | 36, 8, 3, 1                                             |
| PL-007 | Reservation                               | Proposed                                                            | 72 / 0 / 0                  | 37, 13, 4, 1                                            |
| PL-008 | Fulfillment and delivery                  | Complete under safe path; real disclosure/policies remain gated     | 92 / 0 / 0                  | 51, 15, 2, 1                                            |
| PL-009 | Notification and activity                 | Proposed                                                            | 0 / 0 / 52                  | 26, 7, 5, 2                                             |
| PL-010 | Impact and dashboards                     | Proposed                                                            | 0 / 0 / 73                  | 31, 22, 3, 0                                            |
| PL-011 | Admin, audit, incidents                   | Proposed                                                            | 0 / 0 / 67                  | 31, 9, 10, 2                                            |
| PL-012 | Cross-service integration and reliability | Proposed                                                            | 0 / 0 / 81                  | 39, 16, 6, 2                                            |
| PL-013 | Security, release, deployment             | Proposed                                                            | 0 / 0 / 60                  | 37, 4, 2, 1                                             |
| PL-014 | Mobile and desktop packaging              | Proposed                                                            | 0 / 0 / 64                  | not tagged, 12 optional                                 |

Most spec headers still record approval gates. PL-008 now records the Product Owner's safe-path implementation authorization and acceptance of proposed contracts; business policies remain unset and ADR-0002 is not accepted. Every ADR from 0001 to 0010 is Proposed.

## 2. Dependency graph

Solid arrows are hard dependencies: the target cannot be finished or verified without the source. Dotted arrows are soft: the target can proceed against a documented test double, or the dependency is a change request that is not yet applied. Every spec also depends on PL-000, which is done, so those arrows are omitted.

```mermaid
flowchart TD
    PL001["PL-001 Frontend foundation"]
    PL002["PL-002 Gateway, auth, authorization"]
    PL003["PL-003 Organization"]
    PL004["PL-004 Donation"]
    PL005["PL-005 AI (Python)"]
    PL006["PL-006 Matching"]
    PL007["PL-007 Reservation"]
    PL008["PL-008 Fulfillment"]
    PL009["PL-009 Notification"]
    PL010["PL-010 Impact"]
    PL011["PL-011 Admin and audit"]
    PL012["PL-012 Integration and reliability"]
    PL013["PL-013 Security, release"]
    PL014["PL-014 Mobile and desktop packaging"]
    ADR2{{"ADR-0002 accepted"}}
    D9{{"D9 audit host decision"}}
    OD01{{"PL-012 OD-01 and OD-19"}}

    PL002 --> PL003
    PL002 --> PL004
    PL002 --> PL006
    PL002 --> PL007
    PL002 --> PL008
    PL002 --> PL009
    PL002 --> PL010
    PL002 --> PL011
    PL002 -.-> PL005
    PL001 <-->|integration contract| PL002
    PL001 --> PL014
    PL001 --> PL011
    PL003 --> PL004
    PL003 --> PL006
    PL003 --> PL007
    PL003 --> PL008
    PL003 --> PL011
    PL004 --> PL006
    PL004 --> PL007
    PL004 --> PL008
    PL004 -.->|Image_Reference F-18| PL005
    PL006 --> PL007
    PL007 --> PL008
    PL008 -.->|DonationCompleted, FulfillmentPickedUp F-01| PL007
    PL003 --> PL009
    PL004 --> PL009
    PL007 --> PL009
    PL008 --> PL009
    PL004 --> PL010
    PL007 --> PL010
    PL008 --> PL010
    PL010 --> PL011
    PL004 -.->|CR-DON-1| PL011
    PL007 -.->|CR-RES-1| PL011
    PL008 -.->|CR-FUL-1| PL011
    PL012 ==> PL004
    PL012 ==> PL006
    PL012 ==> PL007
    PL012 ==> PL008
    PL012 ==> PL009
    PL012 ==> PL010
    PL012 ==> PL011
    OD01 --> PL012
    ADR2 --> PL007
    ADR2 --> PL008
    D9 --> PL011
    D9 --> PL010
    CUBA -.-> PL001
    PL002 -.-> PL013
    PL003 -.-> PL013
    PL007 -.-> PL013
    PL008 -.-> PL013
    PL012 -.-> PL013
```

### Edge explanations

| Edge                             | Why                                                                                                                                                                                                                                                                         | Where stated                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| PL-002 to every domain service   | user-token middleware (task 3.2), `JwtServiceIdentityVerifier` (13.1), route policy (10.1), rate classes. Every domain spec marks its "wire user-token verification" task BLOCKED on these                                                                                  | PL-003 task 6.1, PL-004 6.1, PL-006 6.1, PL-007 6.1, PL-008 6.1, PL-009 6.1, PL-010 7.1, PL-011 7.1 |
| PL-002 to PL-005 (dotted)        | The Python service needs its own JWKS verifier and a service-token signer (PL-002 OD-14, C-09). PL-005 tasks 7.1 and 7.2 are BLOCKED on PL-005 OD-08 (library choice)                                                                                                       | PL-005 tasks 7.1, 7.2                                                                               |
| PL-001 and PL-002 both ways      | Frontend tasks 46.1 and 46.2 need PL-002's published OpenAPI. Gateway session endpoints need the integration contract                                                                                                                                                       | PL-001 tasks 46.x                                                                                   |
| PL-003 to PL-004                 | membership check and `OrganizationSuspended`, `OrganizationReactivated`                                                                                                                                                                                                     | PL-004 Dependencies                                                                                 |
| PL-003 and PL-004 to PL-006      | eligibility and donation snapshots, bulk snapshot routes, events for the projections                                                                                                                                                                                        | PL-006 tasks 7.2, 8.1 BLOCKED                                                                       |
| PL-003, PL-004, PL-006 to PL-007 | reserve-time validation calls (ADR-0006)                                                                                                                                                                                                                                    | PL-007 task 4.5 BLOCKED                                                                             |
| PL-007 to PL-008 and back        | `ReservationAccepted`, `PickupDetailsAuthorized` go to Fulfillment. `DonationCompleted` and `FulfillmentPickedUp` must go back to Reservation or the reservation never completes [F-01]. This is a cycle at event level and is broken by agreeing the event contracts first | PL-012 F-01, PL-008 task 4.5                                                                        |
| PL-004 to PL-008                 | snapshot and private-location read (ADR-0002 gated)                                                                                                                                                                                                                         | PL-004 task 15.3, PL-008 task 4.5                                                                   |
| PL-004 to PL-005 (dotted)        | the AI service needs an `Image_Reference` issued by Donation. AI is optional, so PL-004 does not depend on PL-005 [F-18]                                                                                                                                                    | PL-005 task 4.5 BLOCKED                                                                             |
| PL-012 to consumers              | catalog, topology generator, transaction-bound inbox, saga guards. Every consumer task assumes them                                                                                                                                                                         | PL-012 tasks 1 to 5                                                                                 |
| PL-010 to PL-011                 | D9 hosts the admin read models inside Impact. PL-011 backend runs in `apps/services/impact-service`                                                                                                                                                                         | PL-011 task 1.1 PO-APPROVAL                                                                         |
| PL-001 to PL-011                 | `libs/frontend/features/admin` and a `PLATFORM_ADMIN` guard (CR-FE-1)                                                                                                                                                                                                       | PL-011 tasks 12.x                                                                                   |
| PL-001 to PL-014                 | PL-014 extends the Platform_Ports, IPC bridge and CI jobs from PL-001 and re-implements none                                                                                                                                                                                | PL-014 Dependencies                                                                                 |
| to PL-013 (dotted)               | PL-013 verifies earlier specs. Its ADR-0002-dependent privacy tests are BLOCKED on PL-007 and PL-008                                                                                                                                                                        | PL-013 task 7.3                                                                                     |

## 3. Refined execution order

This is a recommended order, not an instruction. It respects the "Depends on" lines and BLOCKED tags in the tasks files. A wave starts when its listed gates are satisfied. Work inside a wave can run in parallel unless a note says otherwise.

### Wave 0: decisions and contract acceptance (no code)

Required before any domain code merges. See section 6 for the full list.

1. Product Owner approval of each spec's requirements, design and tasks.
2. PL-012 OD-01 (accept the Findings register resolutions and the canonical event catalog) and OD-19 (change the shared inbox and outbox semantics). Without OD-01 the event shapes of PL-004, PL-006, PL-007, PL-008, PL-009, PL-010 and PL-011 disagree [F-01 to F-26].
3. ADR-0002 (address disclosure) and ADR-0003, ADR-0005, ADR-0006, ADR-0007 accepted.
4. PL-002 OD-16 (scope and audience catalog), OD-11 (suspended organization mode), OD-12 (rate classes). PL-012 OD-17 and OD-18.
5. D9 (audit read model host). PL-011 OD-01, PL-012 OD-08.
6. Prisma runtime client and driver adapter, multipart parser, image re-encoder: PL-003 OD-20 and task 3.5, PL-004 OD-17 and task 3.5. The database-layer tasks of PL-003 (4.1 to 4.3), PL-004 (4.1 to 4.3), PL-007 (4.1), PL-008 (4.1) and PL-009 (4.1) are BLOCKED on this approval.

### Wave 1: finish the platform layer (critical path)

| Work              | Tasks                                                                                                                                                                   | Notes                                                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PL-002 core       | 2, 3 (user-token middleware), 10 (route policy), 13 (service identity signer and verifier), then Amendment A1 tasks 19 to 31                                            | Critical path. Eight domain specs block their auth wiring on it. Many sub-tasks are partial                                                                                    |
| PL-001 close-out  | 45, 48                                                                                                                                                                  | The clean-room layout is implemented without CUBA material. Full-workspace verification remains before PL-001 can close; OD-F21 remains unverified for any future CUBA use.    |
| PL-012 foundation | tasks 1 (catalog), 2 (topology generator), 3 (inbox and outbox fix), 4 (correlation), 5 checkpoint, 13 (schemas), 14 (OpenAPI checker)                                  | Must land before any consumer is written. Task 3 changes accepted PL-000 code and needs OD-19. Schemas under `libs/contracts/events` are shared files, so run 13 after 1 and 2 |
| PL-005            | Tasks 1 to 6 and 8 to 9 (schemas, provider chain, quota gate, injection guard, analysis repository). Routes (task 10 onward) follow once authentication (task 7) exists | Independent of every other domain service. Tasks 7.1, 7.2 (auth), 4.5 (image reference) and 3.5 (real provider) wait on decisions                                              |
| PL-013 start      | Tasks 1 to 4 (Threat_Model, production configuration validator, extended secret scanner)                                                                                | Pure tooling, independent of services                                                                                                                                          |
| PL-014            | Icon and splash generation, permission parity, release profile, unsigned labelling                                                                                      | Needs only PL-001 outputs. No dependence on any backend spec                                                                                                                   |

### Wave 2: Organization service (PL-003)

Domain layer (tasks 1 to 2), error factories, event schemas and the pure parts can start in Wave 1 against the PL-000 skeleton. Persistence (tasks 3.5, 4.x) needs the Prisma approval. Auth wiring (6.1, 6.2) needs PL-002. Verification, membership and status features (7 to 11) follow persistence. Internal routes (12) are the dependency of PL-004, PL-006, PL-007 and PL-008, so deliver them before those specs wire their real clients. The owner-side private-location read (13.2) stays BLOCKED on ADR-0002.

Parallel with Wave 2: PL-004 domain layer and PL-006 pure eligibility and scoring.

### Wave 3: Donation (PL-004) and Matching (PL-006) in parallel

| Spec   | Can start                                                                                                         | Blocked until                                                                                                                                                      |
| ------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PL-004 | domain status and hold machines, edit lock, publication completeness, pickup location split, image pipeline logic | persistence (3.5, 4.x), real organization client (PL-003 internal routes, otherwise the in-memory double), image limits (OD-06, OD-07), declaration policy (OD-05) |
| PL-006 | eligibility and scoring pure functions, policy versioning, projection merge                                       | policy values (OD-01 to OD-04), consumer tasks 7.2 need PL-004 event schemas, 8.1 needs PL-003 bulk snapshot route                                                 |

PL-004 FR-090 reservability and the internal snapshot routes are what PL-007 consumes. Agree the canonical `ReservabilitySnapshot` of PL-012 (CR-004-D) before either implements it [F-08].

### Wave 4: Reservation (PL-007)

Domain machines, idempotency hashing and the saga orchestration against stubs can start once the canonical snapshots are agreed. Real clients (task 4.5) wait for PL-003, PL-004, PL-006 internal routes. The consumers for `DonationCompleted` and `FulfillmentPickedUp` need CR-007-A and CR-007-B (PL-012 OD-01). Donor approval needs ADR-0002.

### Wave 5: Fulfillment (PL-008)

Safe-path implementation is complete: all 92 task checkboxes, including all 15 optional tasks. The 161-test service suite passed with zero failures/skips, including real isolated RabbitMQ/PostGIS, workflow races, lifecycle, privacy and impact contracts. All 31 documented domain operations passed runtime OpenAPI validation; strict types, lint, formatting, build, fresh/repeated migrations and zero-drift checks passed. Real disclosure (FR-093 to FR-102) still needs ADR-0002 acceptance and verified PL-004/PL-003 private-location contracts; the drop-off owner call also needs an authoritative location identifier. Approved policy values remain unset. Disclosure acceptance uses owner doubles, not a production fallback. This completes the PL-008 backend scope, not the missing frontend business screens or downstream PL-009/PL-010 applications. See [PL-008 verification](../../.kiro/specs/pl-008-fulfillment-delivery/testing.md).

### Wave 6: consumers and admin (parallel)

| Spec                | Can start                                                  | Blocked until                                                                                                                                                                       |
| ------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PL-009 Notification | domain rendering and recipient resolution, preferences     | consumer tasks 7.2 to 7.4 BLOCKED on PL-003, PL-004, PL-007 event schemas. Recipient model decision (PL-012 OD-07, F-15). Fulfillment consumers need the PL-008 schemas             |
| PL-010 Impact       | funnel state machine, role scoping, idempotent consumption | tasks 5.4, 5.5 (Fulfillment consumers) BLOCKED. The stated reason (PL-008 not specced) is stale, the real gate is PL-012 F-09 payload corrections. Task 7.1 needs PL-002 and PL-003 |
| PL-011 Admin        | read-model projections, case and restriction views         | 1.1 needs D9, adapters 9.2 to 9.5 need CR-ORG-3, CR-DON-1, CR-RES-1, CR-FUL-1, backfill 10.5 needs CR-ALL-1 in every service, screens 12.x need PL-001 and CR-FE-1                  |

### Wave 7: integration, security gates, release

| Work            | Tasks                                                                             | Blocked until                                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| PL-012 adoption | 7.4, 8.7, 8.8, 16, 17.1 to 17.3                                                   | PL-007, PL-004, PL-003, PL-006, PL-008, PL-010 implemented as real services. 17.x also needs UI or accepts API-level tests (PL-012 A-10, OD-14) |
| PL-013          | privacy and database verification tasks, container scan (9.2, 9.3), restore tests | 7.3 BLOCKED on PL-007, PL-008. 9.2 needs OD-05 (scan tool approval)                                                                             |
| PL-014          | signed release path                                                               | OD-11, OD-12, OD-18, OD-19 (accounts and certificates, none exist). Unsigned builds proceed                                                     |

## 4. What can run in parallel

| Group                         | Specs or tasks                                                                                                                                                 | Condition                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Independent now               | PL-005 (all but 7.x, 4.5, 3.5), PL-013 tooling tasks, PL-014 asset and release-profile tasks, PL-001 CUBA decision work                                        | spec approvals only                                                                                        |
| Pure domain layers            | PL-003, PL-004, PL-006, PL-007, PL-008, PL-009, PL-010 domain tasks (status machines, scoring, funnel, recipient resolution, idempotency, OTP hashing)         | each spec's tasks.md marks them "Depends on: none". No two specs write the same file                       |
| Same wave, different services | PL-004 with PL-006, PL-009 with PL-010 with PL-011                                                                                                             | no shared write targets, but all read the PL-012 catalog                                                   |
| Serialize                     | Any two tasks that write `libs/contracts/events/*`, `infrastructure/rabbitmq/definitions.json`, `libs/backend/common/src/*` or `apps/api-gateway/openapi.yaml` | shared files. PL-012 owns the generator and checker, so land catalog changes through PL-012 tasks 1 and 13 |
| Serialize by contract         | PL-007 with PL-008 event schemas, PL-004 with PL-006 and PL-007 snapshots                                                                                      | agree the PL-012 canonical shapes first, then both sides build against fixtures                            |

## 5. Contracts to finalize before implementation

| #   | Contract                                                                                                                                                                                                                                                                                                                                                        | Why it blocks                                                                   | Defined or proposed in                                     | Decision                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------- |
| C1  | Canonical event catalog and payloads (`DonationReserved` with `validatedDonationVersion`, `donorOrganizationId`, `collectionDeadline`, `DonationUpdated` with availability, correlation block on all Fulfillment events, `organizationType` on status events, `publicView`, new events `AccountStatusChanged`, `NoShowAppealSubmitted`, `NoShowAppealResolved`) | Producers and consumers currently disagree [F-02, F-05, F-09, F-10, F-16, F-17] | PL-012 design catalog                                      | PL-012 OD-01                                        |
| C2  | Reserve-time snapshots: `ReservabilitySnapshot`, `EligibilitySnapshot`, `eligibility/evaluate` request and response                                                                                                                                                                                                                                             | PL-004, PL-003, PL-006, PL-007 shapes differ [F-08]                             | PL-012 design, Internal API register                       | PL-012 OD-01                                        |
| C3  | Reservation completion and custody guard (`COMPLETED`, `custodyStartedAt`)                                                                                                                                                                                                                                                                                      | S1: completed reservations can expire [F-01]                                    | PL-012 CR-007-A, CR-007-B                                  | PL-012 OD-01                                        |
| C4  | Availability source of truth for Matching [F-04]                                                                                                                                                                                                                                                                                                                | version-space collision                                                         | PL-012 OD-05                                               | option A recommended                                |
| C5  | Inbox and outbox transaction contract and outbox row additions                                                                                                                                                                                                                                                                                                  | Every consumer depends on it [F-07, F-26]                                       | PL-012 design, FR-030 to FR-042                            | OD-19. Note: no PL-012 task covers FR-030 to FR-038 |
| C6  | Scope and audience catalog, scope naming                                                                                                                                                                                                                                                                                                                        | scopes differ across specs [F-22, C-08]                                         | PL-002 A1.5, PL-012                                        | PL-002 OD-16, PL-012 OD-18                          |
| C7  | Gateway route registry, including `/api/v1/audit`, `/api/v1/admin` and exact-path precedence for the two disclosure routes                                                                                                                                                                                                                                      | PL-002 R1 lacks them [F-19, C-05, C-06]                                         | PL-002 A1.4                                                | PL-012 OD-17, PL-011 OD-10                          |
| C8  | ADR-0002 disclosure design, `consentRecordId` on `PickupDetailsAuthorized`, grant TTL                                                                                                                                                                                                                                                                           | PL-007 and PL-008 cannot start without it                                       | ADR-0002, PL-008 OD-14                                     | Product Owner acceptance                            |
| C9  | `Image_Reference` issuance between Donation and AI                                                                                                                                                                                                                                                                                                              | AI image analysis cannot validate references [F-18]                             | PL-005 FR-090                                              | PL-012 OD-16                                        |
| C10 | `AuditEventRecorded` schema, `GET /internal/v1/audit-events` in every service                                                                                                                                                                                                                                                                                   | PL-011 backfill and search                                                      | PL-011 CR-CON-1, CR-ALL-1                                  | PL-011 OD-10, D9                                    |
| C11 | Notification recipient model                                                                                                                                                                                                                                                                                                                                    | no event carries user ids [F-15]                                                | PL-012 OD-07, PL-009 FR-004                                | PL-012 OD-07                                        |
| C12 | Internal API timeouts and error mapping, `UPSTREAM_*` codes                                                                                                                                                                                                                                                                                                     | reserve and disclosure must fail closed the same way                            | PL-012 design, PL-002 A1.6                                 | PL-012 OD-02, PL-002 OD-13                          |
| C13 | OpenAPI conventions: idempotency, pagination, error envelope, correlation header names                                                                                                                                                                                                                                                                          | every service                                                                   | `PL-001-PL-002-INTEGRATION-CONTRACT.md` sections 17 and 18 | already proposed, checked by PL-012 task 14         |
| C14 | System-initiated reservation cancellation policy                                                                                                                                                                                                                                                                                                                | donation cancelled or organization suspended with an active reservation [F-12]  | PL-012 OD-06                                               | decide before PL-007 task for CR-007-E              |
| C15 | Fulfillment failure effect on Reservation and Donation                                                                                                                                                                                                                                                                                                          | [N-01, N-02]                                                                    | PL-008 OD-10                                               | decide before PL-008 incident tasks                 |

Policy values (timeouts, OTP format, grant TTL, thresholds, catalogs, retention, signed-URL expiry) are not contracts. Each service must fail closed with `POLICY_NOT_CONFIGURED` until supplied (`business-rules.md`). They are listed as open decisions in the traceability document, section 8.

## 6. Blocked tasks and what blocks them

All tags come from the task files. "PO" means PO-APPROVAL.

| Spec   | Task                                         | Tag              | Blocked by                                                                                        |
| ------ | -------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------- |
| PL-002 | 23.3                                         | PO               | OD-13 (accept `UPSTREAM_INVALID_RESPONSE`)                                                        |
| PL-002 | 25.1                                         | BLOCKED          | PL-011 CR-CON-1 (`AuditEventRecorded` schema) [C-11]                                              |
| PL-003 | 3.5                                          | PO               | Prisma runtime client and adapter approval (OD-20)                                                |
| PL-003 | 4.1 to 4.3                                   | BLOCKED          | 3.5                                                                                               |
| PL-003 | 6.1, 6.2                                     | BLOCKED          | PL-002 tasks 3.2 and 13.1 (real middleware and verifier)                                          |
| PL-003 | 4.4, 14.4                                    | PO               | OD-17 (new events), OD-18 (gateway change requests)                                               |
| PL-003 | 7.4, 8.1, 8.2, 9.1, 10.1 to 10.3, 11.1, 11.2 | PO               | OD-10, OD-11, OD-08, OD-09, OD-03, OD-01, OD-02, OD-12, OD-05, OD-07 policy values                |
| PL-003 | 13.2                                         | BLOCKED          | ADR-0002 acceptance (OD-15)                                                                       |
| PL-004 | 3.5, 4.1 to 4.3                              | PO, BLOCKED      | Prisma approval (OD-17)                                                                           |
| PL-004 | 6.1, 6.2                                     | BLOCKED          | PL-002 tasks 3.2, 13.1                                                                            |
| PL-004 | 8.1, 9.1, 11.1, 4.4, 16.4                    | PO               | OD-04, OD-05, OD-06, OD-07, OD-15, OD-16                                                          |
| PL-004 | 15.3                                         | BLOCKED          | ADR-0002 acceptance (OD-14)                                                                       |
| PL-005 | 3.5, 14.3                                    | PO               | OD-01, OD-04 (real provider, values), gateway change request confirmation                         |
| PL-005 | 4.5                                          | BLOCKED          | Donation `Image_Reference` contract [F-18]                                                        |
| PL-005 | 7.1, 7.2                                     | BLOCKED          | OD-08 (Python JWKS library approval)                                                              |
| PL-006 | 6.1                                          | BLOCKED          | PL-002 `JwtServiceIdentityVerifier`                                                               |
| PL-006 | 7.2                                          | BLOCKED          | PL-004 concrete event schemas                                                                     |
| PL-006 | 8.1                                          | BLOCKED          | PL-003 bulk snapshot endpoint reachable                                                           |
| PL-006 | 11.4                                         | PO               | gateway route-policy entries accepted (OD-14)                                                     |
| PL-007 | 4.1, 4.5, 6.1, 6.3                           | BLOCKED          | Prisma approval, PL-004 and PL-006 internal routes, PL-002 middleware and verifier                |
| PL-007 | 4.4                                          | PO               | OD-10 (new stable codes, events)                                                                  |
| PL-008 | 4.1                                          | DONE             | Existing workspace Prisma dependencies; runtime client and transaction wrapper verified           |
| PL-008 | 4.5, 6.1                                     | DONE / LIVE GATE | Real auth/snapshot clients verified; private-location acceptance uses doubles pending ADR-0002    |
| PL-008 | 4.4                                          | DONE             | Authorized event contracts implemented and validated; optional consent reference remains additive |
| PL-009 | 4.1, 6.1                                     | BLOCKED          | PL-002 AuthProvider                                                                               |
| PL-009 | 7.2 to 7.4                                   | BLOCKED          | PL-003, PL-004, PL-007 event schemas published                                                    |
| PL-009 | 9.6, 10.3                                    | PO               | OD-02, OD-03 (taxonomy, defaults), OD-10 (gateway request)                                        |
| PL-010 | 5.4, 5.5                                     | BLOCKED          | Fulfillment event shapes. The recorded reason (PL-008 not specced) is stale. Gate is PL-012 F-09  |
| PL-010 | 7.1                                          | BLOCKED          | PL-002 middleware, PL-003 Membership_Snapshot internal route                                      |
| PL-011 | 1.1                                          | PO               | D9 (OD-01)                                                                                        |
| PL-011 | 7.1                                          | BLOCKED          | PL-002 middleware                                                                                 |
| PL-011 | 9.2 to 9.5                                   | BLOCKED          | CR-ORG-3, CR-DON-1, CR-RES-1, PL-008 plus CR-FUL-1                                                |
| PL-011 | 10.5                                         | BLOCKED          | CR-ALL-1                                                                                          |
| PL-011 | 11.3                                         | PO               | CR-GW-1                                                                                           |
| PL-011 | 12.2, 12.4, 12.5, 12.7                       | BLOCKED          | CR-ORG-1, CR-ORG-2, D9 outcome                                                                    |
| PL-012 | 3.1                                          | PO               | OD-19                                                                                             |
| PL-012 | 13.1                                         | PO               | OD-01                                                                                             |
| PL-012 | 7.4, 8.7, 8.8, 17.1 to 17.3                  | BLOCKED          | PL-003, PL-004, PL-006, PL-007, PL-008, PL-009, PL-010 built as real services                     |
| PL-013 | 7.3                                          | BLOCKED          | PL-007 and PL-008 delivered                                                                       |
| PL-013 | 9.2                                          | PO               | OD-05 (container scan tool)                                                                       |
| PL-013 | 9.3                                          | BLOCKED          | 9.2                                                                                               |
| PL-014 | signed builds                                | fail-closed path | OD-11, OD-12, OD-18, OD-19 (no store account or certificate exists)                               |

## 7. External dependencies

| Dependency                                                                                                                        | Needed by                                                                                                                                                                                                           | State                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CUBA ZIP archive                                                                                                                  | PL-001 tasks 50 to 52                                                                                                                                                                                               | Supplied, checksum-verified and inspected for historical decision-making. A3 supersedes CUBA adoption; OD-F21 remains unverified for any future use and does not block the clean-room layout. |
| ADR-0002 acceptance                                                                                                               | PL-007, PL-008 implementation start. PL-003 13.2, PL-004 15.3. PL-013 7.3                                                                                                                                           | Proposed                                                                                                                                                                                      |
| ADR-0003, ADR-0005, ADR-0006, ADR-0007 acceptance                                                                                 | PL-012 and all consumers                                                                                                                                                                                            | Proposed                                                                                                                                                                                      |
| ADR-0001 (hosting)                                                                                                                | PL-013 deployment tasks                                                                                                                                                                                             | Proposed. Supabase suitability (PostGIS, per-service roles, pooling with Prisma, Data API restriction) is not validated                                                                       |
| Product Owner approval of PL-001 to PL-014 spec sets                                                                              | every task                                                                                                                                                                                                          | not recorded                                                                                                                                                                                  |
| PL-012 OD-01, OD-19                                                                                                               | all consumers                                                                                                                                                                                                       | open                                                                                                                                                                                          |
| D9                                                                                                                                | PL-010, PL-011                                                                                                                                                                                                      | open                                                                                                                                                                                          |
| New packages needing approval                                                                                                     | Prisma runtime client and adapter (PL-003 OD-20, PL-004 OD-17), multipart parser, image re-encoder, Python JWKS library (PL-005 OD-08), real AI provider and SDK (PL-005 OD-01), container scan tool (PL-013 OD-05) | none installed                                                                                                                                                                                |
| Supabase project, buckets, credentials                                                                                            | PL-003, PL-004 storage, PL-008 evidence                                                                                                                                                                             | not provisioned. No cloud resource is provisioned without Product Owner approval                                                                                                              |
| Real AI provider and API key                                                                                                      | PL-005                                                                                                                                                                                                              | not selected                                                                                                                                                                                  |
| Push provider                                                                                                                     | PL-009, PL-014 (PL-014 OD-16)                                                                                                                                                                                       | not selected                                                                                                                                                                                  |
| Google Play account and Android keystore, Apple Developer Program, Windows and macOS signing                                      | PL-014 signed release                                                                                                                                                                                               | none exist                                                                                                                                                                                    |
| Brand assets                                                                                                                      | PL-001 OD-F15, PL-014 OD-20                                                                                                                                                                                         | placeholders                                                                                                                                                                                  |
| Reviewed Gujarati and Hindi text                                                                                                  | PL-001 OD-F5                                                                                                                                                                                                        | not supplied                                                                                                                                                                                  |
| Policy catalogs and values (food categories, tags, service-area limits, scoring weights, OTP, TTLs, thresholds, retention)        | PL-003 to PL-010                                                                                                                                                                                                    | not decided. Code fails closed                                                                                                                                                                |
| Product Owner decision on who builds donor, NGO, delivery, marketplace, reservation, fulfillment, notification and impact screens | the UI half of every workflow                                                                                                                                                                                       | no spec owns it [N-09]                                                                                                                                                                        |

## 8. Dependency risks

1. **Critical path is PL-002.** Eight specs block their authentication wiring on its middleware and service-identity tasks, which are mostly partial. Until it lands, each service can only run against the in-memory doubles.
2. **PL-012 touches accepted PL-000 code** (inbox, `AmqpConsumer.emit`, outbox). Nothing in PL-003 to PL-011 can write a correct consumer until task 3 lands and OD-19 is decided.
3. **The PL-007 and PL-008 event cycle** (F-01) means two specs must freeze their event schemas together. Treat them as one contract workstream even if the code is built in sequence.
4. **PL-012 tasks do not schedule the outbox relay changes** (FR-030 to FR-038, F-26). The ordering and advisory-lock fix has no task.
5. **No UI owner** for the user-facing flows. Without one the Playwright lifecycle tests in `testing.md` cannot run, and PL-012 falls back to API-level tests.
6. **Stale blockers** (PL-010 tasks 5.4, 5.5, "PL-003 delivered" wording in four specs) can send implementers to wait on work that does exist as a spec, or to assume code that does not exist. Treat the checkboxes and the repository, not the prose, as the state.
