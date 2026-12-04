# syntax=docker/dockerfile:1
# Reservation Service. Build from the repository root:
#   docker build -f apps/services/reservation-service/Dockerfile -t pantryloop/reservation-service:dev .
# Node 24 runs the TypeScript sources directly (type stripping), as in development.
FROM node:24-alpine

ENV NODE_ENV=production \
    SERVICE_NAME=reservation-service \
    PORT=3004

WORKDIR /app
RUN corepack enable

# Manifests first so the dependency layer is cached until a package.json or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY libs/contracts/package.json libs/contracts/package.json
COPY libs/backend/common/package.json libs/backend/common/package.json
COPY apps/services/reservation-service/package.json apps/services/reservation-service/package.json
RUN pnpm install --frozen-lockfile --prod --filter "@pantryloop/reservation-service..."

COPY libs/contracts libs/contracts
COPY libs/backend/common libs/backend/common
COPY apps/services/reservation-service/src apps/services/reservation-service/src

USER node
WORKDIR /app/apps/services/reservation-service
EXPOSE 3004
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:${PORT}/health || exit 1
CMD ["node", "src/server.ts"]
