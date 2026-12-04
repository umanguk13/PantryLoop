# PL-009 Gateway route-policy change request

Status: proposed for PL-002/Product Owner review (OD-10); no Gateway change
is applied by this document. OD-10 remains awaiting explicit Product Owner
acceptance.

The existing Gateway registry already contains the exact entries this spec
needs, verified against `apps/api-gateway/src/authorization/route-registry.ts`
and the route fixture `apps/api-gateway/tests/fixtures/notification-service-routes.json`:

- **RT-27** (owner `notification-service`, any authenticated user):
  `ALL /api/v1/notifications/**`, `ALL /api/v1/activity/**`,
  `ALL /api/v1/preferences/**`.
- **RT-28** (owner `notification-service`, sensitive rate class):
  `PUT /api/v1/preferences/**`, `POST /api/v1/notifications/read-all`.
- Exact implemented method inventory (mirrors the service `openapi.yaml`):
  `GET /api/v1/activity`; `GET /api/v1/notifications`;
  `GET /api/v1/notifications/{id}`; `POST /api/v1/notifications/{id}/read`;
  `POST /api/v1/notifications/read-all`;
  `GET /api/v1/notifications/unread-count`;
  `GET, PUT /api/v1/preferences/me`;
  `GET, PUT /api/v1/preferences/organizations/{organizationId}`.
- Downstream routing uses the Gateway's `NOTIFICATION_SERVICE_URL` setting
  (`apps/api-gateway/src/app.ts`), which is not set in the inspected local
  configuration.

Requested confirmations:

- Permit authenticated users with or without an active organization; the
  notification service independently verifies the token, account, membership
  and recipient scope. Gateway authorization is not the sole check.
- Preserve `X-Active-Organization-Id`, `Authorization` and correlation IDs
  and route to the configured notification-service URL.
- Keep the sensitive class for mark-all-read and preference writes. Approved
  `RATE_LIMIT_SENSITIVE_MAX` and `RATE_LIMIT_SENSITIVE_WINDOW_SECONDS` values
  must be configured; no numeric policy is proposed here.
- Verify route precedence, root-prefix matching and unsupported methods against
  the Gateway's registry and the notification OpenAPI before acceptance.
- Do not expose `/internal/v1`; do not add a public template-management route
  without an approved administrator contract.

Preference endpoints are now implemented (`GET, PUT /api/v1/preferences/me`
and `GET, PUT /api/v1/preferences/organizations/{organizationId}`, per the
service `openapi.yaml`); event-driven creation is not. These existing registry
rows therefore still do not prove an integrated workflow: OD-10 acceptance,
deployed routing and `NOTIFICATION_SERVICE_URL` configuration remain pending.
