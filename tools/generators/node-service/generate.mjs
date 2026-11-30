// Generates the API gateway and the seven Node service skeletons so they cannot drift apart.
//   node tools/generators/node-service/generate.mjs           write files
//   node tools/generators/node-service/generate.mjs --check   exit 1 if any file differs from the generator output
// Generated files are formatted with the repository Prettier, so `prettier --check .` stays green.
// Only skeleton files are owned by this script. Feature code added later under src/modules is
// never touched, but edits to the generated files themselves are overwritten (or reported by --check).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Ports are a proposal for local development. Docker Compose (task 14) may remap them. */
export const PROJECTS = [
  {
    name: "api-gateway",
    scope: "api-gateway",
    dir: "apps/api-gateway",
    kind: "gateway",
    port: 3000,
    title: "API Gateway",
    description:
      "Token validation, routing, request IDs, rate limits, versioning and the safe error envelope. No domain logic and no domain data.",
  },
  ...[
    [
      "organization",
      3001,
      "Organizations, public profiles, private contacts, memberships, roles, verification, service areas and NGO capabilities.",
    ],
    [
      "donation",
      3002,
      "Donations, images, listing lifecycle, food declarations, public and private location and quantity history.",
    ],
    [
      "matching",
      3003,
      "Eligibility policy versions, deterministic scoring, explanations and the marketplace discovery projection.",
    ],
    [
      "reservation",
      3004,
      "Reservations, active-reservation integrity, deadlines, cancellation, release and donor approval.",
    ],
    [
      "fulfillment",
      3005,
      "Fulfillment mode, tasks, assignment, OTP and evidence, location access grants, handover, receipt, reconciliation, incidents and verified completion.",
    ],
    [
      "notification",
      3006,
      "Templates, preferences and delivery attempts with privacy-safe payloads.",
    ],
    [
      "impact",
      3007,
      "Projections from verified completion events, reports and dashboard read models.",
    ],
  ].map(([domain, port, description]) => ({
    name: `${domain}-service`,
    scope: domain,
    dir: `apps/services/${domain}-service`,
    kind: "service",
    port,
    title: `${domain[0].toUpperCase()}${domain.slice(1)} Service`,
    description,
    domain,
  })),
];

const LAYERS = ["domain", "application", "infrastructure", "presentation"];

function describe(p) {
  const depth = p.dir.split("/").length;
  const up = "../".repeat(depth);
  const envPrefix = p.name.endsWith("-service")
    ? p.scope.toUpperCase()
    : undefined;
  // The one dependency a skeleton probes first: PostgreSQL for services, Redis (rate limits) for the gateway.
  const primary =
    p.kind === "gateway"
      ? {
          name: "redis",
          env: "REDIS_URL",
          scheme: "redis",
          critical: false,
          port: 6379,
        }
      : {
          name: "database",
          env: `${envPrefix}_DATABASE_URL`,
          scheme: "postgresql",
          critical: true,
          port: 5432,
        };
  return { ...p, depth, up, primary };
}

const json = (value) => JSON.stringify(value, null, 2);

function packageJson(p) {
  return json({
    name: `@pantryloop/${p.name}`,
    version: "0.0.0",
    private: true,
    type: "module",
    dependencies: {
      "@pantryloop/backend-common": "workspace:*",
      "@pantryloop/contracts": "workspace:*",
      express: "^5.3.0",
      zod: "^4.6.7",
    },
  });
}

