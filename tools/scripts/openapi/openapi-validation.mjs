// OpenAPI validation helpers (PL-000 task 9, R8, A8).
//   1. lint: Redocly CLI over explicit spec files (config: redocly.yaml)
//   2. runtime: each skeleton app is started on an ephemeral port and its real responses are
//      checked against the spec (status, content type, headers, body schema)
//   3. envelope sync: the inline ErrorEnvelope in each spec must equal libs/contracts error-envelope schema
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { parse } from "yaml";

export const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const require = createRequire(import.meta.url);

/** Spec locations come from the contracts library so there is one list. Fixtures are never in it. */
export async function loadLocations() {
  const mod = await import(
    pathToFileURL(join(repoRoot, "libs/contracts/src/openapi-locations.ts"))
      .href
  );
  return { ...mod.OPENAPI_LOCATIONS };
}

/** Node apps that run the common skeleton. The Python service validates itself (task 12). */
export const isNodeApp = (location) => location.startsWith("apps/");

export function readSpec(location) {
  return parse(readFileSync(join(repoRoot, location), "utf8"));
}

// ---------------------------------------------------------------------------
// 1. Lint
// ---------------------------------------------------------------------------

const redoclyBin = () => {
  const pkgPath = require.resolve("@redocly/cli/package.json");
  const bin = require(pkgPath).bin;
  return join(dirname(pkgPath), typeof bin === "string" ? bin : bin.redocly);
};

/**
 * Lint spec files with Redocly. Returns { ok, problems } where problems are error-level findings.
 * `files` are repo-relative paths.
 */
export function lintSpecs(files) {
  const results = files.map(lintOne);
  return {
    ok: results.every((r) => r.ok),
    problems: results.flatMap((r) => r.problems),
  };
}

// Redocly prints one JSON document per file, so files are linted one at a time.
function lintOne(file) {
  const files = [file];
  const result = spawnSync(
    process.execPath,
    [
      redoclyBin(),
      "lint",
      ...files,
      "--config",
      join(repoRoot, "redocly.yaml"),
      "--format=json",
    ],
    { cwd: repoRoot, encoding: "utf8", env: { ...process.env, CI: "true" } },
  );
  const out = result.stdout ?? "";
  const start = out.search(/^\{/m);
  if (start === -1) {
    return {
      ok: false,
      problems: [
        {
          ruleId: "cli",
          message:
            `Redocly produced no JSON. exit=${result.status} ${result.stderr ?? ""}`.trim(),
        },
      ],
    };
  }
  const report = JSON.parse(out.slice(start));
  const problems = (report.problems ?? [])
    .filter((p) => p.severity === "error")
    .map((p) => ({
      ruleId: p.ruleId,
      message: p.message,
      file: p.location?.[0]?.source?.ref,
      pointer: p.location?.[0]?.pointer,
    }));
  return { ok: result.status === 0 && problems.length === 0, problems };
}

// ---------------------------------------------------------------------------
// 3. Error envelope sync
// ---------------------------------------------------------------------------

const DOC_KEYS = new Set(["description", "example", "title", "$schema", "$id"]);

/** Remove documentation-only keywords and defaults so structure can be compared. */
export function normalizeSchema(node) {
  if (Array.isArray(node)) return node.map(normalizeSchema);
  if (node === null || typeof node !== "object") return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (DOC_KEYS.has(key) && typeof value === "string") continue;
    // `description` can also be a property name inside `properties`; those values are objects, kept.
    if (key === "additionalProperties" && value === true) continue; // JSON Schema default
    out[key] = normalizeSchema(value);
  }
  return out;
}

const sortKeys = (v) =>
  Array.isArray(v)
    ? v.map(sortKeys)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sortKeys(v[k])]),
        )
      : v;

/** Returns a list of differences between the spec's ErrorEnvelope and the contracts schema (empty = in sync). */
export function checkErrorEnvelopeSync(spec) {
  const contract = JSON.parse(
    readFileSync(
      join(repoRoot, "libs/contracts/schemas/error-envelope.schema.json"),
      "utf8",
    ),
  );
  const inline = spec?.components?.schemas?.ErrorEnvelope;
  if (inline === undefined) return ["components.schemas.ErrorEnvelope missing"];
  const a = JSON.stringify(sortKeys(normalizeSchema(inline)), null, 2);
  const b = JSON.stringify(sortKeys(normalizeSchema(contract)), null, 2);
  return a === b
    ? []
    : [
        `ErrorEnvelope differs from libs/contracts/schemas/error-envelope.schema.json
--- spec
${a}
--- contract
${b}`,
      ];
}

// ---------------------------------------------------------------------------
// 2. Runtime response validation
// ---------------------------------------------------------------------------

const deref = (spec, node) => {
  let current = node;
  for (let i = 0; i < 10 && current?.$ref !== undefined; i++) {
    const ref = current.$ref;
    if (!ref.startsWith("#/")) throw new Error(`unsupported $ref ${ref}`);
    current = ref
      .slice(2)
      .split("/")
      .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))
      .reduce((obj, key) => obj?.[key], spec);
  }
  return current;
};

