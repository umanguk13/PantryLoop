# Business Rules

## Organizations
Types: DONOR, NGO, DELIVERY_PARTNER. Verification: PENDING, VERIFIED, REJECTED, SUSPENDED. Suspended organizations cannot create donations, reserve or fulfil new work. Admin decisions are audited.

## Donations
Quantity is positive. Required: food name, category, quantity and unit, pickup location, collection deadline, donor confirmation. Donor-confirmed values override AI. Expired, cancelled, paused, completed or unavailable donations cannot be reserved. Material edits after reservation need controlled approval, cancellation or release.

## Food safety
PantryLoop is not a food safety authority. Donors and NGOs declare. Mandatory compatibility checks apply. Review applicable Indian regulations before real operation. A food-safety concern puts the donation or fulfillment on hold.

## Matching
Preconditions (not scored): NGO is VERIFIED and active, donation is PUBLISHED and reservable.
Mandatory eligibility checks. Any failed check means ineligible, with a stable reason code:
1. Service-area eligibility.
2. Food category acceptance.
3. Quantity and capacity compatibility.
4. Handling and storage compatibility.
5. Collection readiness.
6. Collection deadline suitability.
Scoring runs only on eligible NGOs. Score 0-100, deterministic, versioned weights, tie-breakers, visible reasons. A recommendation is not a reservation. All mandatory checks are re-evaluated at reservation time on authoritative data. An LLM may phrase explanations but never decides.

## Reservation
One active reservation per donation, whole quantity. No split allocation. Timeout, cancellation and release are audited with reason and actor. No silent auto-release outside a defined policy. No-show is recorded as fact with appeal. Repeated patterns trigger admin review, not automatic exclusion.

## Fulfillment
Exactly one mode per reservation: NGO_SELF_PICKUP or DELIVERY_PARTNER. Handover and receipt are separate confirmations. Delivery confirmation alone never completes a donation. OTP is not proof of food safety.
Phase 1 allows admin-assisted delivery partner assignment. Self-assignment by delivery administrators is also allowed where the spec defines it.
Donor approval is required by default before exact pickup address release for NGO self-collection.

## Lifecycle (matrix is DESIGN IN SPEC)
Draft -> Published -> Reserved -> Accepted -> (self-pickup: Pickup confirmed -> Handed over -> Receipt confirmed) or (delivery: Task assigned -> Operator accepted -> Picked up -> Delivered -> Receipt confirmed) -> Completed.
Exceptions: Cancelled, Expired, Rejected, Paused, No-show, Failed delivery, Disputed.
Status ownership per service is in architecture.md.

## Quantity and impact
Track listed, reserved, handed-over, partner-collected, delivered, recipient-received and verified-completed separately. Material discrepancy needs a reason and may open an incident. Only recipient-confirmed quantity counts toward primary impact. Estimates are labelled and use configurable documented assumptions. Corrections are audited.

## Not decided yet (do not invent values)
Timeout and reminder defaults, cancellation windows, OTP format, expiry and retry values, evidence rules, food categories, service-area and distance rules, matching weights, incident severity workflow, retention, notification scope, SLOs, signed-URL expiry value.
