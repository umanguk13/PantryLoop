# PL-000 Architecture and Specification Review Report

Date: 2026-11-24
Reviewer role: Product Owner / Solution Architect review of generated documents
Scope: `.kiro/steering/*` (8 files) and `.kiro/specs/pl-000-foundation/*` (3 files), checked against the PantryLoop Product & Architecture Blueprint v2.0 and the Product Owner answers given during PL-000 review.
Method: re-read every file, then ran text searches to confirm what is and is not present. Nothing was built or run. Application code does not exist yet.

## Revision 2 (2026-11-24): corrections applied

### Revised PL-000 readiness status: PASS (documents), waiting for Product Owner approval

Meaning: the corrected documents are consistent with each other and with the approved decisions, and are ready for the Product Owner to approve for execution. No PL-000 task has been executed. No code was written, no cloud resource was created and nothing was committed. The `.kiro` and `docs` folders are still untracked.

Verification run on the revised documents (script output, 2026-11-24):

- Every requirement R1 to R16 and every acceptance criterion A1 to A12 maps to at least one of the 24 tasks.
- The only remaining use of the British spelling "fulfilment" is the explanatory naming note in `coding-standards.md`.
- `tasks.md` contains no Angular, Capacitor or Electron work other than the move note, placeholder projects and ADR-0004.
- All requested security, matching, testing and tooling topics are present in the steering files, spec or ADRs (EXIF stripping, append-only audit, hashed OTP, no impersonation, Data API restriction, consent records, partial unique index, six matching checks, admin-assisted assignment, migration role, OpenAPI, LICENSE, `git ls-files .kiro`, correlation ID, Nx `project.json`).

What this status does not mean: nothing was built or tested. Proposals marked "(proposal)" are still not Product Owner decisions. ADR-0002 must be Accepted before PL-007 or PL-008, and the Supabase database choice must pass task 18 validation.

### Correction traceability (C1 to C14)

| #   | Correction                                                                                             | Files changed                                                                                                                                                             | Status                 |
| --- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| C1  | Move Angular, Capacitor, Electron and adapters to PL-001, keep placeholders                            | `tasks.md` (move note, task 4), `requirements.md` (Scope, R3, A12), `design.md` section 1, `structure.md`, `tech.md`                                                      | Done                   |
| C2  | Add missing tasks                                                                                      | `tasks.md`: outbox/inbox (7), metrics (6), AMQP correlation (11), OpenAPI (9), `.gitignore`, LICENSE, `.kiro` tracked (2), migration role (15, 16, 17), Python in Nx (13) | Done                   |
| C3  | Add failure modes, migration plan, test plan, file-change plan, inline tree                            | `design.md` sections 2, 20 to 23                                                                                                                                          | Done                   |
| C4  | Service matrix, REST ownership, event producers and consumers, projection events                       | `design.md` sections 4 to 6, `architecture.md`                                                                                                                            | Done (proposal)        |
| C5  | Migration versus runtime role, migrations location, Python in Nx                                       | `design.md` sections 4, 9, 10, `structure.md`, tasks 13, 15 to 17                                                                                                         | Done                   |
| C6  | Lifecycle ownership and saga, reservation-time validation, internal auth, no direct client-to-database | `architecture.md`, `design.md` sections 7 to 9, ADR-0003                                                                                                                  | Done (proposal)        |
| C7  | Consent, audit, storage, EXIF, OTP hashed, no impersonation, public/private location                   | `security.md`, `design.md` sections 10, 12, 16                                                                                                                            | Done                   |
| C8  | ADR for cross-service address disclosure                                                               | `docs/architecture/adr/0002-cross-service-address-disclosure.md`                                                                                                          | Done (status Proposed) |
| C9  | Matching checks, admin-assisted assignment, donor approval default                                     | `business-rules.md`, `security.md`                                                                                                                                        | Done                   |
| C10 | Testing additions                                                                                      | `testing.md` (AI, impact, privacy, messaging, lifecycle, database, E2E, OpenAPI)                                                                                          | Done                   |
| C11 | Label proposals, naming convention                                                                     | `coding-standards.md`, all documents normalized to `fulfillment`                                                                                                          | Done                   |
| C12 | Node 24 wording                                                                                        | `tech.md`, `requirements.md`                                                                                                                                              | Done                   |
| C13 | Stale text and open decisions                                                                          | `requirements.md`                                                                                                                                                         | Done                   |
| C14 | Hosting proposal, budget, alternatives, cost assumptions                                               | `docs/architecture/adr/0001-hosting-and-environment.md`, `design.md` section 17, `tech.md`                                                                                | Done (proposal)        |

