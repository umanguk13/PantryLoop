# syntax=docker/dockerfile:1
# Donation Service. Build from the repository root:
#   docker build -f apps/services/donation-service/Dockerfile -t pantryloop/donation-service:dev .
# Node 24 runs the TypeScript sources directly (type stripping), as in development.
#
# Two stages. The build stage installs the Prisma CLI (a dev dependency) and generates the runtime client, which
# is git-ignored and so never part of the build context. The runtime stage installs production dependencies only,
# including sharp's musl binary on Alpine, and copies the generated client from the build stage.

FROM node:24-alpine AS build
WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY libs/contracts/package.json libs/contracts/package.json
COPY libs/backend/common/package.json libs/backend/common/package.json
COPY apps/services/donation-service/package.json apps/services/donation-service/package.json
RUN pnpm install --frozen-lockfile --filter "@pantryloop/donation-service..."

COPY apps/services/donation-service/prisma apps/services/donation-service/prisma
COPY apps/services/donation-service/prisma.config.ts apps/services/donation-service/prisma.config.ts
WORKDIR /app/apps/services/donation-service
# The datasource URL is only read by migrate commands. Generating the client needs no database.
RUN pnpm exec prisma generate --config prisma.config.ts

FROM node:24-alpine
ENV NODE_ENV=production \
    SERVICE_NAME=donation-service \
    PORT=3002

WORKDIR /app
RUN corepack enable

# Manifests first so the dependency layer is cached until a package.json or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY libs/contracts/package.json libs/contracts/package.json
COPY libs/backend/common/package.json libs/backend/common/package.json
COPY apps/services/donation-service/package.json apps/services/donation-service/package.json
RUN pnpm install --frozen-lockfile --prod --filter "@pantryloop/donation-service..."

COPY libs/contracts libs/contracts
COPY libs/backend/common libs/backend/common
COPY apps/services/donation-service/src apps/services/donation-service/src
COPY --from=build /app/apps/services/donation-service/src/modules/donation/infrastructure/prisma/generated apps/services/donation-service/src/modules/donation/infrastructure/prisma/generated

USER node
WORKDIR /app/apps/services/donation-service
EXPOSE 3002
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:${PORT}/health || exit 1
CMD ["node", "src/server.ts"]