function projectJson(p) {
  return json({
    name: p.name,
    $schema: `${p.up}node_modules/nx/schemas/project-schema.json`,
    projectType: "application",
    sourceRoot: `${p.dir}/src`,
    tags: [
      p.kind === "gateway" ? "type:app" : "type:service",
      `scope:${p.scope}`,
    ],
    targets: {
      test: {
        executor: "nx:run-commands",
        options: {
          command: 'node --test "tests/**/*.test.ts"',
          cwd: p.dir,
        },
      },
      serve: {
        executor: "nx:run-commands",
        continuous: true,
        options: {
          command: "node src/server.ts",
          cwd: p.dir,
          env: { SERVICE_NAME: p.name, PORT: String(p.port) },
        },
      },
      ...(p.kind === "service"
        ? {
            "db:migrate": {
              executor: "nx:run-commands",
              cache: false,
              options: {
                command: `node tools/scripts/db/migrate.mjs ${p.domain}`,
                cwd: ".",
              },
            },
          }
        : {}),
      "docker-build": {
        executor: "nx:run-commands",
        cache: false,
        options: {
          command: `docker build -f ${p.dir}/Dockerfile -t pantryloop/${p.name}:dev .`,
          cwd: ".",
        },
      },
    },
  });
}

function tsconfig(p) {
  return json({
    extends: `${p.up}tsconfig.base.json`,
    compilerOptions: {
      rootDir: p.up.slice(0, -1),
      outDir: `${p.up}dist/out-tsc/${p.dir}`,
      tsBuildInfoFile: `${p.up}dist/out-tsc/${p.dir}/tsconfig.tsbuildinfo`,
      emitDeclarationOnly: true,
      allowImportingTsExtensions: true,
      verbatimModuleSyntax: true,
      erasableSyntaxOnly: true,
      types: ["node"],
    },
    include: [
      "src/**/*.ts",
      "tests/**/*.ts",
      `${p.up}libs/backend/common/src/**/*.ts`,
      `${p.up}libs/contracts/src/**/*.ts`,
      `${p.up}libs/contracts/schemas/*.json`,
    ],
  });
}

function dockerfile(p) {
  return `# syntax=docker/dockerfile:1
# ${p.title}. Build from the repository root:
#   docker build -f ${p.dir}/Dockerfile -t pantryloop/${p.name}:dev .
# Node 24 runs the TypeScript sources directly (type stripping), as in development.
FROM node:24-alpine

ENV NODE_ENV=production \\
    SERVICE_NAME=${p.name} \\
    PORT=${p.port}

WORKDIR /app
RUN corepack enable

# Manifests first so the dependency layer is cached until a package.json or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY libs/contracts/package.json libs/contracts/package.json
COPY libs/backend/common/package.json libs/backend/common/package.json
COPY ${p.dir}/package.json ${p.dir}/package.json
RUN pnpm install --frozen-lockfile --prod --filter "@pantryloop/${p.name}..."

COPY libs/contracts libs/contracts
COPY libs/backend/common libs/backend/common
COPY ${p.dir}/src ${p.dir}/src

USER node
WORKDIR /app/${p.dir}
EXPOSE ${p.port}
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \\
  CMD wget -q -O /dev/null http://127.0.0.1:\${PORT}/health || exit 1
CMD ["node", "src/server.ts"]
`;
}

function configTs(p) {
  // The gateway config grew in PL-002 (CORS, JWT, rate limits, service identity), so it is kept as a full template.
  if (p.kind === "gateway") {
    return readFileSync(
      join(
        repoRoot,
        "tools/generators/node-service/templates",
        "gateway-config.ts.tpl",
      ),
      "utf8",
    );
  }
  const optional = (key) => `  ${key}: optionalUrl,`;
  const keys =
    p.kind === "gateway"
      ? [
          optional("REDIS_URL"),
          // Origin of the one downstream the gateway forwards to so far (task 10).
          optional("ORGANIZATION_SERVICE_URL"),
          "  UPSTREAM_TIMEOUT_MS: z.coerce.number().int().min(100).max(60000).default(5000),",
        ]
      : [
          optional(p.primary.env),
          optional("REDIS_URL"),
          optional("RABBITMQ_URL"),
        ];
  return `import { baseConfigSchema, loadConfigOrExit } from "@pantryloop/backend-common";
import { z } from "zod";

/** An empty value counts as not set, so Compose files can leave variables blank. */
const optionalUrl = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.url().optional(),
);

/**
 * Environment of ${p.name}. Names follow the inventory in design.md.
 * Connection URLs are optional in the skeleton and only feed readiness checks.
 */
export const serviceConfigSchema = baseConfigSchema.extend({
${keys.join("\n")}
});

export type ServiceConfig = z.output<typeof serviceConfigSchema>;

/** Validate the environment. Invalid configuration blocks startup. */
export const loadServiceConfig = (): ServiceConfig =>
  loadConfigOrExit(serviceConfigSchema);
`;
}

