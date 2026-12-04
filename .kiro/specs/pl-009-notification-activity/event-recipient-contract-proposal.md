# PL-009 Event Recipient-Resolution Contract Proposal

Status: proposed, awaiting Product Owner decision and owning-spec acceptance.
No upstream schema is modified by this document. Until a row below is approved
and its schema published, the dependent consumer (task 7.2, 7.3 or 7.4) stays
BLOCKED. FR-004 prohibits synchronous recipient lookup; organization-only
targeting is not an accepted substitute, and no recipient is invented.

## Shared proposal shape

Each producing spec adds one optional, privacy-safe block to the listed event
payloads, published as a backward-compatible minor schema revision (existing
required fields unchanged; new field optional for one release, then required
by a major `v2` only if the owners choose):

```json
"recipients": {
  "type": "array",
  "items": {
    "type": "object",
    "additionalProperties": false,
    "required": ["userId", "organizationId", "role"],
    "properties": {
      "userId":        { "type": "string" },
      "organizationId": { "type": "string" },
      "role": { "enum": ["DONOR_ADMIN", "DONOR_STAFF", "NGO_ADMIN",
                          "NGO_STAFF", "DELIVERY_ADMIN", "DELIVERY_OPERATOR"] }
    }
  }
}
```

Only opaque identifiers and role codes: no name, email, phone, address or
free text (PRV-001, PRV-005, compatible with the private-data guard). The
producer resolves members from its own authoritative membership data at emit
time, which keeps FR-004 intact. Alternative if producers must not embed
recipients: the Product Owner approves an asynchronous membership projection
consumed from `MembershipChanged`-class events and amends FR-004's design
note; that is a separate decision, not assumed here.

## Event-by-event gaps (current v1 schemas, verified 2026-12-03)

| Event (v1) | Owner | Existing fields | Missing for recipient resolution | Decision needed |
|---|---|---|---|---|
| `OrganizationVerified` | pl-003 | organizationId, aggregateVersion | Admin recipient userIds + roles of the organization | OD-05 + shared block |
| `OrganizationRejected` | pl-003 | organizationId, aggregateVersion, verificationCaseId | Same as above | OD-05 + shared block |
| `OrganizationSuspended` | pl-003 | organizationId, aggregateVersion, previousStatus | Same as above | OD-05 + shared block |
| `OrganizationReactivated` | pl-003 | organizationId, aggregateVersion, restoredStatus | Same as above | OD-05 + shared block |
| `MembershipChanged` | pl-003 | organizationId, userId, role, action | Identifies only the changed member; A-04 requires the *other* Admin_Role recipients | OD-05 + shared block |
| `DonationPublished` | pl-004 | donationId, donorOrganizationId, aggregateVersion, categoryCode, originalQuantity, originalUnitCode, collectionDeadlineAt | Donor-organization member userIds + roles (A-05 keeps NGO-facing scope out) | OD-05 + shared block |
| `DonationPaused` | pl-004 | donationId, aggregateVersion, pauseKind, holdKind?, reservable | No organization identity at all, and no recipients | organizationId **and** shared block |
| `DonationCancelled` | pl-004 | donationId, donorOrganizationId, aggregateVersion, reasonCode | Donor-organization member userIds + roles | OD-05 + shared block |
| `ReservationRejectedByDonation` | pl-004 | donationId, reservationId, aggregateVersion, reasonCode | No organization identity, no recipients (NGO side must be told) | ngoOrganizationId **and** shared block |
| `DonationReserved` | pl-007 | reservationId, donationId, ngoOrganizationId, fulfillmentMode, aggregateVersion, occurredAt | Donor organization identity and both sides' recipient userIds + roles | donorOrganizationId **and** shared block |
| `ReservationAccepted` | pl-007 | reservationId, donationId, ngoOrganizationId, donorOrganizationId, fulfillmentMode, aggregateVersion | Recipient userIds + roles for both organizations | shared block |
| `ReservationExpired` | pl-007 | reservationId, donationId, ngoOrganizationId, priorStatus, aggregateVersion | donorOrganizationId (if donor members are targeted) and recipients | OD-05 scope + shared block |
| `ReservationCancelled` | pl-007 | reservationId, donationId, ngoOrganizationId, donorOrganizationId, cancelledBy, noShow, aggregateVersion | Recipient userIds + roles | shared block |
| `PickupDetailsAuthorized` | pl-007 | reservationId, donationId, ngoOrganizationId, consentRecordId?, consentPolicyVersion, aggregateVersion | Recipient userIds + roles; payload correctly carries **no address** (ADR-0002) and must stay that way | shared block |

## Compatibility and versioning requirements

- All current schemas use `additionalProperties: false`; adding `recipients`
  (or a missing organization id) is a schema change the owning spec must
  publish at `libs/contracts/events/<EventType>.v1.schema.json` (optional
  field, same version) or as `v2`. PL-009 consumes whichever the owner ships
  and validates before processing (FR-003).
- The Notification Service continues to apply Role_Target (A-04/OD-05) on top
  of supplied recipients: a recipient outside the type's Role_Target set is
  dropped, never widened.
- Events whose approved payloads omit `recipients` keep their consumer BLOCKED;
  the consumer must not fall back to organization-only targeting.

## Required Product Owner decisions

1. OD-05: confirm the Role_Target table and `DonationPublished` donor-only
   scope (A-04/A-05).
2. Choose the mechanism: producer-embedded `recipients` block (this proposal)
   or an approved asynchronous membership projection with an FR-004 amendment.
3. OD-02/OD-03/OD-04: category taxonomy, default channel enablement and
   fallback locale, required before event-driven creation can run unattended.
