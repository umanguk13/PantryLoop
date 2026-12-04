# PantryLoop Event Catalog

Status: Proposed. Documentation only. This catalog lists every event the specs PL-000 to PL-012 publish, propose or consume, with producer, consumers, schema and version, key, sensitivity, idempotency and retry rules. It edits no spec and creates no schema file. No event schema file exists yet (`libs/contracts/events` holds a README only, PL-012 A-06), so the specs are the only contract source.

Companion documents: `PANTRYLOOP-SERVICE-OWNERSHIP-MATRIX.md`, `PANTRYLOOP-DATA-OWNERSHIP-MATRIX.md`, `PANTRYLOOP-API-CONTRACT-CATALOG.md`, `PANTRYLOOP-CROSS-SERVICE-INTEGRATION-MAP.md`.

Sources, in this order of authority for event shapes: each producing spec's event requirements (PL-003 EVT-001 to EVT-008, PL-004 EVT-001 to EVT-010, PL-007 EVT-001 to EVT-008, PL-008 EVT-001 to EVT-007, PL-006 EVT-001 to EVT-006, PL-009 inventory, PL-010 EVT-001 to EVT-006, PL-011 EVT-001 to EVT-006), the PL-000 design "Events: producers and consumers" table, ADR-0003 and ADR-0007, and the PL-012 canonical catalog (design "Catalog content: the canonical event list"), which applies the PL-012 Findings register recommendations and is itself Proposed. Where PL-012 differs from a producing spec, both are shown and the difference is a finding.

## 1. Common contract

| Aspect | Rule | Source IDs |
|---|---|---|
| Envelope | `eventId`, `eventType`, `schemaVersion`, `occurredAt`, `correlationId`, `causationId`, `producer`, `aggregateId`, `payload`. Schema `libs/contracts/schemas/event-envelope.schema.json` (exists). | `architecture.md`; PL-000 design "Contracts" |
| Payload schema and version | One JSON Schema per event at `libs/contracts/events/<EventType>.v1.schema.json`, `schemaVersion` 1, validated before the Outbox write and on consumption. Strict (`additionalProperties: false`) per PL-012. Fixtures in `libs/contracts/events/fixtures/`. **No schema file exists yet.** | PL-003 EVT-004; PL-004 EVT-004; PL-012 FR-001, design Data Models |
| Compatibility | Additive changes within a `schemaVersion`. A breaking change bumps the version and both run during a deprecation window. The window length is undecided (PL-012 OD-03). An unsupported version is dead-lettered at once. | PL-000 design "Contracts"; PL-012 FR-012, FR-044 |
| Message key | `aggregateId` of the producing aggregate in the envelope. AMQP `messageId` equals `eventId`, AMQP `type` equals `eventType` (PL-012 FR-025). RabbitMQ gives no key-based ordering. | PL-012 FR-025, FR-050 |
| Exchange and routing | Topic exchange `pantryloop.events`. Routing key equals `eventType` (generator `tools/scripts/rabbitmq/generate-definitions.mjs`). One durable quorum queue per consumer `<consumer>.events`, one binding per consumed `eventType`. Dead letters go through `pantryloop.events.dlx` to `<queue>.dlq`. PL-012 proposes an alternate exchange `pantryloop.events.unroutable` with queue `unroutable.events`. | PL-000 design "Local development"; PL-012 FR-020 to FR-027 |
| Correlation | HTTP `x-correlation-id` becomes AMQP header `correlationId` and envelope `correlationId`. A consumer copies it into its logs and into every event it emits. `causationId` of an emitted event is the consumed `eventId`. | `coding-standards.md`; PL-012 FR-047, FR-048 |
| Publication | Transactional outbox: the row is written in the same transaction as the state change. A relay publishes at least once after commit with publisher confirms. | ADR-0007; PL-012 FR-030 to FR-038 |
| Consumption | Inbox row `(eventId, consumer)` written in the same transaction as the effect (PL-012 FR-040, fixing F-07). A duplicate is acknowledged with no effect. | ADR-0007; PL-012 FR-040, FR-046 |
| Retry and DLQ | Transient failure: bounded retry with exponential backoff and full jitter, then dead-letter. Permanent failure (schema-invalid, forbidden field, unsupported version): dead-letter at once, no Inbox row. A message redelivered after repeated consumer crashes is dead-lettered by `x-delivery-limit`. DLQ replay keeps the original `eventId` and `correlationId` and is capped. | PL-012 FR-043 to FR-045, FR-023, FR-093 |
| Retry numbers (proposal, not accepted) | `CONSUMER_MAX_RETRIES` 4 (five attempts), `CONSUMER_BACKOFF_MS` 500 doubling with 8000 ms cap, prefetch 10 (1 on order-sensitive queues), `x-delivery-limit` 10, `OUTBOX_POLL_INTERVAL_MS` 1000, relay batch 50, `OUTBOX_LAG_DEGRADED_MS` 30000, unroutable TTL 7 days, DLQ replay maximum 3. Placeholders only in `.env.example` until PL-012 OD-02 is accepted. | PL-012 OD-02, A-03 |
| Sensitivity | No event, fixture, outbox row, DLQ message, log or audit record carries an exact address, private coordinate, contact person, phone, email, free-text reason, OTP material or signed URL. Opaque user and organization IDs are allowed. Enforced by `libs/contracts/src/private-data-guard.ts` (`findPrivateData`) over every fixture and every outgoing payload. | `security.md`; PL-012 PRV-001; PL-003 EVT-005; PL-004 EVT-005; PL-007 EVT-006; PL-008 EVT-006 |
| Projection ordering | Three categories per event (PL-012 FR-056). OWNER_VERSION: apply only if `aggregateVersion` is strictly greater than stored. CROSS_AGGREGATE_GUARDED: guard by referenced identifier and target state, never compare a foreign version with the consumer's own. ADDITIVE_RECORD: Inbox dedup only. | PL-012 FR-050 to FR-056 |
| Saga style | Choreography with compensation, no orchestrator. Each service changes only its own aggregate. Only Fulfillment emits `DonationCompleted`. | ADR-0003 sections 1, 2; PL-012 FR-070 to FR-087 |