function observabilityTs() {
  return `import { createLogger, createMetricsRegistry } from "@pantryloop/backend-common";
import type { Logger, MetricsRegistry } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";

export interface Observability {
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
}

export function createObservability(config: ServiceConfig): Observability {
  return {
    logger: createLogger({
      service: config.SERVICE_NAME,
      level: config.LOG_LEVEL,
    }),
    metrics: createMetricsRegistry(config.SERVICE_NAME),
  };
}
`;
}

function dependencyChecksTs(p) {
  const calls =
    p.kind === "gateway"
      ? [
          `    tcpDependencyCheck({
      name: "redis",
      url: config.REDIS_URL,
      defaultPort: 6379,
      critical: false,
    }),`,
        ]
      : [
          `    tcpDependencyCheck({
      name: "database",
      url: config.${p.primary.env},
      defaultPort: 5432,
      critical: true,
    }),`,
          `    tcpDependencyCheck({
      name: "rabbitmq",
      url: config.RABBITMQ_URL,
      defaultPort: 5672,
      critical: false,
    }),`,
          `    tcpDependencyCheck({
      name: "redis",
      url: config.REDIS_URL,
      defaultPort: 6379,
      critical: false,
    }),`,
        ];
  const note =
    p.kind === "gateway"
      ? "Redis (rate limits) degrades readiness instead of failing it."
      : "PostgreSQL fails readiness. RabbitMQ and Redis report degraded (design.md, failure behavior).";
  return `import { tcpDependencyCheck } from "@pantryloop/backend-common";
import type { DependencyCheck } from "@pantryloop/backend-common";
import type { ServiceConfig } from "../config/config.ts";

/**
 * Dependencies reported by /ready. ${note}
 * A dependency whose URL is not configured is left out. Real clients replace
 * these reachability probes when the database and broker are wired in.
 */
export function buildDependencyChecks(config: ServiceConfig): DependencyCheck[] {
  return [
${calls.join("\n")}
  ].filter((check): check is DependencyCheck => check !== undefined);
}
`;
}

function appTs(p) {
  const mountNote =
    p.kind === "gateway"
      ? "Authentication and rate limiting mount before the proxy (PL-002)."
      : "Domain routers mount here under /api/v1 and /internal/v1.";
  const isGateway = p.kind === "gateway";
  const isOrganization = p.name === "organization-service";
  const mount = isGateway
    ? `  app.use(
    createDownstreamProxy({
      routes: [
        {
          prefix: "/api/v1/organizations",
          service: "organization-service",
          baseUrl: config.ORGANIZATION_SERVICE_URL,
        },
      ],
      logger,
      timeoutMs: config.UPSTREAM_TIMEOUT_MS,
    }),
  );
`
    : isOrganization
      ? `  // Non-domain probe used to verify gateway routing and correlation ID propagation (task 10).
  app.get("/api/v1/organizations/ping", (_req, res) => {
    logger.info("Ping handled");
    res.json({ status: "ok", service: config.SERVICE_NAME });
  });
`
      : "";
  return `import {
  correlationIdMiddleware,
  createHealthRouter,
  createMetricsRouter,
  errorHandler,
  metricsMiddleware,
  notFoundHandler,
} from "@pantryloop/backend-common";
import type {
  DependencyCheck,
  Logger,
  MetricsRegistry,
} from "@pantryloop/backend-common";
import express from "express";
import type { Express } from "express";
import type { ServiceConfig } from "./config/config.ts";
${isGateway ? `import { createDownstreamProxy } from "./middleware/downstream-proxy.ts";\n` : ""}
export interface AppDependencies {
  readonly config: ServiceConfig;
  readonly logger: Logger;
  readonly metrics: MetricsRegistry;
  readonly checks: readonly DependencyCheck[];
  /** True once shutdown started, so /ready fails and the load balancer drains traffic. */
  readonly isShuttingDown: () => boolean;
  readonly checkTimeoutMs?: number;
}

export function createApp(deps: AppDependencies): Express {
  const { config, logger, metrics } = deps;
  const app = express();
  app.disable("x-powered-by");
  app.use(correlationIdMiddleware());
  app.use(metricsMiddleware(metrics));
  app.use(
    createHealthRouter({
      serviceName: config.SERVICE_NAME,
      checks: deps.checks,
      isShuttingDown: deps.isShuttingDown,
      ...(deps.checkTimeoutMs === undefined
        ? {}
        : { checkTimeoutMs: deps.checkTimeoutMs }),
    }),
  );
  app.use(createMetricsRouter(metrics, { enabled: config.METRICS_ENABLED }));
  // ${mountNote}
${mount}  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}
`;
}

