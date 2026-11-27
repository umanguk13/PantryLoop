# syntax=docker/dockerfile:1
# API Gateway. Build from the repository root:
#   docker build -f apps/api-gateway/Dockerfile -t pantryloop/api-gateway:dev .
# Node 24 runs the TypeScript sources directly (type stripping), as in development.
FROM node:24-alpine

ENV NODE_ENV=production \
    SERVICE_NAME=api-gateway \
    PORT=3000

WORKDIR /app
RUN corepack enable

# Manifests first so the dependency layer is cached until a package.json or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY libs/contracts/package.json libs/contracts/package.json
COPY libs/backend/common/package.json libs/backend/common/package.json
COPY apps/api-gateway/package.json apps/api-gateway/package.json
RUN pnpm install --frozen-lockfile --prod --filter "@pantryloop/api-gateway..."

COPY libs/contracts libs/contracts
COPY libs/backend/common libs/backend/common
COPY apps/api-gateway/src apps/api-gateway/src

USER node
WORKDIR /app/apps/api-gateway
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:${PORT}/health || exit 1
CMD ["node", "src/server.ts"]