/** Compile a schema that may use #/components refs against the spec. */
function compileSchema(ajv, spec, schema) {
  // `components` rides along as an unknown keyword so local $refs resolve against this root.
  return ajv.compile({ ...schema, components: spec.components });
}

export function createResponseValidator(spec) {
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  return {
    /**
     * Check one observed response against operation `path`/`method`.
     * `res` = { status, headers: Headers-like with get(), body: string }.
     * Returns a list of problems (empty = conforms).
     */
    validate(path, method, res) {
      const problems = [];
      const operation = spec.paths?.[path]?.[method];
      if (operation === undefined)
        return [`${method.toUpperCase()} ${path} is not documented`];
      const declared = operation.responses ?? {};
      const key = String(res.status);
      const response = deref(spec, declared[key] ?? declared.default);
      if (response === undefined)
        return [`status ${res.status} is not documented for ${path}`];

      for (const [name, headerRef] of Object.entries(response.headers ?? {})) {
        const header = deref(spec, headerRef);
        const value = res.headers.get(name);
        if (value === null) {
          problems.push(`header ${name} missing`);
        } else if (header.schema !== undefined) {
          const ok = compileSchema(ajv, spec, header.schema)(value);
          if (!ok) problems.push(`header ${name}="${value}" violates schema`);
        }
      }

      const content = response.content;
      if (content === undefined) {
        if (res.body !== "") problems.push("body must be empty");
        return problems;
      }
      const contentType = (res.headers.get("content-type") ?? "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      const media = content[contentType];
      if (media === undefined) {
        problems.push(
          `content-type "${contentType}" not in [${Object.keys(content).join(", ")}]`,
        );
        return problems;
      }
      if (media.schema === undefined) return problems;
      let value = res.body;
      if (contentType.endsWith("json")) {
        try {
          value = JSON.parse(res.body);
        } catch {
          return [...problems, "body is not valid JSON"];
        }
      }
      const check = compileSchema(ajv, spec, media.schema);
      if (!check(value)) {
        for (const e of check.errors ?? [])
          problems.push(`body ${e.instancePath || "/"} ${e.message}`);
      }
      return problems;
    },
  };
}

/** Scenarios that exercise every documented operational response of a skeleton app. */
const SCENARIOS = [
  { name: "health", path: "/health", expect: 200 },
  { name: "ready ok", path: "/ready", expect: 200 },
  {
    name: "ready degraded (optional dependency down)",
    path: "/ready",
    expect: 200,
    optionalDown: true,
  },
  {
    name: "ready fail (shutting down)",
    path: "/ready",
    expect: 503,
    shuttingDown: true,
  },
  { name: "metrics", path: "/metrics", expect: 200 },
  {
    name: "metrics disabled",
    path: "/metrics",
    expect: 404,
    env: { METRICS_ENABLED: "false" },
  },
  {
    name: "unknown route",
    path: "/no-such-route",
    expect: 404,
    // Not a documented path: checked against the `default` response of /health.
    validateAs: "/health",
  },
];

async function withApp(location, scenario) {
  const dir = join(repoRoot, dirname(location));
  const importFromApp = (rel) => import(pathToFileURL(join(dir, rel)).href);
  const { loadConfig } = await import(
    pathToFileURL(join(repoRoot, "libs/backend/common/src/index.ts")).href
  );
  const { createApp } = await importFromApp("src/app.ts");
  const { serviceConfigSchema } = await importFromApp("src/config/config.ts");
  const { createObservability } = await importFromApp(
    "src/observability/observability.ts",
  );
  const serviceName = dirname(location).split("/").pop();
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: serviceName,
    PORT: "3000",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ...scenario.env,
  });
  const { logger, metrics } = createObservability(config);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: scenario.optionalDown
      ? [{ name: "optional-dep", critical: false, check: async () => false }]
      : [],
    isShuttingDown: () => scenario.shuttingDown === true,
    checkTimeoutMs: 500,
  });
  const server = await new Promise((ok) => {
    const s = app.listen(0, "127.0.0.1", () => ok(s));
  });
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}${scenario.path}`, {
      headers: { "x-correlation-id": "openapi-check-1" },
    });
    return { status: res.status, headers: res.headers, body: await res.text() };
  } finally {
    server.closeAllConnections();
    await new Promise((ok) => server.close(() => ok()));
  }
}

/** Run every scenario against one app. Returns [{ scenario, problems }]. */
export async function checkRuntime(location) {
  const spec = readSpec(location);
  const validator = createResponseValidator(spec);
  const results = [];
  for (const scenario of SCENARIOS) {
    const res = await withApp(location, scenario);
    const problems = validator.validate(
      scenario.validateAs ?? scenario.path,
      "get",
      res,
    );
    if (res.status !== scenario.expect)
      problems.unshift(`expected status ${scenario.expect}, got ${res.status}`);
    results.push({ scenario: scenario.name, status: res.status, problems });
  }
  return results;
}