function serverTs() {
  return `import { registerGracefulShutdown } from "@pantryloop/backend-common";
import { createApp } from "./app.ts";
import { loadServiceConfig } from "./config/config.ts";
import { buildDependencyChecks } from "./observability/dependency-checks.ts";
import { createObservability } from "./observability/observability.ts";

const config = loadServiceConfig();
const { logger, metrics } = createObservability(config);

const app = createApp({
  config,
  logger,
  metrics,
  checks: buildDependencyChecks(config),
  // Read only after the server is listening, so the later declaration is safe.
  isShuttingDown: () => shutdown.isShuttingDown(),
});

const server = app.listen(config.PORT, () => {
  logger.info("Service listening", { port: config.PORT });
});
const shutdown = registerGracefulShutdown({ server, logger });
`;
}

function testTs(p) {
  const { primary } = p;
  const closedPortUrl = `${primary.scheme}://127.0.0.1:\${port}`;
  const expectedStatus = primary.critical ? "fail" : "degraded";
  const expectedHttp = primary.critical ? 503 : 200;
  return `import assert from "node:assert/strict";
import type { Server } from "node:http";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import type { DependencyCheck } from "@pantryloop/backend-common";
import { validateErrorEnvelope } from "@pantryloop/contracts";
import { createApp } from "../src/app.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { buildDependencyChecks } from "../src/observability/dependency-checks.ts";
import { createObservability } from "../src/observability/observability.ts";

const SERVICE = "${p.name}";

interface Options {
  readonly env?: Record<string, string>;
  readonly checks?: DependencyCheck[];
  readonly shuttingDown?: boolean;
}

async function withApp<T>(
  options: Options,
  run: (url: string) => Promise<T>,
): Promise<T> {
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: SERVICE,
    PORT: "${p.port}",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...options.env,
  });
  const { logger, metrics } = createObservability(config);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: options.checks ?? buildDependencyChecks(config),
    isShuttingDown: () => options.shuttingDown ?? false,
    checkTimeoutMs: 500,
  });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const { port } = server.address() as AddressInfo;
    return await run(\`http://127.0.0.1:\${port}\`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** A TCP port that accepts connections until close() is called. */
async function listeningPort(): Promise<{ port: number; close: () => void }> {
  const server = createServer();
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  return {
    port: (server.address() as AddressInfo).port,
    close: () => server.close(),
  };
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const { port, close } = await listeningPort();
  close();
  return port;
}

test("GET /health returns 200 and echoes a correlation ID", async () => {
  await withApp({}, async (url) => {
    const res = await fetch(\`\${url}/health\`, {
      headers: { "x-correlation-id": "trace-health-1" },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok", service: SERVICE });
    assert.equal(res.headers.get("x-correlation-id"), "trace-health-1");
  });
});

test("GET /ready is ok when nothing is configured", async () => {
  await withApp({}, async (url) => {
    const res = await fetch(\`\${url}/ready\`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      status: "ok",
      service: SERVICE,
      checks: {},
    });
  });
});

test("GET /ready reports a reachable dependency as up", async () => {
  const { port, close } = await listeningPort();
  try {
    await withApp(
      { env: { ${primary.env}: \`${primary.scheme}://127.0.0.1:\${port}\` } },
      async (url) => {
        const res = await fetch(\`\${url}/ready\`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as { status: string; checks: object };
        assert.equal(body.status, "ok");
        assert.deepEqual(body.checks, { ${primary.name}: "up" });
      },
    );
  } finally {
    close();
  }
});

test("GET /ready reflects an unreachable ${primary.name} (${expectedStatus})", async () => {
  const port = await closedPort();
  await withApp({ env: { ${primary.env}: \`${closedPortUrl}\` } }, async (url) => {
    const res = await fetch(\`\${url}/ready\`);
    assert.equal(res.status, ${expectedHttp});
    assert.deepEqual(await res.json(), {
      status: "${expectedStatus}",
      service: SERVICE,
      checks: { ${primary.name}: "down" },
    });
  });
});

test("GET /ready maps critical and optional dependency failures to fail and degraded", async () => {
  const down = async (): Promise<boolean> => false;
  const critical = { name: "critical-dep", critical: true, check: down };
  const optional = { name: "optional-dep", critical: false, check: down };
  await withApp({ checks: [critical] }, async (url) => {
    assert.equal((await fetch(\`\${url}/ready\`)).status, 503);
  });
  await withApp({ checks: [optional] }, async (url) => {
    const res = await fetch(\`\${url}/ready\`);
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { status: string }).status, "degraded");
  });
});

test("GET /ready fails while shutting down", async () => {
  await withApp({ shuttingDown: true }, async (url) => {
    assert.equal((await fetch(\`\${url}/ready\`)).status, 503);
  });
});

test("GET /metrics returns Prometheus text with request metrics", async () => {
  await withApp({}, async (url) => {
    await fetch(\`\${url}/health\`);
    const res = await fetch(\`\${url}/metrics\`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^text\\/plain/);
    const text = await res.text();
    assert.ok(text.includes(\`service_info{service="\${SERVICE}"} 1\`));
    assert.match(text, /http_requests_total\\{[^}]*route="\\/health"/);
  });
});

test("GET /metrics is 404 when METRICS_ENABLED is false", async () => {
  await withApp({ env: { METRICS_ENABLED: "false" } }, async (url) => {
    assert.equal((await fetch(\`\${url}/metrics\`)).status, 404);
  });
});

test("an unknown route returns the error envelope with the request correlation ID", async () => {
  await withApp({}, async (url) => {
    const res = await fetch(\`\${url}/no-such-route\`, {
      headers: { "x-correlation-id": "trace-404-1" },
    });
    assert.equal(res.status, 404);
    const body = (await res.json()) as {
      error: { code: string; correlationId: string };
    };
    assert.deepEqual(validateErrorEnvelope(body), { valid: true });
    assert.equal(body.error.code, "NOT_FOUND");
    assert.equal(body.error.correlationId, "trace-404-1");
    assert.equal(res.headers.get("x-correlation-id"), "trace-404-1");
  });
});

test("invalid configuration is rejected without echoing values", () => {
  assert.throws(
    () =>
      loadConfig(serviceConfigSchema, {
        SERVICE_NAME: SERVICE,
        PORT: "${p.port}",
        ${primary.env}: "not a url with secret-value",
      }),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("${primary.env}") &&
      !error.message.includes("secret-value"),
  );
});
`;
}