Requested items outside the C list:

| Request                                                | Where                                    | Status                                                                             |
| ------------------------------------------------------ | ---------------------------------------- | ---------------------------------------------------------------------------------- |
| Exact pnpm pin                                         | `tech.md`, task 1                        | Documented. Pin value (12.5.1) is the installed version and is confirmed in task 1 |
| Private Supabase Storage buckets and signed-URL expiry | `security.md`, env inventory             | Done. Expiry value left to the owning spec                                         |
| OTP retry limits configurable                          | `security.md`, env inventory             | Done. No values set                                                                |
| Consolidated audit read model                          | `architecture.md`, `design.md`, ADR-0003 | Done as proposal. Host is open (D9)                                                |
| Hosting alternatives and cost assumptions              | ADR-0001                                 | Done. Prices are planning caps, not verified quotes                                |
| Review report update                                   | this section                             | Done                                                                               |

### Decisions

Resolved by the Product Owner: package manager (pnpm), Node 24, Python 3.13, AWS ap-south-1, budget currency and period (INR per month, 15,000 target, 20,000 ceiling), single-host demo, PL-000 versus PL-001 split, donor approval default, admin-assisted delivery assignment, `fulfillment` spelling (earlier D1 kept as Node 24 with a note that Node 26 is LTS, D2, D4, D5, D6, D8). D3 is resolved as "Supabase preferred, subject to validation".

Still open:

| ID  | Decision                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| D7  | Is the 15-minute fresh-setup target acceptable?                                                                                                |
| D9  | Host of the consolidated audit and dashboard read models. Proposal is the Impact Service, which widens its blueprint scope and needs approval. |
| D10 | License. A placeholder is used until chosen.                                                                                                   |
| D11 | Staging versus production under the budget (ADR-0001 options).                                                                                 |

### Things to know before approving

1. The naming decision changes blueprint event names by spelling (for example `FulfilmentPickedUp` becomes `FulfillmentPickedUp`). I applied it as instructed and documented the mapping in `coding-standards.md`.
2. The proposed event list adds 10 events that are not in the blueprint (design.md section 6, marked NEW). They are needed for projections and compensation.
3. The recommendation that Fulfillment owns location grants and serves `pickup-details` through gateway routing (ADR-0002) moves an endpoint away from its `/reservations` path prefix. It is a proposal.
4. ADRs 0004 to 0007 are planned (task 22), not yet written.
5. Task 18 creates a Supabase project and needs your separate approval.

---

## Review 1 (original findings, kept for history)

### Review 1 readiness status: PASS WITH CHANGES

No LOCKED decision is violated, and all 12 critical business rules are present. The documents are not ready to implement as written. Four things must be corrected first: PL-000 scope overlaps PL-001, three design items have no matching task, the cross-service lifecycle and address-disclosure design is undefined, and consent, audit ownership and the LICENSE/.gitignore items are missing. Corrections are listed in section 9. They are proposals and have not been applied.

---

## 1. Overall architecture review

The documents faithfully carry the locked stack and invariants. The weak area is the seams between services. The blueprint gives each service one owner for its data, and forbids cross-schema reads. Three of the most important rules cross those seams, and the documents do not yet say how:

1. Reservation must re-check donation availability at reservation time, but the Reservation Service may not read Donation tables.
2. Donation status (Published, Reserved, Completed) is changed by events from other services, with no declared owner of the overall lifecycle.
3. Exact addresses live with Donation or Organization, but `GET /reservations/{id}/pickup-details` is served by Reservation.

These must be resolved in the design before PL-007 and PL-008, and the principle should be fixed now in PL-000.

## 2. Steering files: consistency with the blueprint

| Blueprint item                                   | Where recorded                               | Result                                                      |
| ------------------------------------------------ | -------------------------------------------- | ----------------------------------------------------------- |
| Angular + TypeScript + Nx                        | tech.md, structure.md                        | Present                                                     |
| Angular PWA + Capacitor + Electron, one codebase | tech.md, structure.md                        | Present                                                     |
| Node + Express + TypeScript microservices        | tech.md, architecture.md                     | Present                                                     |
| Python + FastAPI AI service                      | tech.md, structure.md                        | Present                                                     |
| PostgreSQL + PostGIS + Prisma                    | tech.md                                      | Present. Raw-SQL-for-PostGIS rule is in design.md only      |
| Supabase Auth and Storage                        | tech.md, security.md                         | Present. Storage ownership and signed-URL rules are missing |
| Redis, RabbitMQ                                  | tech.md, architecture.md                     | Present. Redis use cases are not stated                     |
| Docker local development                         | tech.md, design.md                           | Present                                                     |
| Security, privacy, testing, coding standards     | security.md, testing.md, coding-standards.md | Present with gaps listed below                              |

