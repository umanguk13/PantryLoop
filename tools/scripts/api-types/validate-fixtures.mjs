/**
 * Validates Contract_Fixtures (libs/frontend/shared/testing/src/contract-fixtures.ts) against the
 * published gateway OpenAPI description (apps/api-gateway/openapi.yaml). Requirement 30.4.
 *
 * - A fixture whose method + path + status is described by the OpenAPI document (an explicit
 *   status or the `default` response) has its body and headers validated against that response.
 *   A mismatch fails the run (exit 1).
 * - Any other fixture is reported as pending, with a count. Pending is not a failure.
 * - Fixtures that carry an error envelope body (path "*" or a status described only by an Error
 *   response) are also checked against components.schemas.ErrorEnvelope, because the gateway
 *   defines that envelope. A mismatch fails the run. A path "*" fixture that passes is validated
 *   against the published envelope.
 * - A fixture that declares `status` ("validated" or "pending") must agree with the result. A
 *   disagreement fails the run, so the declared status cannot drift from the published description.
 *
 * Tooling only: Ajv and yaml are used here, never in frontend code. Loading the .ts fixture
 * file relies on Node's built-in type stripping (the file has type-only imports).
 *
 * Usage: node tools/scripts/api-types/validate-fixtures.mjs [--fixtures <file>] [--openapi <file>]
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { parse } from "yaml";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const DEFAULT_FIXTURES = path.join(
  ROOT,
  "libs/frontend/shared/testing/src/contract-fixtures.ts",
);
const DEFAULT_OPENAPI = path.join(ROOT, "apps/api-gateway/openapi.yaml");
const ERROR_ENVELOPE_REF = "#/components/schemas/ErrorEnvelope";

function createAjv() {
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  return ajv;
}

function resolveRef(doc, node) {
  let current = node;
  const seen = new Set();
  while (
    current &&
    typeof current === "object" &&
    typeof current.$ref === "string"
  ) {
    if (seen.has(current.$ref))
      throw new Error(`Circular $ref ${current.$ref}`);
    seen.add(current.$ref);
    if (!current.$ref.startsWith("#/"))
      throw new Error(`Unsupported $ref ${current.$ref}`);
    current = current.$ref
      .slice(2)
      .split("/")
      .reduce(
        (value, key) =>
          value === undefined
            ? undefined
            : value[key.replace(/~1/g, "/").replace(/~0/g, "~")],
        doc,
      );
  }
  return current;
}

/** OpenAPI 3.0 `nullable` is not a JSON Schema keyword. Turn it into a type union in a copy. */
function normalizeNullable(node) {
  if (Array.isArray(node)) return node.map(normalizeNullable);
  if (node === null || typeof node !== "object") return node;
  const out = {};
  for (const [key, value] of Object.entries(node))
    out[key] = normalizeNullable(value);
  if (out.nullable === true && typeof out.type === "string") {
    out.type = [out.type, "null"];
    if (Array.isArray(out.enum) && !out.enum.includes(null))
      out.enum = [...out.enum, null];
  }
  delete out.nullable;
  return out;
}

function compileSchema(ajv, doc, schema) {
  const components = normalizeNullable(doc.components ?? {});
  return ajv.compile({ ...normalizeNullable(schema), components });
}

function matchPath(template, actual) {
  if (template === actual) return true;
  const pattern = new RegExp(
    `^${template
      .split(/(\{[^}]+\})/)
      .map((part) =>
        /^\{[^}]+\}$/.test(part)
          ? "[^/]+"
          : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("")}$`,
  );
  return pattern.test(actual);
}

function findOperation(doc, fixture) {
  for (const [template, item] of Object.entries(doc.paths ?? {})) {
    if (!matchPath(template, fixture.path)) continue;
    const operation = item?.[fixture.method.toLowerCase()];
    if (operation) return operation;
  }
  return undefined;
}

function findResponse(doc, operation, status) {
  const responses = operation.responses ?? {};
  const raw = responses[String(status)] ?? responses.default;
  return raw === undefined ? undefined : resolveRef(doc, raw);
}

function formatErrors(errors) {
  return (errors ?? []).map((e) =>
    `${e.instancePath || "/"} ${e.message}`.trim(),
  );
}

