# PL-004 Gateway change requests (OD-16)

Status: proposed. Raised by PL-004 task 16.4. Nothing in `apps/api-gateway` or any PL-002 file was edited.
The fixture is `apps/services/donation-service/tests/contract/gateway-route-policy.fixture.ts`. The test is `tests/contract/gateway-route-policy.test.ts`.

## Finding

The Gateway route registry (`apps/api-gateway/src/authorization/route-registry.ts`, PL-002 Amendment A1) already contains the entries PL-004 needs. The fixture matches them:

| Row   | Methods  | Pattern                                  | Rate      | Body         | Timeout |
| ----- | -------- | ---------------------------------------- | --------- | ------------ | ------- |
| RT-10 | ALL      | `/api/v1/donations/**`                   | general   | default      | default |
| RT-11 | GET      | `/api/v1/donations/reference-data`       | general   | default      | default |
| RT-12 | POST     | `/api/v1/donations/{id}/images`          | sensitive | upload-image | upload  |
| RT-13 | POST     | `/api/v1/donations/{id}/publish`         | sensitive | default      | default |
| RT-14 | GET, PUT | `/api/v1/donations/{id}/pickup-location` | sensitive | default      | default |

`X-Active-Organization-Id` forwarding is already implemented. `buildForwardHeaders` in `apps/api-gateway/src/middleware/downstream-proxy.ts` discards any client-supplied value and sets `x-active-organization-id` only from the verified request context (membership-checked in `authorization/organization-context.ts`). Anonymous callers get none. The donation service reads the same header (`tenant-scope.middleware.ts`). The PL-004 test imports `buildForwardHeaders` read-only and asserts this behaviour.

## Change requests to apply in PL-002

1. **CR-1: Set the image body limit.** `BODY_LIMIT_UPLOAD_IMAGE_BYTES` exists in the Gateway config but falls back to the default JSON limit when unset. Deployment config must set it to at least the donation image maximum (value from PL-004 OD-06) plus multipart overhead. Without it, image uploads are limited to the default body size. No code change. Add the value to `.env.example` and deployment config once OD-06 is decided.
2. **CR-2: Confirm RT-15 rate class.** `GET /api/v1/donations/{id}/images/{imageId}/access` is a candidate `sensitive` row kept `general` (C-16). It issues a signed URL for a private image. PL-004 does not require `sensitive` for it (OD-16 lists upload, private-location read and publication only). Decision needed from the Product Owner: keep `general`, or change to `sensitive` (one-line change in RT-15).
3. **CR-3: Confirm the upload timeout value.** RT-12 uses timeout class `upload`. Confirm the `upload` class timeout is long enough for a re-encoded image upload to the private bucket. No value is invented here.
4. **CR-4 (optional): Tighten moderation routes.** `POST /donations/{id}/holds` and `DELETE /donations/{id}/holds/{kind}` fall under RT-10, which admits donor, NGO and Platform_Admin roles. The service enforces Platform_Admin only (FR-086, FR-087), so this is defence in depth, not a gap. Add a `PLATFORM_ADMIN` row only if the Product Owner wants the Gateway to deny earlier.

## Not gatewayed

`/internal/v1/donations/**` (reservability, snapshot, snapshots, private-location) is not routed by the Gateway, as required by ADR-0002 and the security rules. The fixture does not list it.