Outdated or unlabelled items:

- tech.md says Node 24 "(LTS)". Per the Node release schedule (fetched 2026-11-24), Node 24 entered maintenance on 2026-10-20 and Node 26 became LTS on 2026-10-28. Node 24 is supported until 2028-04-30, so the Product Owner decision is valid, but "LTS" is imprecise and the dev machine already has Node 26. See decision D1.
- coding-standards.md states Zod, ruff and Asia/Kolkata as standards. None of these appear in the blueprint. They should be labelled as proposals (the design.md assumptions are labelled, the steering file is not).
- Steering has no per-service REST/event ownership table (see section 4).

## 3. Specification review: requirements, design and tasks agree?

Traceability findings, confirmed by search:

| Finding                              | Detail                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Design item with no task             | Design promises outbox/inbox helper interfaces in `libs/backend/common`. Task 5 does not create them.                                                                                                                                                                                                                             |
| Design item with no task             | Basic metrics endpoint is in the observability baseline. No task builds it.                                                                                                                                                                                                                                                       |
| Design item with no task             | Correlation ID propagation through RabbitMQ message headers. Acceptance A3 only tests HTTP.                                                                                                                                                                                                                                       |
| Requirement without a verifying task | R5 and the "contract validation" CI gate need OpenAPI validation. Task 4 only validates the two envelope schemas. No per-service OpenAPI stub or linter task exists.                                                                                                                                                              |
| Scope overlap                        | Tasks 12 to 14 (Angular shell, Capacitor, Electron, platform adapters) belong to PL-001 in the blueprint (section 17). R4 repeats this.                                                                                                                                                                                           |
| Stale text                           | requirements.md R1 says "Done in this change".                                                                                                                                                                                                                                                                                    |
| Missing spec sections                | Blueprint section 17 requires failure modes, migration plan, tests and a permission matrix in every spec. PL-000 has none of these (requirements have a verification plan, but no failure-mode section). Blueprint Appendix A also asks for a file-change plan and an inline repo tree. design.md points to structure.md instead. |
| Invented target                      | N1 (15-minute setup) is a number the blueprint does not give. It is marked a target, so it is acceptable, but it needs Product Owner sign-off.                                                                                                                                                                                    |
| Missing deliverables                 | No task for `.gitignore`, `LICENSE`, or confirming `.kiro` is not ignored. The blueprint requires a public repo with `.kiro` at the root and a license for submission.                                                                                                                                                            |

Counts that do agree: R1 to R10 and A1 to A6 each map to at least one task, the service count matches (gateway + 7 Node services + 1 Python), and tooling decisions are consistent across tech.md, requirements.md and tasks.md.

## 4. Critical business rules

Verified by reading the text and searching for each rule. "Rule stated" means the rule is written down. It does not mean implemented. Nothing is implemented.

| #   | Rule                                           | Stated in                                       | Result            | Gap                                                                                                                                                                  |
| --- | ---------------------------------------------- | ----------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | One active reservation per donation            | architecture.md, business-rules.md              | Stated            | No mention of how it is enforced. Recommend an explicit partial unique index on `donation_id` for active statuses inside Reservation's schema, plus the transaction. |
| 2   | One NGO gets the whole donation                | architecture.md, business-rules.md              | Stated            | None                                                                                                                                                                 |
| 3   | Self-pickup and delivery partner               | business-rules.md                               | Stated            | Phase 1 allows admin-assisted delivery assignment. That is not in steering.                                                                                          |
| 4   | No exact address in public marketplace         | security.md, testing.md                         | Stated and tested | None                                                                                                                                                                 |
| 5   | Address access purpose-bound and authorized    | security.md, architecture.md                    | Stated            | No consent record model (0 hits for "consent"). Donor approval default is a policy choice not in the open-decisions list.                                            |
| 6   | Operators see only assigned tasks              | security.md, testing.md                         | Stated and tested | None                                                                                                                                                                 |
| 7   | Pickup and receipt require verification        | business-rules.md, architecture.md              | Stated            | OTP/evidence details are correctly open. OTP storage (hashed, not plaintext) is not stated.                                                                          |
| 8   | Quantity reconciliation                        | business-rules.md                               | Stated            | None                                                                                                                                                                 |
| 9   | Only verified completed counts as impact       | business-rules.md, architecture.md              | Stated            | testing.md has no explicit impact acceptance test.                                                                                                                   |
| 10  | AI cannot certify safety or decide eligibility | business-rules.md, architecture.md, security.md | Stated            | testing.md has no AI acceptance tests (schema, uncertainty, timeout fallback).                                                                                       |
| 11  | Matching deterministic and explainable         | business-rules.md, architecture.md              | Stated            | The list of mandatory eligibility checks from the blueprint is not enumerated (service area, category, capacity, handling/storage, readiness, deadline).             |
| 12  | Concurrency-safe reservation                   | architecture.md, testing.md                     | Stated and tested | See rule 1.                                                                                                                                                          |

