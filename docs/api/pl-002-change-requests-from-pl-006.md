# PL-002 change requests from PL-006

Status: proposed, awaiting Product Owner approval (PL-006 task 11.4, PO-APPROVAL). Nothing here is applied. PL-006 edits no PL-002 file. Applying any change is a separate PL-002 task that starts only after approval.

Fixture of the entries: `apps/services/matching-service/tests/contract/gateway-route-policy.fixture.ts` (PL-002 `RouteEntry` shape, types imported read-only). Checked against `openapi.yaml` and against the Gateway's `resolveRoute` by `tests/contract/gateway-route-policy.test.ts`.

## Finding: the registry already covers every documented public route

`apps/api-gateway/tests/registry-consistency.test.ts` reads `apps/services/matching-service/openapi.yaml` and passes with the PL-006 routes documented. RT-16 to RT-18 route every public route of the Matching Service. Access modes in the fixture equal the registry today.

| Row   | Methods | Pattern                                     | Access                                   | Rate    |
| ----- | ------- | ------------------------------------------- | ---------------------------------------- | ------- |
| RT-16 | GET     | `/api/v1/marketplace/**`                    | NGO_ADMIN, NGO_STAFF                     | general |
| RT-16 | GET     | `/api/v1/matches/for-ngo`                   | NGO_ADMIN, NGO_STAFF                     | general |
| RT-17 | GET     | `/api/v1/matches/for-donation/{donationId}` | DONOR_ADMIN, DONOR_STAFF, PLATFORM_ADMIN | general |
| RT-18 | ALL     | `/api/v1/match-policies/**`                 | PLATFORM_ADMIN                           | general |

The service re-checks token, membership, NGO verification status, donor ownership and the Platform_Admin role on every request, so the coarse Gateway policy is defence in depth.

`/internal/v1/**` is not routed by the Gateway and has no entry.

## Change requests

| ID   | Change                                                                                                                                                           | Why                                                                                                                                                                                                                     |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CR-1 | No registry change is needed for the routes. Remove the comment "rate class pending PL-006 OD-14" from RT-16 once CR-2 is decided.                               | The routes and role gates in the fixture equal RT-16 to RT-18.                                                                                                                                                          |
| CR-2 | OD-14, marketplace search: keep rate class `general` (see "OD-14 recommendation").                                                                               | Search is read-only, limited to verified NGO members, returns approximate location only and is paged. `sensitive` would throttle normal browsing.                                                                       |
| CR-3 | Proposal: add a more specific row `POST /api/v1/match-policies/rebuild-projections`, access `PLATFORM_ADMIN`, rate class `sensitive` (fixture id `PL6-RATE-01`). | The route starts a bulk read of two other services. A `sensitive` limit keeps repeated requests from queuing runs. It has more literal segments than RT-18, so `resolveRoute` selects it. Not required for correctness. |

## OD-14 recommendation (proposal, not a decision)

The Gateway has two rate classes today, `general` and `sensitive`. The spec treats the numeric thresholds as an engineering value, so no number is proposed here.

- `GET /api/v1/marketplace` (search): recommended class `general`. Revisit if the numeric `general` limit proves too loose for the PostGIS search.
- `POST /internal/v1/eligibility/evaluate`: not routed by the Gateway, so no Gateway class applies. If a per-caller limit is wanted, it belongs in the service (Redis) and is a separate decision with its own numbers.

## Values that are not decided

- The numeric thresholds of `general` and `sensitive` (OD-14).
- Whether `GET /api/v1/matches/for-ngo` and `for-donation` deserve a different class from search. The fixture keeps `general`.

## Contract compatibility

The documented routes and methods match RT-16 to RT-18 (verified by running `node --test tests/registry-consistency.test.ts` in `apps/api-gateway`). Error responses use the shared envelope and every response of the public and internal routers carries `Cache-Control: no-store`, which the Gateway must not cache or strip.