Consumer queue names used in this document: `matching`, `donation`, `reservation`, `fulfillment`, `notification`, `impact` (consumer `impact-service`) and the Impact admin read model (conditional on D9, consumer name inconsistent across PL-012, see EC-06).

## 2. Event register

Legend. "Declared consumers" are the consumers named in the consuming specs' own event requirements. "PL-012 canonical consumers" are the consumers in the PL-012 canonical catalog. "ADMIN" is the Impact admin read model (PL-011, conditional on D9). "NOTIF" is the Notification Service. Ordering is the PL-012 category: OV = OWNER_VERSION, CAG = CROSS_AGGREGATE_GUARDED, AR = ADDITIVE_RECORD. Producer spec column gives the spec that declares the event. A "none" in declared consumers means no consuming spec lists it.

### 2.1 Organization events (producer `organization`, PL-003)

| # | Event | Producer spec | Declared consumers (spec) | PL-012 canonical consumers | Ord. | Flags |
|---|---|---|---|---|---|---|
| 1 | `OrganizationRegistered` | PL-003 EVT-003 (OD-17 new) | none | none (`expectedUnroutable`) | AR | No consumer (F-24) |
| 2 | `OrganizationPublicProfileChanged` | PL-003 EVT-003 (new) | none. PL-003 design says "Notification, Matching (display name)" but PL-006 and PL-009 do not consume it. | none (`expectedUnroutable`) | OV | No consumer (F-24, EC-04) |
| 3 | `OrganizationVerified` | PL-003 EVT-003, blueprint | PL-006, PL-009, PL-011 | matching, notification | OV | Canonical omits ADMIN (EC-01) |
| 4 | `OrganizationRejected` | PL-003 EVT-003 (new) | PL-009, PL-011 | notification | AR | Canonical omits ADMIN (EC-01) |
| 5 | `OrganizationSuspended` | PL-003 EVT-003, blueprint | PL-004, PL-006, PL-008, PL-009, PL-010, PL-011 | matching, donation, reservation, fulfillment, notification | OV | PL-007 declares no consumption although PL-012 and PL-000 bind `reservation` (F-12). Canonical omits impact and ADMIN (EC-01, EC-02). Payload lacks `organizationType` (F-17). |
| 6 | `OrganizationReactivated` | PL-003 EVT-003 (new) | PL-004, PL-009, PL-010, PL-011 | matching, donation, notification | OV | PL-006 does not consume it, so a reactivated NGO stays suspended in discovery (F-17). Canonical omits impact and ADMIN. |
| 7 | `AccountStatusChanged` | **None.** Proposed by PL-011 CR-ORG-3 and PL-012 | PL-011 | ADMIN | AR | **No producer spec** (EC-03) |
| 8 | `VerificationSubmitted` | PL-003 EVT-003 (new) | PL-011 | ADMIN | AR | |
| 9 | `NgoCapabilitiesChanged` | PL-003 EVT-003, PL-000 | PL-006 | matching | OV | |
| 10 | `OrganizationServiceAreaChanged` | PL-003 EVT-003, PL-000 | PL-006 | matching | OV | |
| 11 | `MembershipChanged` | PL-003 EVT-003, PL-000 | PL-008, PL-009 | reservation, fulfillment, notification | AR | PL-007 declares no consumption although PL-012 and PL-000 bind `reservation`. Notification cannot resolve recipients from it (F-15). |

