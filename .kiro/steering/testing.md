# Testing

## Layers
- Unit: domain rules and state machines.
- Integration: PostgreSQL/PostGIS, Redis, RabbitMQ (real containers).
- Concurrency: two simultaneous reservations for one donation, only one succeeds.
- Contract: OpenAPI validation for every Node service and the gateway, and event schema validation.
- Property-based: score range 0-100, eligibility, lifecycle invariants.
- E2E (Playwright): full donor -> NGO -> fulfillment -> verified impact workflow, for both self-pickup and delivery.
- Platform (PL-001): Capacitor smoke tests, Electron security and build tests.
- Python: pytest for schemas, uncertainty and provider failures.

## AI tests
- Response validates against the Pydantic schema, including confidence and uncertainty fields.
- Low-confidence and unknown-item cases return uncertainty, not a guess.
- Provider timeout or failure returns a stable error, and the donor can still create a listing manually (manual fallback E2E).
- AI output never contains a food-safety, expiry, temperature or quantity claim.

## Impact acceptance tests
- Listed, reserved, collected, delivered and verified-completed quantities stay separate.
- Only recipient-confirmed quantity increases primary impact.
- Delivery confirmation alone adds nothing to impact.
- Quantity discrepancy with reason adjusts impact to the recipient-confirmed amount, and the adjustment is audited.
- Replayed completion events do not double count.

## Privacy tests (mandatory)
Marketplace never returns exact address. NGO A cannot read NGO B's reservation address. Unassigned operator cannot read route details. Reassigned operator loses access. Revoked grants fail immediately. Expired grants fail. Cancelled reservation or task exposes nothing. Removed member loses access immediately. Notifications contain no private address or contact. Disclosure is audited. Disclosure responses are `no-store`. Consent record exists for every grant.

## Messaging tests
- Correlation ID set at the gateway appears in downstream service logs (HTTP).
- Correlation ID in a RabbitMQ message header is read by the consumer and appears in its logs and in any event it emits.
- Replayed events create no duplicate effects. Poison messages reach the dead-letter queue.

## Lifecycle tests
Invalid actor/state/deadline transitions fail with stable errors. Replayed requests create no duplicate reservations, handovers, notifications or impact events. Partner delivery alone does not complete a donation. Completion requires receipt.

## Database tests
Runtime role of one service cannot read another service's schema. Runtime role cannot run DDL. Migration role cannot read another service's schema. Audit tables reject update and delete from the runtime role.

## CI gates
Format, lint, strict typecheck, unit tests, OpenAPI and event contract validation, migration validation, dependency/security checks, affected builds (including the Python service through Nx), critical E2E. Do not merge with failing reservation, privacy or lifecycle tests.

## Reporting
Run tests and report actual output. Never claim a build or test passed without running it.