function openapiYaml(p) {
  const hasPing = p.kind === "gateway" || p.name === "organization-service";
  const pingPath = hasPing
    ? `  /api/v1/organizations/ping:
    get:
      operationId: ${p.kind === "gateway" ? "pingOrganizationServiceThroughGateway" : "pingOrganizationService"}
      tags: [operations]
      security: []
      summary: Routing probe
      description: |
        Non-domain route that returns a fixed body. It exists to verify gateway routing and
        correlation ID propagation. ${p.kind === "gateway" ? "The gateway forwards it to organization-service and returns 503 UPSTREAM_UNAVAILABLE or 504 UPSTREAM_TIMEOUT when that service cannot answer." : "The service logs one line for it, carrying the x-correlation-id of the request."}
      responses:
        "200":
          description: The service answered.
          headers:
            x-correlation-id:
              $ref: "#/components/headers/CorrelationId"
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/PingResponse"
        default:
          $ref: "#/components/responses/Error"
`
    : "";
  const pingSchema = hasPing
    ? `    PingResponse:
      type: object
      additionalProperties: false
      required: [status, service]
      properties:
        status:
          type: string
          enum: [ok]
        service:
          type: string
          example: organization-service
`
    : "";
  return `openapi: 3.0.3
info:
  title: PantryLoop ${p.title}
  version: 0.1.0
  description: |
    ${p.description}

    This skeleton documents the operational endpoints and the safe error envelope only.
    Domain endpoints under /api/v1 are added by the owning feature spec.
    Any request to an undocumented route returns 404 with the error envelope.
servers:
  - url: /
    description: Relative to the host the service is served from. The gateway and deployment decide the public base URL.
tags:
  - name: operations
    description: Liveness, readiness and metrics. Not part of the versioned public API.
paths:
  /health:
    get:
      operationId: getHealth
      tags: [operations]
      security: []
      summary: Liveness probe
      description: Returns 200 while the process is running. It does not call dependencies.
      responses:
        "200":
          description: The process is alive.
          headers:
            x-correlation-id:
              $ref: "#/components/headers/CorrelationId"
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/HealthResponse"
        default:
          $ref: "#/components/responses/Error"
  /ready:
    get:
      operationId: getReady
      tags: [operations]
      security: []
      summary: Readiness probe
      description: |
        Reports dependency state as up or down. A failed critical dependency, or a shutdown in
        progress, gives 503 with status fail. A failed optional dependency gives 200 with status degraded.
        Only dependency names and up/down are returned, never error text.
      responses:
        "200":
          description: Ready (status ok) or ready with an optional dependency down (status degraded).
          headers:
            x-correlation-id:
              $ref: "#/components/headers/CorrelationId"
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ReadyResponse"
        "503":
          description: Not ready (status fail).
          headers:
            x-correlation-id:
              $ref: "#/components/headers/CorrelationId"
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/ReadyResponse"
        default:
          $ref: "#/components/responses/Error"
  /metrics:
    get:
      operationId: getMetrics
      tags: [operations]
      security: []
      summary: Prometheus metrics
      description: Prometheus text exposition format. Returns 404 with an empty body when METRICS_ENABLED is false.
      responses:
        "200":
          description: Metrics in Prometheus text format.
          headers:
            x-correlation-id:
              $ref: "#/components/headers/CorrelationId"
          content:
            text/plain:
              schema:
                type: string
        "404":
          description: Metrics are disabled. Empty body.
        default:
          $ref: "#/components/responses/Error"
${pingPath}components:
  headers:
    CorrelationId:
      description: Correlation ID of the request. Echoes a valid inbound x-correlation-id, otherwise a generated value.
      schema:
        type: string
        pattern: "^[A-Za-z0-9._-]{1,128}$"
  responses:
    Error:
      description: Safe error envelope with a stable code. No stack traces or private data.
      headers:
        x-correlation-id:
          $ref: "#/components/headers/CorrelationId"
      content:
        application/json:
          schema:
            $ref: "#/components/schemas/ErrorEnvelope"
  schemas:
${pingSchema}    HealthResponse:
      type: object
      additionalProperties: false
      required: [status, service]
      properties:
        status:
          type: string
          enum: [ok]
        service:
          type: string
          example: ${p.name}
    ReadyResponse:
      type: object
      additionalProperties: false
      required: [status, service, checks]
      properties:
        status:
          type: string
          enum: [ok, degraded, fail]
        service:
          type: string
          example: ${p.name}
        checks:
          type: object
          description: Dependency name to state. Empty when no dependency is configured.
          additionalProperties:
            type: string
            enum: [up, down]
    ErrorEnvelope:
      description: Mirrors libs/contracts/schemas/error-envelope.schema.json.
      type: object
      additionalProperties: false
      required: [error]
      properties:
        error:
          type: object
          additionalProperties: false
          required: [code, message, correlationId]
          properties:
            code:
              description: Stable machine-readable code, UPPER_SNAKE_CASE.
              type: string
              pattern: "^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$"
              maxLength: 100
              example: NOT_FOUND
            message:
              description: Safe human-readable message.
              type: string
              minLength: 1
              maxLength: 500
            correlationId:
              description: Value of the x-correlation-id header for this request.
              type: string
              pattern: "^[A-Za-z0-9._-]{1,128}$"
            details:
              description: Optional safe structured details. Must not contain private data.
              type: object
              additionalProperties: true
`;
}

