# ADR-0004: Angular cross-platform packaging (PWA, Capacitor, Electron)

Status: Proposed. Awaiting Product Owner acceptance. Implemented in PL-001.
Date: 2026-11-25

## Context

The technology baseline is locked: Angular and TypeScript in an Nx monorepo, an Angular PWA for web, Capacitor (Android and iOS) for mobile, and Electron (Windows, macOS, Linux) for desktop. The repository rule is one frontend codebase with no separate business implementations per platform. PL-000 only creates placeholder Nx projects under `apps/frontend/{web,mobile,desktop}`. PL-001 builds the real applications.

## Decision (proposal)

### 1. One Angular codebase, three packages

- `apps/frontend/web` is the Angular application and PWA.
- `apps/frontend/mobile` packages the same Angular build with Capacitor.
- `apps/frontend/desktop` packages the same Angular renderer with Electron.
- Business logic, forms, validation, routing and API access live in `libs/frontend/{core,shared,features}`, not in the mobile or desktop projects.

### 2. Platform adapters

Platform differences (camera, geolocation, file picking, notifications, secure storage, external links, deep links) sit behind interfaces in `libs/frontend/core/platform`. Each platform supplies an adapter. Feature libraries depend only on the interface. Web is the default adapter.

### 3. Security constraints carried from `security.md`

- No secrets in Angular, Capacitor or Electron bundles. The Supabase service-role key is never present in a client.
- Clients never access PostgreSQL or the Supabase Data API. They call the gateway only. Supabase is used for Auth sessions and for signed-URL file access that backend services issue.
- Disclosure responses (exact address, route details) are `Cache-Control: no-store`. The PWA service worker must not cache them and they must not appear in URLs.
- Electron: `contextIsolation=true`, `nodeIntegration=false`, preload bridge with an IPC allowlist, validated IPC, controlled navigation and external links.

### 4. Nx structure

Nx tags and `@nx/enforce-module-boundaries` apply to frontend libraries as they do to the backend. Mobile and desktop projects may import `libs/frontend` and `libs/contracts`, never backend code.

### 5. Testing

Capacitor smoke tests and Electron security and build tests are platform tests (PL-001). Playwright E2E runs against the web build.

## Alternatives considered

- Next.js or another web framework: reverts a locked decision. Rejected.
- Separate native apps (Kotlin, Swift, .NET): multiplies business implementations. Rejected.
- PWA only: does not satisfy the locked mobile and desktop packaging decisions.
- React Native or Flutter: outside the locked baseline.

## Consequences

- Every platform shares the same defects and the same fixes, and the web build is the reference.
- Adapter interfaces must be designed before feature work starts in PL-001, or features will leak platform calls.
- Store distribution, signing and update channels for mobile and desktop are not decided here. They need their own decision before release.
- Offline behavior, push notification provider and installer formats are not decided here.
- Changing any locked frontend item needs the change-control process in `architecture.md`.
