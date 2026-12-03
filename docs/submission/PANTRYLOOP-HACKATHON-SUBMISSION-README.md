# PantryLoop

**Submission readiness: NOT READY for a live workflow demo.** The project has
implemented Angular business feature screens and backend service code. The local
application processes respond, but policy and event integration are incomplete
and Impact has no published business summary endpoint. See the
[delivery plan](../reviews/PANTRYLOOP-HACKATHON-DELIVERY-PLAN.md) and
[final status](PANTRYLOOP-HACKATHON-FINAL-STATUS.md) before presenting.

## Problem

Good food can be discarded while nearby community organizations need food. PantryLoop
is intended to coordinate surplus-food listings, discovery, reservation, safe
collection and auditable reporting between donors and NGOs.

## Intended solution and target users

- **Donors:** publish surplus-food listings and coordinate handover.
- **NGOs:** discover eligible listings, reserve them and confirm receipt.
- **Delivery partners:** support assigned delivery tasks where enabled.
- **Platform administrators:** review organization verification and platform
  operations.

These are intended product capabilities. The current local runtime has not passed
live acceptance for the end-to-end workflow.

## Architecture

- Angular web application managed by Nx, using the approved Angular Material/CDK
  and PantryLoop design foundation.
- Central frontend API client communicates through the API Gateway.
- Gateway route registry enforces authentication, authorization and organization
  context before proxying to owning services.
- Node.js/TypeScript service boundaries include Organization, Donation, Matching,
  Reservation, Fulfillment, Impact, AI Intelligence and Notification.
- PostgreSQL/PostGIS, Redis and RabbitMQ are provided by local infrastructure
  configuration. Domain data is owned by its service; events are used where the
  domain contracts specify them.

## Technology stack

Angular, TypeScript, Nx, Node.js, Express, PostgreSQL/PostGIS, Redis, RabbitMQ,
Supabase Auth/Storage integration, Zod request/response validation and Vitest.
The repository targets Node.js 24 and pnpm 12.5.1; use the supported runtime stated
by the package manifest.

## AI contribution

The current AI-assistance UI submits text for listing suggestions, presents
confidence/uncertainty, and requires donor review. AI output is advisory and is not
food-safety certification or verified food fact. Image analysis is not enabled:
the AI contract requires an opaque organization-bound image reference that the
Donation Service does not currently issue.

## Food-rescue workflow

The intended presentation flow is donor sign-in → create and publish a donation →
NGO discovery and eligibility review → reservation → authorized self-collection →
receipt and quantity reconciliation → verified impact. This flow must not be
presented as live until the acceptance steps in the final-status report pass.

## Security and privacy

- Route registration and backend authorization are both required; hiding navigation
  is not an authorization boundary.
- Exact pickup/delivery locations must only be fetched using the existing authorized
  location-grant APIs and must never be shown in public marketplace data.
- Reservation, fulfillment and impact results must come from their real owning
  services. No frontend-only success or synthetic impact figures are acceptable.
- Keep secrets in a local ignored environment file or secret manager. Never commit
  passwords, API keys, tokens or local demo credentials.
- Synthetic data, if later seeded through existing guarded demo scripts, must be
  clearly identified as fictional and isolated from production.

## Local setup and demo instructions

1. Use Node.js 24 and pnpm 12.5.1.
2. Install from the lockfile with `pnpm install --frozen-lockfile`.
3. Create local configuration only from the repository's `.env.example`; do not
   overwrite an existing `.env`. Supply values only for an isolated demo
   environment and approved policy decisions.
4. Start the existing infrastructure using `docker compose up -d postgres redis
rabbitmq`; verify database ownership and backups before applying any bootstrap,
   seed or migration scripts.
5. Configure the service URLs and secrets from the checked-in configuration
   contracts. Use the existing Nx serve targets for the gateway and services.
6. Verify each service's readiness and the gateway's downstream routing before
   signing in. Reservation currently reports degraded readiness.
7. Do not attempt the live presentation path until the
   [final status](PANTRYLOOP-HACKATHON-FINAL-STATUS.md) is updated to DEMO READY.

There are no demo credentials in this document. An ignored local demo credential
file exists; access it only through the approved local process, never copy its
contents into reports, screenshots, source control or chat. Do not use real
partner data or production accounts for a hackathon demo.

## Release, migration and recovery notes

- The existing approved deployment baseline is documented in
  [ADR-0001](../architecture/adr/0001-hosting-and-environment.md); it requires
  manual validation and explicit approval before provisioning. No cloud
  infrastructure was created for this sprint.
- The production artifact is built with
  `pnpm nx run web:build:production --output-style=static`. Deployment must place
  a separately managed `config.json` beside the built `index.html`; never bundle
  environment URLs or secrets into Angular assets. See the
  [web configuration guide](../../apps/frontend/web/README.md).
- Local infrastructure, database bootstrap, migration and health-check procedures
  are in the [developer setup guide](../deployment/developer-setup.md). Before
  migration, confirm the database target, service-owned schemas and backup/recovery
  plan. Do not run `docker compose down -v` on data that must be retained.
- Recovery should use the existing service/database backup process and restore
  into a verified target before restarting services. No automated rollback
  procedure or tested restore evidence was established in this sprint; do not
  claim one.

## Screenshot checklist

An actual unauthenticated sign-in screenshot was captured during recovery. Capture
the remaining real, non-fabricated screens only after the live demo environment
is ready:

- [x] Unauthenticated sign-in screen.
- [ ] Donor dashboard and draft donation form.
- [ ] Published listing/status in the donor workspace.
- [ ] NGO marketplace listing, approximate location and eligibility explanation.
- [ ] Reservation details/status under the NGO account.
- [ ] Authorized self-collection/receipt and reconciliation flow.
- [ ] Verified impact figures backed by the Impact Service.

## Suggested 3–5 minute presentation (after acceptance)

1. Describe food waste and the coordination gap.
2. As a donor, create a listing and publish it; optionally show advisory text AI.
3. As an NGO, find the listing, review eligibility and reserve it.
4. Complete authorized self-collection and recipient receipt, including quantity
   reconciliation.
5. Show impact only after the backend marks completion as verified.
6. Briefly explain the service boundaries and privacy controls.

**Do not perform or claim steps 2–5 as a live demo until they pass the complete
non-intercepted E2E test.** Do not show fabricated screenshots, real-looking
synthetic partnerships, or unverified rescued-food totals.

## Current limitations and roadmap

- Core application services and web server respond, but Reservation readiness is
  degraded and the broker has no consumers.
- Gateway downstream URLs were supplied to the running processes only; persistent
  configuration, authenticated downstream routing and domain-service identities
  remain unverified or incomplete.
- The Product Owner confirms approved policy settings exist, but required
  settings were not found in the Nx serve configuration sources. Matching has
  no active local policy. Policy gaps must remain fail-closed.
- Impact Service currently publishes operational endpoints only, not dashboard
  data APIs.
- AI image analysis, delivery-partner workflows, notifications, native apps and
  advanced analytics are not prerequisites for claiming an accepted core demo.

Future work, in order: establish an isolated demo runtime, complete live core
workflow acceptance, add an approved verified-impact read contract, then consider
image AI and delivery-partner enhancements.
