# ADR-0002: Cross-service address disclosure

Status: Proposed. Must be Accepted by the Product Owner before PL-007 or PL-008 implementation starts.
Date: 2026-11-24

## Context

Exact pickup addresses must reach only an authorized NGO collection representative (self-pickup) or the currently assigned delivery operator (delivery). The blueprint requires purpose-bound, expiring, revocable grants, consent records, audit of every disclosure, and no exact address in marketplace payloads, events, logs, notifications or URLs.
Data ownership makes this cross-service:

- Exact pickup location is owned by the Donation Service.
- The NGO's private address is owned by the Organization Service.
- Approval is recorded in the Reservation Service.
- Tasks, assignment and handover live in the Fulfillment Service.
  The blueprint example `GET /api/v1/reservations/{id}/pickup-details` sits under reservations.

## Options

| Option          | Description                                                                                                          | Problem                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A               | Reservation owns grants and fetches the address from Donation                                                        | Reservation does not know task assignment, so delivery access must be duplicated |
| B               | Fulfillment copies exact addresses into its own schema                                                               | Duplicates private data in a second schema, more leak surface, copies go stale   |
| C (recommended) | Fulfillment owns grants. Address stays with its owner. Fulfillment reads it on demand through a scoped internal call | Extra synchronous call per disclosure                                            |

## Decision (proposal)

1. **Location stays with its owner.** Exact pickup location stays in the Donation Service. The NGO private address stays in the Organization Service. It is never copied, never in events, never cached.
2. **Fulfillment owns `LocationAccessGrant`.** Fields: reservation or task, recipient organization, authorized user, purpose, granted at, expires at, revoked at, consent record reference.
3. **Approval and consent.** The donor approves in the Reservation Service (required by default for self-collection). Reservation writes a consent record (user, purpose, policy version, timestamp) and emits `PickupDetailsAuthorized` without any address. Fulfillment consumes it and creates the grant.
4. **Disclosure flow.** The gateway routes `GET /api/v1/reservations/{id}/pickup-details` and `GET /api/v1/delivery-tasks/{id}/route-details` to the Fulfillment Service. Fulfillment validates on every request: token, active account, organization membership, role, organization status, reservation or task status, operator assignment, grant validity and expiry. Only then it calls Donation (or Organization) on `/internal/v1` with a scoped service token (scope `location:read-private`) and a purpose reference. The owner checks the service identity and scope, writes its own audit record, and returns the data.
5. **Response handling.** Fulfillment returns the data with `Cache-Control: no-store`. The data is not logged, not cached, not stored by the service worker, not placed in URLs, events or notifications.
6. **Revocation.** Because Fulfillment checks live on every request, revoking or expiring a grant, removing a member, reassigning an operator, or cancelling a reservation or task ends access immediately. Fulfillment emits `PickupDetailsRevoked` (no address) for notifications and audit.
7. **Audit.** Fulfillment records every successful disclosure and relevant denied attempt. The owner service records every internal read. Both are append-only and carry no private data.
8. **Failure.** If the owner service is unavailable, the disclosure fails closed with a stable error. Nothing is served from a cache.

## Consequences

- One extra internal call per disclosure, and a hard runtime dependency of Fulfillment on Donation and Organization for disclosure.
- Gateway routes by path to a service that differs from the path prefix. Documented in the gateway route table.
- Internal endpoints must be unreachable from outside the private network, and service tokens must be scoped.
- Required tests are listed in `testing.md` (privacy tests), including grant expiry, revocation, reassignment, removed member, no-store response, and consent record presence.

## Open points for PL-007 and PL-008 specs

Grant expiry values, donor approval timeout, operator access window, what a delivery operator sees for the NGO address, rate limits and anomaly alerts on repeated disclosure attempts.
