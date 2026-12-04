# syntax=docker/dockerfile:1
# Notification Service. Build from the repository root:
#   docker build -f apps/services/notification-service/Dockerfile -t pantryloop/notification-service:dev .
# Node 24 runs the TypeScript sources directly (type stripping), as in development.
FROM node:24-alpine

ENV NODE_ENV=production \
    SERVICE_NAME=notification-service \
    PORT=3006

WORKDIR /app
RUN corepack enable

# Manifests first so the dependency layer is cached until a package.json or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY libs/contracts/package.json libs/contracts/package.json
COPY libs/backend/common/package.json libs/backend/common/package.json
COPY apps/services/notification-service/package.json apps/services/notification-service/package.json
RUN pnpm install --frozen-lockfile --prod --filter "@pantryloop/notification-service..."

COPY libs/contracts libs/contracts
COPY libs/backend/common libs/backend/common
COPY apps/services/notification-service/src apps/services/notification-service/src

USER node
WORKDIR /app/apps/services/notification-service
EXPOSE 3006
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:${PORT}/health || exit 1
CMD ["node", "src/server.ts"]