### 2.2 Donation events (producer `donation`, PL-004)

| # | Event | Producer spec | Declared consumers (spec) | PL-012 canonical consumers | Ord. | Flags |
|---|---|---|---|---|---|---|
| 12 | `DonationPublished` | PL-004 EVT-003 | PL-006, PL-009, PL-010 | matching, impact, notification | OV | Payload lacks the public block that Matching and Impact read (F-10) |
| 13 | `DonationUpdated` | PL-004 EVT-003 (proposal) | PL-006, PL-007, PL-011 | matching, reservation, fulfillment, impact | OV | Canonical adds `availabilityStatus` (F-05). Fulfillment and Impact do not declare consumption (F-13, CR-008-D). Canonical omits ADMIN. |
| 14 | `DonationPaused` | PL-004 EVT-003, blueprint | PL-006, PL-008, PL-009, PL-011 | matching, reservation, fulfillment, notification | OV | PL-007 declares no status effect. Canonical omits ADMIN. `holdKind` against `holdType` (F-16). |
| 15 | `DonationCancelled` | PL-004 EVT-003 (proposal) | PL-006, PL-007, PL-008, PL-009, PL-010, PL-011 | matching, reservation, fulfillment, notification, impact | OV | PL-007 records it for display only (F-12). PL-011 consumes it but canonical and the PL-012 topology prose omit ADMIN (EC-01). |
| 16 | `DonationExpired` | PL-004 EVT-003 (proposal) | PL-006, PL-007, PL-010 | matching, reservation, impact | OV | |
| 17 | `ReservationRejectedByDonation` | PL-004 EVT-003, PL-000 (compensation) | PL-007, PL-009 | reservation, notification, impact | CAG | Impact does not declare consumption, so a rejected reservation stays counted (F-03). PL-007 sets `REJECTED` and emits nothing. |

### 2.3 Reservation events (producer `reservation`, PL-007)

| # | Event | Producer spec | Declared consumers (spec) | PL-012 canonical consumers | Ord. | Flags |
|---|---|---|---|---|---|---|
| 18 | `DonationReserved` | PL-007 EVT-003 (blueprint name, PL-000 proposes Reservation as producer) | PL-004, PL-006, PL-009, PL-010 | donation, matching, impact, notification | CAG | Payload lacks `validatedDonationVersion`, `donorOrganizationId`, `collectionDeadline` (F-02). Canonical table still lists `matching` while F-04 removes it (EC-02). |
| 19 | `ReservationAccepted` | PL-007 EVT-003 (PL-000 NEW) | PL-008, PL-009 | fulfillment, notification | CAG | |
| 20 | `ReservationExpired` | PL-007 EVT-003, blueprint | PL-004, PL-008, PL-009, PL-010 | donation, matching, fulfillment, notification, impact | CAG | Canonical lists `matching` while F-04 removes it (EC-02). Fires for a completed donation until F-01 is applied. |
| 21 | `ReservationCancelled` | PL-007 EVT-003, blueprint | PL-004, PL-008, PL-009, PL-010, PL-011 | donation, matching, fulfillment, notification, impact | CAG | Canonical lists `matching` (EC-02) and omits ADMIN (EC-01). Carries `noShow`. |
| 22 | `PickupDetailsAuthorized` | PL-007 EVT-003, blueprint | PL-008, PL-009 | fulfillment, notification | AR | Carries no address (ADR-0002). |
| 23 | `NoShowAppealSubmitted` | **None.** Proposed by PL-011 CR-RES-1 and PL-012 | PL-011 | ADMIN | AR | **No producer spec** (EC-03) |
| 24 | `NoShowAppealResolved` | **None.** Proposed by PL-011 CR-RES-1 and PL-012 | PL-011 | ADMIN | AR | **No producer spec** (EC-03) |

### 2.4 Fulfillment events (producer `fulfillment`, PL-008)

