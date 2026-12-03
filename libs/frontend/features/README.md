# libs/frontend/features

Each business feature lives in `libs/frontend/features/<name>` as its own Nx library tagged `type:lib`, `scope:frontend`, `layer:feature`, `feature:<name>`. A feature exports only its `routes` and public types from `src/index.ts`, may depend on `core/*` and `shared/*`, and never on another `feature:<name>`.

Features are created with the existing `frontend-feature` generator (`tools/generators/frontend-feature`).

`organization` is the first integrated business feature, lazy-loaded at `/organizations`.
It provides registration, member profiles, membership listing/role changes/removal/leaving,
invitation creation/acceptance/revocation and service-area management through the central API client.
`donation` is lazy-loaded at `/donations` for verified donor memberships and provides draft
creation/editing, declarations, private pickup entry, image selection/upload, publication,
pause/resume/cancellation and paginated listing/history. Its live backend requires the existing
Donation Service and gateway downstream URL to be configured and running.
Feature catalogs use the same served
`core/i18n/src/assets/i18n/<scope>` layout as the existing shell and authentication scopes.

Verification/review and the five other requested business libraries are not complete.
See [the remediation tracker](../../../docs/reviews/PANTRYLOOP-FRONTEND-REMEDIATION-TRACKER.md)
for implementation and acceptance evidence. Original PL-001 through PL-008 task history is unchanged.
