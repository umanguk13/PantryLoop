# Security and Privacy

## Authorization
On every protected request, the backend checks: authentication, active account, organization membership, role, organization status, resource ownership, assignment and purpose. UI hiding is not authorization. Ownership comes from the authenticated context, never from a client-supplied organization ID alone. Prevent IDOR. Each service validates the user token itself and does not rely only on the gateway.

## Internal calls
Service-to-service calls use authenticated, scoped, short-lived service tokens. Internal endpoints (`/internal/v1`) are not routed by the gateway and are reachable only on the private network.

## No direct client-to-database access
Clients never query PostgreSQL, the Supabase Data API (PostgREST) or Supabase client data APIs. If Supabase is the database host, the Data API is disabled or all service schemas are unexposed and privileges are revoked from `anon` and `authenticated`. Clients use Supabase only for Auth sessions and for signed-URL file access that backend services issue.

## Location privacy (P0)
- Public and private location data are separate. Public data: approximate locality and coordinates, public label. Private data: exact address and coordinates, stored in separate tables or columns with restricted access. Never mix them in one payload shape.
- Marketplace payloads contain only public name or alias, food details and approximate locality/distance. No exact address, private coordinates, contact person, phone or email.
- Exact address is released only through a LocationAccessGrant: reservation or task, recipient organization, authorized user, purpose, grant time, expiry, revocation time.
- Donor approval is required by default before exact pickup address release for NGO self-collection. Changing this default needs Product Owner approval.
- Revalidate role, membership, assignment, reservation/task status and grant on every request.
- Delivery: only the currently assigned operator sees route details. Reassignment, cancellation or completion ends access immediately.
- Disclosure responses are `Cache-Control: no-store`, never logged, never cached by the service worker, never placed in URLs or events.
- Cross-service disclosure design: ADR-0002.

## Consent records
Every disclosure authorization stores a consent record with user, purpose, policy version and timestamp, plus the reservation or task it applies to. A public storefront address designation is a separate consent from private address disclosure.

## Audit
- Each service owns an append-only audit table in its own schema. The runtime database role has insert and select only. No update or delete.
- Audit every successful sensitive disclosure, relevant failed unauthorized attempt, admin action and role or membership change.
- A consolidated audit read model supports admin search. Audit events carry no private address or contact data.
- Audit events are separate from diagnostic logs.

## Storage and images
- Supabase Storage buckets are private. Access is only through signed URLs with a short, configurable expiry (`STORAGE_SIGNED_URL_TTL_SECONDS`, value set in the owning spec).
- On upload the server validates content type, size and magic bytes, then strips EXIF and GPS metadata before storing or passing the image to the AI service.
- Original files with metadata are not retained.

## OTP
OTPs are stored hashed (with a server-side secret), never in plaintext. Retry limits and expiry are configurable (`OTP_MAX_ATTEMPTS`, `OTP_TTL_SECONDS`). Values are decided in PL-008, not here.

## Administrators
No administrator impersonation of users by default. Admins act under their own identity, and every action is audited. Any impersonation feature needs Product Owner approval and its own audit design.

## Contacts and notifications
Personal phone and email are hidden by default and never appear in notifications, logs, analytics, URLs or error messages.

## Secrets
No secrets in Angular, Capacitor or Electron bundles. Never expose the Supabase service-role key to a client. No real secrets in git. Maintain `.env.example` only.

## Electron
contextIsolation=true, nodeIntegration=false, preload bridge with an IPC allowlist, validated IPC, controlled navigation and external links.

## API
Rate-limit auth, AI and sensitive endpoints. Restrict CORS. Safe error envelope with stable codes.

## AI
AI output is a suggestion. Never accept it as a food-safety, quantity, expiry, temperature or eligibility claim.

## Data
Least-privilege database roles: one runtime role (DML on its own schema only, no DDL) and one migration role (DDL on its own schema only) per service. Encrypt in transit and at rest where supported. Retention and deletion policy is DESIGN IN SPEC. Test backup and restore.