function validateAgainstResponse(ajv, doc, fixture, response) {
  const problems = [];
  const headers = Object.fromEntries(
    Object.entries(fixture.response.headers ?? {}).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );

  for (const [name, rawHeader] of Object.entries(response.headers ?? {})) {
    const value = headers[name.toLowerCase()];
    if (value === undefined) continue;
    const header = resolveRef(doc, rawHeader);
    if (!header?.schema) continue;
    const validate = compileSchema(ajv, doc, header.schema);
    if (!validate(value))
      problems.push(
        `header ${name}: ${formatErrors(validate.errors).join("; ")}`,
      );
  }

  const content = response.content ?? {};
  const body = fixture.response.body;
  const contentType = (headers["content-type"] ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (Object.keys(content).length === 0) {
    if (body !== undefined)
      problems.push("body present but the response declares no content");
    return problems;
  }
  if (body === undefined) {
    problems.push("body missing but the response declares content");
    return problems;
  }
  const media = content[contentType];
  if (!media) {
    problems.push(
      `content-type "${contentType}" not declared (declared: ${Object.keys(content).join(", ")})`,
    );
    return problems;
  }
  if (media.schema) {
    const validate = compileSchema(ajv, doc, media.schema);
    if (!validate(body))
      problems.push(`body: ${formatErrors(validate.errors).join("; ")}`);
  }
  return problems;
}

function looksLikeErrorEnvelope(fixture) {
  const body = fixture.response.body;
  return body !== null && typeof body === "object" && "error" in body;
}

/**
 * @returns {{ validated: string[], pending: string[], failures: {id: string, problems: string[]}[] }}
 */
export function validateFixtures(fixtures, doc) {
  const ajv = createAjv();
  const validated = [];
  const pending = [];
  const failures = [];

  for (const fixture of fixtures) {
    const problems = [];
    let isValidated = false;
    let envelopeChecked = false;

    const operation =
      fixture.path === "*" ? undefined : findOperation(doc, fixture);
    const response = operation
      ? findResponse(doc, operation, fixture.response.status)
      : undefined;
    if (response) {
      isValidated = true;
      problems.push(...validateAgainstResponse(ajv, doc, fixture, response));
    }

    if (
      !isValidated &&
      looksLikeErrorEnvelope(fixture) &&
      doc.components?.schemas?.ErrorEnvelope
    ) {
      envelopeChecked = true;
      const validate = compileSchema(ajv, doc, { $ref: ERROR_ENVELOPE_REF });
      if (!validate(fixture.response.body)) {
        problems.push(
          `ErrorEnvelope: ${formatErrors(validate.errors).join("; ")}`,
        );
      }
    }

    if (problems.length === 0 && !isValidated && envelopeChecked) {
      isValidated = true;
    }
    if (
      problems.length === 0 &&
      fixture.status !== undefined &&
      (fixture.status === "validated") !== isValidated
    ) {
      problems.push(
        `declared status "${fixture.status}" but the published description gives "${isValidated ? "validated" : "pending"}"`,
      );
    }
    if (problems.length > 0) failures.push({ id: fixture.id, problems });
    else if (isValidated) validated.push(fixture.id);
    else pending.push(fixture.id);
  }
  return { validated, pending, failures };
}

export function formatReport(result) {
  const lines = [];
  for (const id of result.validated) lines.push(`ok       ${id}`);
  for (const id of result.pending) lines.push(`pending  ${id}`);
  for (const f of result.failures) {
    lines.push(`FAIL     ${f.id}`);
    for (const p of f.problems) lines.push(`           ${p}`);
  }
  lines.push(
    `validated: ${result.validated.length}, pending: ${result.pending.length}, failed: ${result.failures.length}`,
  );
  return lines.join("\n");
}

function argValue(argv, flag, fallback) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : fallback;
}

async function main(argv) {
  const fixturesPath = argValue(argv, "--fixtures", DEFAULT_FIXTURES);
  const openapiPath = argValue(argv, "--openapi", DEFAULT_OPENAPI);
  const mod = await import(pathToFileURL(fixturesPath).href);
  const fixtures = mod.ALL_FIXTURES;
  if (!Array.isArray(fixtures))
    throw new Error(`${fixturesPath} does not export ALL_FIXTURES`);
  const doc = parse(readFileSync(openapiPath, "utf8"));
  const result = validateFixtures(fixtures, doc);
  console.log(formatReport(result));
  return result.failures.length > 0 ? 1 : 0;
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(2);
    },
  );
}