| # | Event | Producer spec | Declared consumers (spec) | PL-012 canonical consumers | Ord. | Flags |
|---|---|---|---|---|---|---|
| 25 | `PickupDetailsRevoked` | PL-008 EVT-003 | none (PL-009 defers it) | notification | AR | No declared consumer (EC-04) |
| 26 | `DeliveryTaskCreated` | PL-008 EVT-003 (OD-14 new) | none | none (`expectedUnroutable`) | AR | No consumer (F-24) |
| 27 | `DeliveryTaskAssigned` | PL-008 EVT-003 | none (PL-009 defers it) | notification | AR | Lacks `donationId`, `reservationId` (F-09). PL-010 stores `deliveryOrganizationId` but does not consume it. |
| 28 | `DeliveryTaskReassigned` | PL-008 EVT-003 | none | notification | AR | Same payload gap (F-09). Not in PL-009's deferred list either. |
| 29 | `FulfillmentPickedUp` | PL-008 EVT-003, blueprint | PL-010 (PL-009 defers it) | reservation, impact, notification | CAG | Reservation needs it to set `custodyStartedAt` (F-01). Lacks `donationId`, `reservationId`, `fulfillmentMode` (F-09). |
| 30 | `FulfillmentDelivered` | PL-008 EVT-003, blueprint | PL-010 (PL-009 defers it) | impact, notification | CAG | Delivery alone never completes or counts as impact (PL-012 FR-087). |
| 31 | `RecipientReceiptConfirmed` | PL-008 EVT-003, blueprint | PL-010 (PL-009 defers it) | reservation, impact, notification | CAG | Field `recipientReceivedQuantity` against PL-010 `confirmedQuantity` (F-09). |
| 32 | `QuantityDiscrepancyReported` | PL-008 EVT-003, blueprint | PL-010, PL-011 (PL-009 defers it) | impact, notification | AR | Payload `previousQuantity`, `declaredQuantity`, `stage` against PL-010 `correctedQuantity`, `reasonCode` (F-09). Canonical omits ADMIN. |
| 33 | `VerifiedQuantityCorrected` | PL-008 EVT-003 (OD-14 new) | none | impact | AR | Producer-only in the specs. Impact does not declare consumption (F-09, SO-06). |
| 34 | `DonationCompleted` | PL-008 EVT-003, blueprint | PL-004, PL-006, PL-010 (PL-009 defers it) | donation, reservation, impact, notification | CAG | Only Fulfillment emits it. Reservation declares no consumption (F-01). Canonical row text lists matching "(removed)" under F-04. |
| 35 | `IncidentOpened` | PL-008 EVT-003, blueprint | PL-004, PL-011 (PL-009 defers it) | donation, reservation, notification, ADMIN | AR | Lacks `donationId`, `reservationId`, `organizationId`, optional `severity` (F-09, F-16). PL-007 declares no consumption. |
| 36 | `IncidentResolved` | PL-008 EVT-003, blueprint | PL-004, PL-011 (PL-009 defers it) | donation, reservation, notification, ADMIN | AR | Same. |

### 2.5 Cross-cutting event

| # | Event | Producer spec | Declared consumers (spec) | PL-012 canonical consumers | Ord. | Flags |
|---|---|---|---|---|---|---|
| 37 | `AuditEventRecorded` | Every producer: Gateway (PL-002 R28, R59), PL-003, PL-004, PL-006 (EVT-004), PL-007, PL-008, PL-009 (DO-004), PL-010 (EVT-003), PL-011 (EVT-002). PL-005 does not produce it. | PL-011 only | ADMIN | AR | Host undecided (D9). Field sets differ between producers (F-16). Gateway has no publisher yet (C-11). No AI producer (SO-11). |

PL-012 EVT-002 states the catalog covers 34 event types from PL-003, PL-004, PL-007, PL-008 and `AuditEventRecorded`, plus three proposed by PL-011. The register above lists 37 rows, which matches 34 plus 3.

## 3. Canonical payload contracts (PL-012 design, Proposed)

Key fields only. A field in **bold** is added or changed by a PL-012 finding resolution. For fields unchanged from the originating spec, use that spec's design (PL-003 "Event payloads", PL-004 "Event payloads"). `aggregateVersion` is present in every event and is the producer's own aggregate version (PL-003 EVT-002, PL-004 EVT-002, PL-007 EVT-002, PL-008 EVT-002).