/** Map of path (relative to the repo root) to file text for one project. */
function filesFor(project) {
  const p = describe(project);
  const files = {
    "package.json": packageJson(p),
    "project.json": projectJson(p),
    "tsconfig.json": tsconfig(p),
    Dockerfile: dockerfile(p),
    "openapi.yaml": openapiYaml(p),
    "src/config/config.ts": configTs(p),
    "src/middleware/.gitkeep": "",
    "src/observability/observability.ts": observabilityTs(),
    "src/observability/dependency-checks.ts": dependencyChecksTs(p),
    "src/app.ts": appTs(p),
    "src/server.ts": serverTs(),
    "tests/app.test.ts": testTs(p),
  };
  if (p.kind === "service") {
    // prisma/ is owned by tools/generators/prisma-baseline (task 16).
    files["src/messaging/.gitkeep"] = "";
    for (const layer of LAYERS)
      files[`src/modules/${p.domain}/${layer}/.gitkeep`] = "";
  }
  return Object.fromEntries(
    Object.entries(files).map(([path, text]) => [`${p.dir}/${path}`, text]),
  );
}

const PARSERS = { ".ts": "typescript", ".json": "json", ".yaml": "yaml" };

async function formatted(path, text) {
  const ext = path.slice(path.lastIndexOf("."));
  const parser = PARSERS[ext];
  return parser === undefined || path.endsWith(".gitkeep")
    ? text
    : format(text, { parser, filepath: path });
}

/** All generated files: path (repo-relative, forward slashes) to formatted text. */
export async function generateAll() {
  const out = {};
  for (const project of PROJECTS) {
    for (const [path, text] of Object.entries(filesFor(project))) {
      out[path] = await formatted(path, text);
    }
  }
  return out;
}

async function main() {
  const check = process.argv.includes("--check");
  const files = await generateAll();
  const drift = [];
  for (const [path, text] of Object.entries(files)) {
    const full = join(repoRoot, path);
    const current = existsSync(full) ? readFileSync(full, "utf8") : undefined;
    if (current === text) continue;
    if (check) {
      drift.push(current === undefined ? `missing ${path}` : `differs ${path}`);
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text, "utf8");
    console.log(`${current === undefined ? "created" : "updated"} ${path}`);
  }
  if (check) {
    if (drift.length > 0) {
      for (const line of drift) console.error(`DRIFT ${line}`);
      process.exit(1);
    }
    console.log(
      `generated skeletons are up to date (${Object.keys(files).length} files)`,
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