## 5. Microservice architecture check

The blueprint requires each service to have the attributes below. This table shows what the PL-000 documents define today. A "No" means PL-000 does not define it yet and it is deferred to the owning spec, or needs a PL-000 decision where marked.

| Service               | Responsibility | Data/schema owner                                        | REST contract | Events                 | Authn/z                                           | Errors, logs     | Tests / deploy           |
| --------------------- | -------------- | -------------------------------------------------------- | ------------- | ---------------------- | ------------------------------------------------- | ---------------- | ------------------------ |
| API Gateway           | Yes            | n/a (no domain data)                                     | Standard only | n/a                    | Token validation named, design deferred to PL-002 | Yes (common lib) | Dockerfile task          |
| Organization          | Yes            | Yes (schema + role)                                      | No (PL-003)   | No producer list       | Deferred (PL-002)                                 | Yes              | Dockerfile task          |
| Donation              | Yes            | Yes                                                      | No (PL-004)   | No                     | Deferred                                          | Yes              | Dockerfile task          |
| Matching              | Yes            | Yes                                                      | No (PL-006)   | No consumed-event list | Deferred                                          | Yes              | Dockerfile task          |
| Reservation           | Yes            | Yes                                                      | No (PL-007)   | No                     | Deferred                                          | Yes              | Dockerfile task          |
| Fulfilment & Delivery | Yes            | Yes                                                      | No (PL-008)   | No                     | Deferred                                          | Yes              | Dockerfile task          |
| Notification          | Yes            | Yes                                                      | No (PL-009)   | No consumed-event list | Deferred                                          | Yes              | Dockerfile task          |
| Impact                | Yes            | Yes                                                      | No (PL-010)   | No                     | Deferred                                          | Yes              | Dockerfile task          |
| AI Intelligence       | Yes            | Yes (own analysis records, schema not created in PL-000) | No (PL-005)   | n/a                    | Deferred                                          | Yes (skeleton)   | Dockerfile + pytest task |

Boundary enforcement:

- No direct table access across services: stated in architecture.md. Enforced in PL-000 by per-service DB roles (task 9, test task 10) and Nx tags (task 3). Good.
- Gap: the AI service is outside the Nx graph. The Nx boundary lint cannot see it. State how it is wired into `nx affected` (for example a `project.json` with run-commands targets).
- Gap: migration role versus runtime role. One role per schema is defined. Prisma migrations need DDL rights, and runtime services should not have them. Add a separate migration role per schema.
- Gap: the blueprint tree has both `database/{service}` and Prisma inside each service. Where migrations live is undefined.

Proposed event ownership (proposal only, the blueprint lists event names but not producers):

| Producer     | Events                                                                                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Organization | OrganizationVerified, OrganizationSuspended                                                                                                                                                        |
| Donation     | DonationPublished, DonationPaused                                                                                                                                                                  |
| Reservation  | DonationReserved (name from blueprint; ownership needs confirmation), ReservationExpired, ReservationCancelled, PickupDetailsAuthorized                                                            |
| Fulfilment   | DeliveryTaskAssigned, DeliveryTaskReassigned, FulfilmentPickedUp, FulfilmentDelivered, RecipientReceiptConfirmed, DonationCompleted, QuantityDiscrepancyReported, IncidentOpened, IncidentResolved |

Missing events that Matching and Reservation need to build projections (NGO profile/capability changes, donation edits, donation availability changes) are not in the blueprint list and must be added.

## 6. Repository structure review

