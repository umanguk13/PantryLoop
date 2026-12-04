# Technology Baseline (LOCKED)

Do not change any item here without the change-control process in architecture.md. Never revert to Next.js or a single API.

| Area | Decision |
|---|---|
| Frontend | Angular + TypeScript in an Nx monorepo |
| Web | Angular PWA |
| Mobile | Capacitor (Android/iOS) wrapping the same Angular app |
| Desktop | Electron (Windows/macOS/Linux) wrapping the same Angular renderer |
| Backend | Node.js + Express + TypeScript, domain microservices |
| AI service | Python + FastAPI, Pydantic schemas |
| Database | PostgreSQL + PostGIS, Prisma (explicit tested SQL for PostGIS) |
| Auth / files | Supabase Auth and Storage |
| Cache / rate limits | Redis |
| Messaging | RabbitMQ |
| Maps | Leaflet + OpenStreetMap; OSRM or OpenRouteService behind an adapter |
| Packaging | Docker, Docker Compose for local development |

## Avoid in Phase 1
Kubernetes (decided: none in Phase 1), service mesh, Kafka, more services than the defined domains, event sourcing, distributed transactions.

## Tooling decisions (Product Owner approved)
- Package manager: pnpm, exact version pinned through the `packageManager` field in the root `package.json`. Proposed pin: 12.5.1, the version installed on the dev machine. PL-000 task 1 confirms it before pinning.
- Node.js 24, pinned in `.nvmrc` and `engines`. Per the Node release schedule (checked 2026-11-24) Node 24 is in maintenance LTS since 2026-10-20 and supported to 2028-04-30. Node 26 became LTS on 2026-10-28. The dev machine has Node 26, so use a version manager. Moving to Node 26 needs a Product Owner decision.
- Python 3.13 for the AI service, pinned in `.python-version`. Not installed yet.

## Hosting and environment (details and alternatives in ADR-0001)
- Cloud: AWS, region ap-south-1 (Mumbai).
- Budget: infrastructure target 15,000 INR per month. Planning ceiling 20,000 INR per month.
- Preferred initial database proposal: Supabase PostgreSQL (Mumbai). It is accepted only after validating PostGIS support, custom per-service roles, connection pooling with Prisma, and restriction of the Supabase Data API. Fallback: Amazon RDS PostgreSQL in ap-south-1.
- A single EC2 instance running Docker Compose is acceptable for hackathon demonstration only. It is not the production architecture.
- Do not provision cloud resources without explicit Product Owner approval.

## Phase split
- PL-000: Nx workspace, backend foundation, gateway and service skeletons, AI service skeleton, contracts, Docker Compose, database roles, CI, observability. Frontend projects are minimal placeholders only.
- PL-001: Angular application shell, shared Angular libraries, PWA, Capacitor, Electron, platform adapters.