| Event | Canonical key fields | Opaque user ID present |
|---|---|---|
| `OrganizationRegistered` | organizationId, organizationType, aggregateVersion, registeredByUserId | yes |
| `OrganizationPublicProfileChanged` | organizationId, aggregateVersion, displayName | no |
| `OrganizationVerified` | organizationId, **organizationType**, aggregateVersion | no |
| `OrganizationRejected` | organizationId, aggregateVersion, verificationCaseId | no |
| `OrganizationSuspended` | organizationId, **organizationType**, aggregateVersion, previousStatus | no |
| `OrganizationReactivated` | organizationId, **organizationType**, aggregateVersion, restoredStatus | no |
| `AccountStatusChanged` | userId, aggregateVersion, status (`ACTIVE` or `DISABLED`) | yes |
| `VerificationSubmitted` | organizationId, verificationCaseId, aggregateVersion, attemptNumber | no |
| `NgoCapabilitiesChanged` | organizationId, aggregateVersion, capabilityVersion, codes | no |
| `OrganizationServiceAreaChanged` | organizationId, aggregateVersion, activeServiceAreaIds | no |
| `MembershipChanged` | organizationId, userId, role, action (`ADDED`, `ROLE_CHANGED`, `REMOVED`, `LEFT`) | yes |
| `DonationPublished` | donationId, donorOrganizationId, aggregateVersion, categoryCode, originalQuantity, originalUnitCode, collectionDeadlineAt, **publicView** (localityLabel, approxLat, approxLng, handlingTags, storageTags, pickupWindowStart, pickupWindowEnd) | no |
| `DonationUpdated` | donationId, aggregateVersion, reservable, changedFieldCodes, **availabilityStatus**, publicView? | no |
| `DonationPaused` | donationId, aggregateVersion, pauseKind, holdKind?, reservable | no |
| `DonationCancelled` | donationId, donorOrganizationId, aggregateVersion, reasonCode | no |
| `DonationExpired` | donationId, aggregateVersion | no |
| `DonationReserved` | reservationId, donationId, **validatedDonationVersion**, **donorOrganizationId**, ngoOrganizationId, fulfillmentMode, **collectionDeadline**, aggregateVersion (Reservation's own) | no |
| `ReservationAccepted` | reservationId, donationId, ngoOrganizationId, donorOrganizationId, fulfillmentMode, aggregateVersion | no |
| `ReservationRejectedByDonation` | donationId, reservationId, aggregateVersion, reasonCode | no |
| `ReservationExpired` | reservationId, donationId, ngoOrganizationId, priorStatus, aggregateVersion | no |
| `ReservationCancelled` | reservationId, donationId, ngoOrganizationId, donorOrganizationId, cancelledBy, noShow, aggregateVersion | no |
| `PickupDetailsAuthorized` | reservationId, donationId, ngoOrganizationId, consentPolicyVersion, aggregateVersion | no |
| `PickupDetailsRevoked` | grantId, fulfillmentId, purpose, reasonCode, aggregateVersion | no |
| `DeliveryTaskCreated` | fulfillmentId, taskId, donationId, aggregateVersion | no |
| `DeliveryTaskAssigned` | taskId, fulfillmentId, **donationId, reservationId**, partnerOrgId, operatorUserId, assignmentMode, aggregateVersion | yes |
| `DeliveryTaskReassigned` | taskId, fulfillmentId, **donationId, reservationId**, previousOperatorUserId, newOperatorUserId, reasonCode, aggregateVersion | yes |
| `FulfillmentPickedUp` | fulfillmentId, **donationId, reservationId**, custodyKind, **fulfillmentMode**, quantity, unitCode, aggregateVersion | no |
| `FulfillmentDelivered` | fulfillmentId, **donationId, reservationId**, quantity, unitCode, aggregateVersion | no |
| `RecipientReceiptConfirmed` | fulfillmentId, **donationId**, reservationId, recipientReceivedQuantity, unitCode, aggregateVersion | no |
| `QuantityDiscrepancyReported` | fulfillmentId, **donationId, reservationId**, stage, previousQuantity, declaredQuantity, unitCode, **reasonCode**, aggregateVersion | no |
| `VerifiedQuantityCorrected` | fulfillmentId, **donationId**, beforeValue, afterValue, unitCode, **reasonCode**, aggregateVersion | no |
| `DonationCompleted` | completionId, fulfillmentId, donationId, reservationId, verifiedQuantity, unitCode, aggregateVersion | no |
| `IncidentOpened` | fulfillmentId, incidentId, type, **severity?, donationId, reservationId, organizationId**, aggregateVersion | no |
| `IncidentResolved` | fulfillmentId, incidentId, outcome, **donationId, reservationId, organizationId**, aggregateVersion | no |
| `NoShowAppealSubmitted` | reservationId, aggregateVersion, appealStatus, organizationId | no |
| `NoShowAppealResolved` | reservationId, aggregateVersion, appealStatus, organizationId | no |
| `AuditEventRecorded` | sourceAuditEventId, actor, action, resource, outcome, occurredAt, correlationId, organizationId? | actor is an opaque ID |

Free-text reasons, appeal statements, decision notes, legal names, document names, Invitation_Codes, OTP material and signed URLs are never in any payload (PL-003 EVT-005, PL-007 EVT-006, PL-008 EVT-006).

## 4. Consumer view: declared against canonical

For each consuming service, the events its own spec declares, the events the PL-012 canonical catalog binds, and the difference. A difference is not an error until the Product Owner accepts PL-012 (OD-01).

| Consumer | Declared in its own spec | PL-012 canonical bindings | Delta |
|---|---|---|---|
| `donation` (PL-004 EVT-007) | DonationReserved, ReservationCancelled, ReservationExpired, DonationCompleted, OrganizationSuspended, OrganizationReactivated, IncidentOpened, IncidentResolved | same eight | none. PL-012's topology table lists seven and omits `OrganizationReactivated`. |
| `matching` (PL-006 EVT-001) | OrganizationVerified, OrganizationSuspended, NgoCapabilitiesChanged, OrganizationServiceAreaChanged, DonationPublished, DonationUpdated, DonationPaused, DonationCancelled, DonationExpired, DonationReserved, DonationCompleted (11) | Adds OrganizationReactivated. Removes DonationReserved and DonationCompleted (F-04). The register in section 2 still shows matching on ReservationExpired and ReservationCancelled (EC-02). | PL-006 declares no Reservation event (EC-05). |
| `reservation` (PL-007 EVT-004) | ReservationRejectedByDonation, DonationUpdated, DonationCancelled, DonationExpired | Adds OrganizationSuspended, MembershipChanged, DonationPaused, FulfillmentPickedUp, DonationCompleted, IncidentOpened, IncidentResolved, RecipientReceiptConfirmed | Eight bound events have no declared consumer in PL-007. Two of them (`DonationCompleted`, `FulfillmentPickedUp`) are required by F-01. |
| `fulfillment` (PL-008 EVT-004) | ReservationAccepted, PickupDetailsAuthorized, ReservationCancelled, ReservationExpired, OrganizationSuspended, MembershipChanged, DonationPaused, DonationCancelled (8) | Adds DonationUpdated (F-13) | PL-008 prose says "seven" (F-25). |
| `notification` (PL-009 inventory) | 14 events listed. Nine Fulfillment events deferred until schemas exist (OD-06). | 18 bindings today. Adds the Fulfillment events and OrganizationReactivated, OrganizationRejected | PL-009's OD-06 condition is now met by PL-008 (F-15). |
| `impact` (PL-010 EVT-002) | DonationPublished, DonationReserved, FulfillmentPickedUp, FulfillmentDelivered, RecipientReceiptConfirmed, QuantityDiscrepancyReported, DonationCompleted, ReservationCancelled, ReservationExpired, DonationCancelled, DonationExpired, OrganizationSuspended, OrganizationReactivated (13). PL-010 FR-001 lists 11 of them. | Adds ReservationRejectedByDonation, VerifiedQuantityCorrected, DonationUpdated. Drops no declared event in the canonical rows except OrganizationSuspended and OrganizationReactivated, which the canonical rows do not list for impact (EC-02). | |
| ADMIN (PL-011 EVT-001) | AuditEventRecorded, VerificationSubmitted, OrganizationVerified, OrganizationRejected, OrganizationSuspended, OrganizationReactivated, AccountStatusChanged, DonationPaused, DonationUpdated, DonationCancelled, ReservationCancelled, NoShowAppealSubmitted, NoShowAppealResolved, IncidentOpened, IncidentResolved, QuantityDiscrepancyReported (16) | The register rows list ADMIN for 7 of these 16. PL-012's topology prose lists 13 and omits DonationCancelled and ReservationCancelled. | EC-01 |
| Organization (PL-003 EVT-007), AI (PL-005), Gateway (PL-002) | none | none | none |

## 5. Producer view

| Producer | Events | Spec |
|---|---|---|
| Organization | OrganizationRegistered, OrganizationPublicProfileChanged, OrganizationVerified, OrganizationRejected, OrganizationSuspended, OrganizationReactivated, VerificationSubmitted, NgoCapabilitiesChanged, OrganizationServiceAreaChanged, MembershipChanged, AuditEventRecorded. Proposed: AccountStatusChanged (CR-ORG-3). | PL-003 EVT-003 |
| Donation | DonationPublished, DonationUpdated, DonationPaused, DonationCancelled, DonationExpired, ReservationRejectedByDonation, AuditEventRecorded | PL-004 EVT-003 |
| Reservation | DonationReserved, ReservationAccepted, ReservationExpired, ReservationCancelled, PickupDetailsAuthorized, AuditEventRecorded. Proposed: NoShowAppealSubmitted, NoShowAppealResolved (CR-RES-1). | PL-007 EVT-003 |
| Fulfillment | DeliveryTaskCreated, DeliveryTaskAssigned, DeliveryTaskReassigned, FulfillmentPickedUp, FulfillmentDelivered, RecipientReceiptConfirmed, DonationCompleted, QuantityDiscrepancyReported, VerifiedQuantityCorrected, IncidentOpened, IncidentResolved, PickupDetailsRevoked, AuditEventRecorded | PL-008 EVT-003 |
| Matching | AuditEventRecorded only | PL-006 EVT-004 |
| Notification | AuditEventRecorded only | PL-009 DO-004 |
| Impact (own and admin module) | AuditEventRecorded only | PL-010 EVT-003; PL-011 EVT-002 |
| API Gateway | AuditEventRecorded, best effort, no local outbox | PL-002 R28, R59 |
| AI Intelligence | none | PL-005 |

## 6. Events with no producer, no consumer, or a name mismatch

### 6.1 No producer implementation in the owning spec

`AccountStatusChanged`, `NoShowAppealSubmitted`, `NoShowAppealResolved`. PL-011 depends on them. PL-003 and PL-007 define them nowhere. PL-012 adds them to the catalog as proposals. PL-011 CR-ORG-3 also proposes an optional `VerificationReviewStarted` that PL-012 does not catalog. PL-012 F-12 names a possible `FulfillmentFailed`, proposed and not applied. The Gateway `AuditEventRecorded` publisher has no RabbitMQ configuration (PL-002 C-11).

### 6.2 No consumer in any consuming spec

`OrganizationRegistered`, `OrganizationPublicProfileChanged`, `DeliveryTaskCreated` (PL-012 flags these `expectedUnroutable`). `PickupDetailsRevoked`, `DeliveryTaskAssigned`, `DeliveryTaskReassigned` and `VerifiedQuantityCorrected` have a canonical consumer but no consuming spec declares them. PL-009 defers the first two (OD-06).

### 6.3 Name and field mismatches

| Item | Where | Source IDs |
|---|---|---|
| Blueprint prose spells "Fulfilment". Code, paths, schemas and events use `Fulfillment`. | `coding-standards.md` "Naming"; PL-000 design | none (decided) |
| `DonationReserved` is produced by Reservation, `DonationCompleted` by Fulfillment, and both are named for the Donation. | Blueprint names kept | PL-000 design table; PL-012 ordering category CAG |
| `holdKind` (PL-004) against `holdType` (PL-011). | PL-004 EVT-010; PL-011 CR-DON-1 | PL-012 F-16 |
| `recipientReceivedQuantity` (PL-008) against `confirmedQuantity` (PL-010). `previousQuantity`, `declaredQuantity`, `stage` (PL-008) against `correctedQuantity`, `reasonCode` (PL-010). | | PL-012 F-09 |
| `previousStatus`, `restoredStatus` (PL-003) against a `suspended` flag (PL-011). | | PL-012 F-16 |
| `collectionDeadlineAt` in `DonationPublished` against `collectionDeadline` in `DonationReserved` and `ReservabilitySnapshot`. | PL-012 canonical catalog | EC-07 |
| `AuditEventRecorded` field sets differ: PL-003, PL-004 list `occurredAt`, PL-007 and PL-008 omit it. | | PL-012 F-16 |
| Consumer name of the admin read model: `admin-read-model` and `audit-read-model` (both in PL-012), `admin_inbox` (PL-011 design, open at task level). | | EC-06; PL-012 F-23 |

## 7. Findings

Severity: S1 breaks a critical invariant or can lose state. S2 an integration cannot work as written. S3 naming, documentation, hygiene. All OPEN. No spec is edited.

| ID | Sev | Finding | Source spec IDs | Proposed resolution (not applied) |
|---|---|---|---|---|
| EC-01 | S2 | PL-012's canonical catalog table lists the admin read model as a consumer of only some events that PL-011 EVT-001 consumes. Missing from the table rows: OrganizationVerified, OrganizationRejected, OrganizationSuspended, OrganizationReactivated, DonationPaused, DonationUpdated, DonationCancelled, ReservationCancelled, QuantityDiscrepancyReported. PL-012's topology prose lists 13 bindings to add and omits DonationCancelled and ReservationCancelled. | PL-011 EVT-001; PL-012 design catalog table and "Topology versus spec consumers" | Regenerate the catalog from one list. Add the missing bindings. |
| EC-02 | S2 | PL-012's canonical table is internally inconsistent about Matching. F-04's recommended resolution removes Matching's bindings to DonationReserved, DonationCompleted, ReservationExpired and ReservationCancelled, and the table says it applies the recommended resolutions. The rows for DonationReserved, ReservationExpired and ReservationCancelled still list `matching`. The rows for OrganizationSuspended and OrganizationReactivated omit `impact`, which PL-010 EVT-002 consumes. | PL-012 F-04, design catalog; PL-010 EVT-002 | Correct the table to match F-04 and PL-010. |
| EC-03 | S2 | Three events that PL-011 needs have no producing spec: AccountStatusChanged, NoShowAppealSubmitted, NoShowAppealResolved. PL-003 EVT-003 says Organization publishes "only these events". PL-007 EVT-003 says Reservation publishes "only these events". | PL-011 CR-ORG-3, CR-RES-1; PL-003 EVT-003; PL-007 EVT-003; PL-012 F-16, EVT-002 | Producer specs accept the change requests, or PL-011 drops the views. |
| EC-04 | S3 | PL-003 design says OrganizationPublicProfileChanged has likely consumers Notification and Matching. PL-006 and PL-009 declare neither. PL-009 defers Fulfillment events although PL-008 now defines them. | PL-003 design "Event contracts"; PL-006 EVT-001; PL-009 inventory, OD-06; PL-012 F-15, F-24 | Resolve with PL-012 F-15 and F-24. |
| EC-05 | S3 | PL-012 says the PL-006 EVT-001 list has 13 events and that the PL-006 design merges `ReservationExpired` and `ReservationCancelled` into `listingStatus`. PL-006 EVT-001 lists 11 events and names no Reservation event. | PL-012 F-04, design topology table; PL-006 EVT-001 | Correct the PL-012 evidence. The change request CR-006-A then affects only DonationReserved and DonationCompleted. |
| EC-06 | S3 | The admin read model's consumer name is inconsistent. PL-012's topology prose says "`admin-read-model` consumer name used by PL-011's design" and its F-23 uses `audit-read-model`. PL-011's text names neither and leaves `admin_inbox` or shared `inbox` to task level. PL-012's RJ-07 still says `admin_inbox` watermark. | PL-012 F-23, topology table, RJ-07; PL-011 design data models | Pick `audit-read-model` and the baseline `inbox` table. |
| EC-07 | S3 | PL-012 uses `collectionDeadlineAt` in `DonationPublished` and `collectionDeadline` in `DonationReserved` and `ReservabilitySnapshot`. PL-004 names the field `collectionDeadlineAt`. PL-007 stores `collectionDeadline`. | PL-012 design catalog and `ReservabilitySnapshot`; PL-004 Donation model; PL-007 Reservation model | One field name per concept in the catalog. |
| EC-08 | S2 | No event schema or fixture file exists. Every producer and consumer spec depends on `libs/contracts/events/<EventType>.v1.schema.json`. PL-010 EVT-002 says to reuse the producer's schema. Contract tests cannot run until the files exist. | PL-012 A-06, FR-001, FR-110; PL-003 EVT-004; PL-010 EVT-002 | Land schemas with the producing service tasks (PL-012 FR-001 to FR-014). |
| EC-09 | S3 | All retry, backoff, polling, delivery-limit and replay numbers are PL-012 engineering proposals. PL-000 and ADR-0007 fix only "bounded retries with exponential backoff" and a dead-letter queue. | PL-012 OD-02, A-03; ADR-0007; PL-000 design "Messaging reliability" | Product Owner accepts OD-02. |
| EC-10 | S2 | The retention of outbox rows, inbox rows, DLQ and unroutable messages is undecided. PL-012 assumes no deletion. Republish for repair needs published rows. | PL-012 OD-04, A-04, FR-038; `business-rules.md` "Not decided yet" | Product Owner decides. |
| EC-11 | S3 | The Gateway has no RabbitMQ publisher or configuration, and `AuditEventRecorded` has no schema (PL-011 CR-CON-1). The Gateway publisher task is blocked. | PL-002 R59, C-11; PL-011 CR-CON-1 | Add the schema first. |

### 7.1 Inherited findings that change events (PL-012 Findings register, all OPEN)

| PL-012 ID | Sev | Effect on the register |
|---|---|---|
| F-01 | S1 | `COMPLETED` Reservation needs consumption of `DonationCompleted` and `FulfillmentPickedUp`. |
| F-02 | S1 | `DonationReserved` payload fields. |
| F-03 | S1 | `ReservationRejectedByDonation` reaches Impact. |
| F-04, F-05 | S1 | Matching takes availability only from Donation events. Donation emits `DonationUpdated` on availability change. |
| F-06 | S1 | Terminal_Marker for release-before-reserve races. |
| F-07 | S1 | Inbox and caused-event emission inside the effect transaction. |
| F-09, F-10, F-16, F-17 | S2 | Payload keys, public block, `AuditEventRecorded` shape, `organizationType`. |
| F-11 | S2 | Topology against spec consumers. |
| F-12, F-13, F-14, F-15 | S2 | System-initiated release, Hold release, Impact funnel end, Notification recipients. |
| F-24, F-26 | S3 | Expected-unroutable events, outbox ordering columns. |