| Need                    | Covered | Note                                                                                               |
| ----------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| Angular frontend        | Yes     | `apps/frontend/web` and libs                                                                       |
| Capacitor mobile        | Yes     | `apps/frontend/mobile`                                                                             |
| Electron desktop        | Yes     | `apps/frontend/desktop`                                                                            |
| API Gateway             | Yes     | `apps/api-gateway`                                                                                 |
| Node services           | Yes     | `apps/services/*`                                                                                  |
| Python AI service       | Yes     | `services/ai-intelligence-service` (top-level `services/`, not under `apps/`, as in the blueprint) |
| Shared contracts        | Yes     | `libs/contracts`                                                                                   |
| Docker/infrastructure   | Yes     | `infrastructure/*`, root `docker-compose.yml`                                                      |
| Kiro steering and specs | Yes     | `.kiro/*`                                                                                          |

Issues: `database/` versus per-service Prisma is ambiguous (see section 5). Root files (`nx.json`, `package.json`, `.gitignore`, `.env.example`, `LICENSE`) appear in the blueprint tree and only partly in tasks. Names mix "fulfillment" (folders, schema) and "Fulfilment" (blueprint prose, event names). Pick one convention. Proposal: `fulfillment` in code and paths, event names exactly as in the blueprint.

## 7. Security and privacy gaps

| ID  | Severity | Gap                                                                                                                                                                                                                                               |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | High     | Cross-service address disclosure is undefined. The service that holds exact location, the service that serves pickup-details, and the grant owner are three different decisions. Needs an ADR before PL-007.                                      |
| S2  | High     | No consent record model in steering or spec. The blueprint requires user, purpose, policy version and timestamp for each disclosure.                                                                                                              |
| S3  | High     | Service-to-service identity and internal authorization are not described. If services trust the gateway blindly, a compromised or misrouted call bypasses the checks the blueprint requires on every request.                                     |
| S4  | Medium   | Audit ownership. Admin navigation includes a cross-service "Audit History" and "Privacy Access/Audit". No service owns an audit trail across services and no append-only rule is stated.                                                          |
| S5  | Medium   | Supabase Storage. Image upload ownership, signed-URL expiry, private versus public buckets and EXIF/GPS stripping are not addressed. Photos can leak a private location.                                                                          |
| S6  | Medium   | Clients must never talk to the database directly. If Supabase client libraries are used from Angular, row-level security would become an authorization path the blueprint does not describe. State that all data access goes through the gateway. |
| S7  | Medium   | OTP storage. State that OTPs are stored hashed, with attempt limits (values stay open decisions).                                                                                                                                                 |
| S8  | Low      | Migration role versus runtime role (section 5).                                                                                                                                                                                                   |
| S9  | Low      | Admin impersonation or support access is not mentioned. Default stance should be none.                                                                                                                                                            |

## 8. Business-rule and requirement gaps

- B1. No lifecycle ownership. Donation, Reservation and Fulfilment each change parts of the donation lifecycle. The documents do not say which service owns each status or how events keep them consistent (saga/choreography). Needs the "transition matrix and actor matrix", which the blueprint already marks as a design-in-spec item.
- B2. Reservation-time re-validation with only local data. Reservation needs a local projection of donation availability and NGO eligibility. Because it is eventually consistent, the design must say what is checked synchronously (for example a REST call to Donation at reserve time) and what is trusted from a projection.
- B3. Donor approval default before releasing a self-pickup address ("recommended default" in the blueprint) is a policy decision not on the open-decisions list.
- B4. Admin and dashboard read paths. Admin Overview and role dashboards need data from several services. Choice between gateway composition and Impact projections is open.
- B5. Matching mandatory eligibility checks are not enumerated in steering.
- B6. Phase 1 admin-assisted delivery assignment is allowed by the blueprint but not recorded.
- B7. Missing test coverage statements: impact acceptance, AI acceptance, and e2e for the full donor-to-impact flow are named in the blueprint but absent from testing.md.
- B8. Open-decisions list in requirements.md is correct but omits: donor approval default (B3), backup and restore targets, and the Node 24 versus Node 26 reconfirmation.

## 9. Recommended documentation corrections (proposed, not applied)

Each item names the file to change. None changes a locked decision.

