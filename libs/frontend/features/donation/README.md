# libs/frontend/features/donation

## Responsibility

Donor dashboard, paginated status-filtered listing/history, draft creation/editing, catalog-backed
declarations, quantity/unit/date fields, private pickup entry, image selection/preview/upload,
publication confirmation and pause/resume/cancellation through the central API client.
Requires a verified active donor membership. Backend authorization and policy checks remain
authoritative; no reference data, declaration policy version or safety claim is fabricated.

The existing Donation Service must run and the API Gateway must have `DONATION_SERVICE_URL`.
Unconfigured catalogs and backend failures are not replaced with synthetic production values.
AI assistance, existing-image access/removal, full localized acceptance and live publication
acceptance are not complete in this increment. See the frontend remediation tracker.

## Public API

`src/index.ts`, exporting only `routes`. DTOs stay internal.

## Allowed dependencies

`core/*`, `shared/*`.

## Forbidden dependencies

Any other `feature:<name>` library.

## App-specific or reusable

Reusable within the app

## Testing expectations

Form/schema and central API mapping tests, session-clearing/duplicate-submit regression tests,
and production-browser donor journeys at desktop/mobile widths with automated accessibility
checks. Browser fixtures are synthetic and never substitute for live-service acceptance.
