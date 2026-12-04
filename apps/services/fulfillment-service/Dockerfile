# syntax=docker/dockerfile:1
# Fulfillment Service. Build from the repository root:
#   docker build -f apps/services/fulfillment-service/Dockerfile -t pantryloop/fulfillment-service:dev .
# Node 24 runs the TypeScript sources directly (type stripping), as in development.
FROM node:24-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY libs/contracts/package.json libs/contracts/package.json
COPY libs/backend/common/package.json libs/backend/common/package.json
COPY apps/services/fulfillment-service/package.json apps/services/fulfillment-service/package.json
RUN pnpm install --frozen-lockfile --filter "@pantryloop/fulfillment-service..."
COPY apps/services/fulfillment-service/prisma apps/services/fulfillment-service/prisma
COPY apps/services/fulfillment-service/prisma.config.ts apps/services/fulfillment-service/prisma.config.ts
WORKDIR /app/apps/services/fulfillment-service
RUN pnpm exec prisma generate --config prisma.config.ts

FROM node:24-alpine

ENV NODE_ENV=production \
    SERVICE_NAME=fulfillment-service \
    PORT=3005

WORKDIR /app
RUN corepack enable

# Manifests first so the dependency layer is cached until a package.json or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY libs/contracts/package.json libs/contracts/package.json
COPY libs/backend/common/package.json libs/backend/common/package.json
COPY apps/services/fulfillment-service/package.json apps/services/fulfillment-service/package.json
RUN pnpm install --frozen-lockfile --prod --filter "@pantryloop/fulfillment-service..."

COPY libs/contracts libs/contracts
COPY libs/backend/common libs/backend/common
COPY apps/services/fulfillment-service/src apps/services/fulfillment-service/src
COPY --from=build /app/apps/services/fulfillment-service/src/modules/fulfillment/infrastructure/prisma/generated apps/services/fulfillment-service/src/modules/fulfillment/infrastructure/prisma/generated

USER node
WORKDIR /app/apps/services/fulfillment-service
EXPOSE 3005
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:${PORT}/health || exit 1
CMD ["node", "src/server.ts"]
