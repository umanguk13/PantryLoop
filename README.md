# PantryLoop

PantryLoop is an AI-powered food rescue and redistribution platform that connects restaurants, supermarkets, food donors, NGOs, and communities through one intelligent ecosystem. The platform helps surplus food reach organizations and people who can use it before it becomes waste.

## Setup

Requirements: Node.js 24 (`.nvmrc`), pnpm 12.5.1, Docker with Compose. Python 3.13 is needed only for the AI service.

```sh
pnpm install --frozen-lockfile
cp .env.example .env            # local placeholders only; never commit .env
docker compose up -d --wait     # PostgreSQL/PostGIS, Redis, RabbitMQ
pnpm rabbitmq:bootstrap          # exchange, queues, dead-letter queues
pnpm db:bootstrap               # schemas, roles, grants
pnpm db:migrate                 # Prisma baseline migrations
```

Check the workspace with `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build`.

Full guide, troubleshooting and measured setup times: [docs/deployment/developer-setup.md](docs/deployment/developer-setup.md).
