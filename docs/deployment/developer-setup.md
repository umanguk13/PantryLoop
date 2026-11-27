# Developer setup (local)

Goal (N1): fresh clone to running local infrastructure in 15 minutes on a machine that already has Docker and Node. Measured times are in the last section.

All values below are local-development placeholders from `.env.example`. Never commit `.env` or put real secrets in docs.

## Prerequisites

| Tool                   | Version                | Source of truth                       |
| ---------------------- | ---------------------- | ------------------------------------- |
| Node.js                | 24                     | `.nvmrc`, `engines` in `package.json` |
| pnpm                   | 12.5.1                 | `packageManager` in `package.json`    |
| Docker with Compose v2 | recent                 | `docker-compose.yml`                  |
| Python                 | 3.13 (AI service only) | `.python-version`                     |

Use a Node version manager (nvm, fnm or Volta) to get Node 24: `nvm use` reads `.nvmrc`. Install pnpm with `corepack enable` or `npm install -g pnpm@12.5.1`.

## Steps

```powershell
git clone <repository-url> pantryloop
cd pantryloop
pnpm install --frozen-lockfile        # 1. dependencies (also downloads the Prisma engines)
cp .env.example .env                  # 2. local config (PowerShell: Copy-Item .env.example .env)
docker compose up -d --wait           # 3. PostgreSQL/PostGIS, Redis, RabbitMQ; returns when all are healthy
pnpm rabbitmq:bootstrap                # 3b. RabbitMQ exchange, queues, dead-letter queues (idempotent)
pnpm db:bootstrap                     # 4. schemas, per-service runtime and migration roles, grants
pnpm db:migrate                       # 5. Prisma baseline migrations for each Node service
```

Infrastructure endpoints (bound to 127.0.0.1): PostgreSQL `localhost:5433`, Redis `localhost:6379`, RabbitMQ `localhost:5672`, RabbitMQ management UI `http://localhost:15672`. Ports and passwords come from `.env`.

`pnpm db:bootstrap` is re-runnable. Rerunning it resets role passwords to the values in `.env`.

### AI service (optional, Python 3.13)

The Nx targets of `ai-intelligence-service` run `tools/scripts/python/run.mjs`, which uses `$PANTRYLOOP_PYTHON`, then `services/ai-intelligence-service/.venv`, then `python3`/`python` on PATH.

```powershell
python -m venv services/ai-intelligence-service/.venv
services/ai-intelligence-service/.venv/Scripts/python -m pip install -e "services/ai-intelligence-service[dev]"
```

Use `.venv/bin/python` on macOS and Linux.

## Verify

```powershell
pnpm format                # prettier --check
pnpm lint
pnpm typecheck
pnpm test
pnpm validate:openapi
pnpm db:validate-migrations
pnpm build
```

Other scripts: `pnpm test:boundaries`, `pnpm test:openapi`, `pnpm test:db` (needs Docker), `pnpm generate:services:check`, `pnpm generate:prisma:check`, `pnpm format:write`. Run any Nx target directly with `pnpm nx <target> <project>`.

## Stop and reset

```powershell
docker compose down        # stop, keep data
docker compose down -v     # stop and delete local database, Redis and RabbitMQ volumes
```

## Troubleshooting

- Port already in use: change `POSTGRES_PORT`, `REDIS_PORT`, `RABBITMQ_PORT` or `RABBITMQ_MANAGEMENT_PORT` in `.env`. If you change `POSTGRES_PORT`, update the port in every `*_DATABASE_URL` too.
- `pnpm db:bootstrap` says `service "postgres" is not running`: it calls `docker compose exec`, so run it from the repository root with the same Compose project that started the containers. Do not use a different `-p` project name for the later steps.
- `P1000 Authentication failed` in `pnpm db:migrate`: run `pnpm db:bootstrap` first, and check the passwords in the `*_DATABASE_URL` values match the `*_PASSWORD` values.
- Windows paths and line endings: `.editorconfig` and Prettier govern formatting. Do not reformat unrelated files.
- Supabase and AI provider variables stay as placeholders until you have your own project. The local infrastructure does not need them.

## Measured setup time against N1

Measured on 2026-11-26, Windows, Docker 29.8.1, Node v26.13.1 (not the pinned 24), pnpm 12.5.1. The run used a copy of the working tree without `node_modules`, `.git`, `.nx`, `.venv` and `.env`, with `.env.example` copied to `.env`, and a separate Compose project name so existing local volumes were untouched.

| Step                                                                      | Time                                    |
| ------------------------------------------------------------------------- | --------------------------------------- |
| `pnpm install --frozen-lockfile`                                          | 2 min 1 s (121 s)                       |
| `docker compose up -d --wait` (all three services healthy, fresh volumes) | 14 s (19 s on an earlier first attempt) |
| `pnpm db:bootstrap`                                                       | 5 s                                     |
| `pnpm db:migrate` (7 services)                                            | 41 s                                    |
| Total of timed steps                                                      | about 3 min 1 s                         |

Limits of this measurement:

- Docker images (`postgis/postgis:17-3.5`, `redis:7-alpine`, `rabbitmq:4-management`) were already on the machine. Image download time was not measured and depends on bandwidth.
- The pnpm package store was already warm from earlier installs, so a first install on a clean machine will take longer.
- `git clone`, installing Node/Docker, and the optional Python 3.13 venv were not timed. Python is not installed on the measuring machine.
- The run used Node 26, not the pinned Node 24. pnpm did not block it.

The timed steps are well inside the 15-minute target. Whether the target holds on a cold machine with image pulls and an empty pnpm store is not confirmed.
