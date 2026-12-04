# libs/frontend/features/organization

## Responsibility

Authenticated self-service organization dashboard and registration; active-organization
profile reading/editing, members/compatible role changes/removal/leaving and invitation
creation/acceptance/revocation. NGO and delivery partner service areas support radius/polygon
creation, editing and removal under the existing backend geometry policy.
No existing membership or VERIFIED status is required to register or accept an invitation.
Organization administrators may edit non-suspended organizations; services authorize every call.
Verification/review/documents and suspension/reactivation are still pending.

## Public API

`src/index.ts`, exporting only `routes`. API DTOs remain internal to the feature.

## Allowed dependencies

`core/*`, `shared/*`.

## Forbidden dependencies

Any other `feature:<name>` library.

## App-specific or reusable

Reusable within the app

## Testing expectations

Focused API mapping, form validation, permissions, session clearing/stale-response,
component and browser journey tests. Browser fixtures are synthetic test data, never production
fallbacks. Live end-to-end acceptance remains separate from intercepted browser tests.