| #   | File                          | Change                                                                                                                                                                                                                          |
| --- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | tasks.md, requirements.md     | Move tasks 12 to 14 and R4 to PL-001. Keep one placeholder Angular app target in PL-000 so Nx has something to build. Alternative: keep them and tell Kiro PL-000 covers PL-001's scaffolding. Needs Product Owner choice (D2). |
| C2  | tasks.md                      | Add: outbox/inbox interfaces and tests (task 5); metrics endpoint; RabbitMQ correlation header propagation test; OpenAPI stub plus linter per service in CI; `.gitignore`, `LICENSE`, confirm `.kiro` is tracked.               |
| C3  | design.md                     | Add sections: failure modes, migration plan, tests, file-change plan, inline repo tree.                                                                                                                                         |
| C4  | design.md, architecture.md    | Add the service matrix and proposed event ownership from section 5, with the missing projection events. Mark as proposal.                                                                                                       |
| C5  | design.md                     | Add migration role versus runtime role. Decide where migrations live (`database/` versus per-service Prisma). Add AI service wiring into Nx.                                                                                    |
| C6  | architecture.md               | Add principles: lifecycle ownership and saga approach (B1, B2); services re-verify identity and do not blindly trust the gateway (S3); clients never access the database directly (S6).                                         |
| C7  | security.md                   | Add consent records (S2), audit-trail ownership and append-only rule (S4), storage rules and EXIF stripping (S5), OTP stored hashed (S7), no admin impersonation by default (S9).                                               |
| C8  | New ADR (to write in task 18) | Address disclosure across services (S1).                                                                                                                                                                                        |
| C9  | business-rules.md             | Enumerate mandatory eligibility checks (B5); record admin-assisted delivery assignment for Phase 1 (B6); add donor approval default as an open decision (B3).                                                                   |
| C10 | testing.md                    | Add impact acceptance, AI acceptance and end-to-end flow tests (B7).                                                                                                                                                            |
| C11 | coding-standards.md           | Label Zod, ruff and Asia/Kolkata as proposals. Add the fulfillment/Fulfilment naming convention.                                                                                                                                |
| C12 | tech.md                       | Change "Node.js: 24 (LTS)" to "Node.js 24 (maintenance LTS since 2026-10-20)" until D1 is decided.                                                                                                                              |
| C13 | requirements.md               | Remove "Done in this change" text. Add the open decisions D1 to D5 below.                                                                                                                                                       |
| C14 | design.md                     | Hosting proposal: add that two environments (staging and production) plus backups must fit the budget, and that the AWS-versus-Supabase choice for the database is open (D3).                                                   |

## 10. Unresolved Product Owner decisions

| ID  | Decision                                                                                                                                                                        | Why it matters                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Keep Node 24 (maintenance since 2026-10-20, supported to 2028-04-30) or move to Node 26 (LTS since 2026-10-28)? Your decision was Node 24. I have kept it.                      | Node 26 is already on the dev machine and is the active LTS. Framework support (Angular, Nx, Prisma) for Node 26 is unverified.  |
| D2  | Does PL-000 include Angular/Capacitor/Electron skeletons, or only the Nx workspace plus a placeholder (leaving the rest to PL-001)?                                             | Scope and effort.                                                                                                                |
| D3  | Database host: Supabase Postgres (Mumbai) or Amazon RDS in ap-south-1?                                                                                                          | The prompt said AWS. Supabase is a third-party provider. Per-service roles and PostGIS must be confirmed on whichever is chosen. |
| D4  | Budget currency and period: INR per month assumed.                                                                                                                              | Decides whether staging plus production plus backups are affordable.                                                             |
| D5  | Is a single host running Docker Compose acceptable for the hackathon deployment, given the blueprint's "independently deployable containers" and staging/production separation? | Cost versus isolation.                                                                                                           |
| D6  | Donor approval before address release: required by default or optional?                                                                                                         | Core privacy behaviour (blueprint says "recommended default").                                                                   |
| D7  | Is a 15-minute fresh-setup target acceptable?                                                                                                                                   | N1 in requirements.                                                                                                              |
| D8  | Naming convention for fulfillment/Fulfilment.                                                                                                                                   | Consistency across code and events.                                                                                              |

Items the blueprint reserves for later specs (timeouts, cancellation windows, OTP rules, evidence, food categories, distance rules, matching weights, incident workflow, retention, notification scope, SLOs, transition matrix) are correctly unset in the documents.

## 11. Conclusion

Status: **PASS WITH CHANGES**.

What passed: stack fidelity, all 12 critical rules present, service decomposition, repository structure, and tooling decisions. What must change before implementation starts: C1 to C3 and C6 to C8. The rest can be applied with the same approval. After approval and the answers to D1 to D3 and D5, PL-000 becomes ready to implement. Implementation is not started.
