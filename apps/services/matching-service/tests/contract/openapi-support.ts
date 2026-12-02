// Helpers for the PL-006 task 11.3 contract tests: loads openapi.yaml, validates real HTTP responses against
// it with Ajv (already a workspace dependency, also used by libs/contracts) and enumerates the routes that are
// actually mounted on an Express app. No new dependency.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { parse } from "yaml";

type Json = Record<string, unknown>;

export const OPENAPI_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "openapi.yaml",
);

export const HTTP_METHODS = ["get", "put", "post", "delete", "patch"] as const;

export const spec = parse(readFileSync(OPENAPI_FILE, "utf8")) as Json;

const asObject = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};

const components = asObject(spec["components"]);

/** OpenAPI 3.0 schema dialect to JSON Schema: boolean exclusive bounds and nullable enums. */
function toJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toJsonSchema);
  if (typeof node !== "object" || node === null) return node;
  const source = node as Json;
  const out: Json = {};
  for (const [key, value] of Object.entries(source))
    out[key] = toJsonSchema(value);
  for (const [flag, bound] of [
    ["exclusiveMinimum", "minimum"],
    ["exclusiveMaximum", "maximum"],
  ] as const) {
    if (out[flag] === true && typeof out[bound] === "number") {
      out[flag] = out[bound];
      delete out[bound];
    } else if (out[flag] === false) {
      delete out[flag];
    }
  }
  return out;
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
(addFormats as unknown as (instance: Ajv2020) => void)(ajv);
ajv.addFormat("binary", true);
ajv.addSchema(
  {
    $id: "https://pantryloop.invalid/matching-openapi",
    components: toJsonSchema(components),
  },
  "https://pantryloop.invalid/matching-openapi",
);

const compiled = new Map<string, ValidateFunction>();
function validatorFor(schema: unknown): ValidateFunction {
  const key = JSON.stringify(schema);
  const cached = compiled.get(key);
  if (cached !== undefined) return cached;
  const rewritten = JSON.parse(
    JSON.stringify(toJsonSchema(schema)).replaceAll(
      '"#/components/',
      '"https://pantryloop.invalid/matching-openapi#/components/',
    ),
  ) as object;
  const validate = ajv.compile(rewritten);
  compiled.set(key, validate);
  return validate;
}

/** Resolves a `$ref` of the form `#/components/...`. */
export function resolve(node: unknown): Json {
  let current = asObject(node);
  while (typeof current["$ref"] === "string") {
    const pointer = current["$ref"].replace(/^#\//, "").split("/");
    let target: unknown = spec;
    for (const part of pointer) target = asObject(target)[part];
    current = asObject(target);
  }
  return current;
}

export interface DocumentedOperation {
  readonly method: string;
  readonly path: string;
  readonly operation: Json;
}

export function documentedOperations(): DocumentedOperation[] {
  const result: DocumentedOperation[] = [];
  for (const [path, item] of Object.entries(asObject(spec["paths"]))) {
    for (const method of HTTP_METHODS) {
      const operation = asObject(item)[method];
      if (operation !== undefined)
        result.push({
          method: method.toUpperCase(),
          path,
          operation: asObject(operation),
        });
    }
  }
  return result;
}

const templateRegex = (template: string): RegExp =>
  new RegExp(
    `^${template.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{[^}]+\}/g, "[^/]+")}$`,
  );

/** The documented operation for a concrete request path, preferring templates with fewer parameters. */
export function findOperation(
  method: string,
  concretePath: string,
): DocumentedOperation | undefined {
  const matches = documentedOperations()
    .filter(
      (op) => op.method === method && templateRegex(op.path).test(concretePath),
    )
    .sort(
      (a, b) =>
        (a.path.match(/\{/g)?.length ?? 0) - (b.path.match(/\{/g)?.length ?? 0),
    );
  return matches[0];
}

export interface ObservedResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

/** Returns a list of violations. Empty means the response conforms to the documented operation. */
export function conformanceErrors(
  method: string,
  concretePath: string,
  response: ObservedResponse,
): { operation: DocumentedOperation | undefined; errors: string[] } {
  const operation = findOperation(method, concretePath);
  if (operation === undefined)
    return {
      operation,
      errors: [`${method} ${concretePath} is not documented`],
    };
  const errors: string[] = [];
  const responses = asObject(operation.operation["responses"]);
  const declared = responses[String(response.status)] ?? responses["default"];
  if (declared === undefined)
    return {
      operation,
      errors: [`no response ${String(response.status)} or default documented`],
    };
  const definition = resolve(declared);

  for (const [name, headerRef] of Object.entries(
    asObject(definition["headers"]),
  )) {
    const value = response.headers.get(name);
    if (value === null) {
      errors.push(`header ${name} is documented but missing`);
      continue;
    }
    const schema = resolve(headerRef)["schema"];
    if (schema !== undefined && !validatorFor(schema)(value))
      errors.push(`header ${name}=${value} violates its schema`);
  }

  const content = asObject(definition["content"]);
  const contentType =
    (response.headers.get("content-type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase() ?? "";
  if (Object.keys(content).length === 0) {
    if (response.text.length > 0)
      errors.push("body is not documented but present");
    return { operation, errors };
  }
  const media = content[contentType];
  if (media === undefined) {
    errors.push(`content type "${contentType}" is not documented`);
    return { operation, errors };
  }
  const schema = asObject(media)["schema"];
  if (contentType === "application/json" && schema !== undefined) {
    let body: unknown;
    try {
      body = JSON.parse(response.text);
    } catch {
      errors.push("body is not valid JSON");
      return { operation, errors };
    }
    const validate = validatorFor(schema);
    if (!validate(body))
      for (const e of validate.errors ?? [])
        errors.push(`body${e.instancePath} ${e.message ?? "invalid"}`);
  }
  return { operation, errors };
}

// ---------------------------------------------------------------------------------------------------------
// Mounted route enumeration (Express 5 / router 2.x internals: Layer.rawPath, Layer.route, handle.stack).

interface RouterLayer {
  readonly rawPath?: unknown;
  readonly route?: {
    readonly path: unknown;
    readonly methods: Readonly<Record<string, boolean>>;
  };
  readonly handle?: { readonly stack?: readonly RouterLayer[] };
}

const join2 = (prefix: string, path: string): string => {
  const joined = `${prefix.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  return joined.length > 1 ? joined.replace(/\/+$/, "") : joined;
};

function walk(
  stack: readonly RouterLayer[],
  prefix: string,
  out: Set<string>,
): void {
  for (const layer of stack) {
    if (layer.route !== undefined) {
      const path = layer.route.path;
      if (typeof path !== "string")
        throw new Error("route path is not a string, extend the enumerator");
      for (const [method, on] of Object.entries(layer.route.methods))
        if (on && method !== "_all")
          out.add(
            `${method.toUpperCase()} ${join2(prefix, path).replace(/:([A-Za-z0-9_]+)/g, "{$1}")}`,
          );
      continue;
    }
    const nested = layer.handle?.stack;
    if (nested !== undefined) {
      const raw = layer.rawPath;
      if (typeof raw !== "string")
        throw new Error("mount path is not a string, extend the enumerator");
      walk(nested, join2(prefix, raw), out);
    }
  }
}

/** `METHOD /path/{param}` for every route mounted on the app. */
export function mountedRoutes(app: {
  router: { stack: readonly unknown[] };
}): Set<string> {
  const out = new Set<string>();
  walk(app.router.stack as readonly RouterLayer[], "/", out);
  return out;
}

export const documentedRoutes = (): Set<string> =>
  new Set(documentedOperations().map((op) => `${op.method} ${op.path}`));
