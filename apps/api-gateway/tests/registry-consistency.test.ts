/**
 * Registry consistency (PL-002 A1, task 20.5; R65, R45, A33).
 *
 * Compares ROUTE_REGISTRY with the owning services' public routes in both directions:
 * - every registry (entry, method) has at least one source route of the same owner under it,
 * - every source route resolves to an entry whose owner is that service.
 * The source of a service is its `openapi.yaml` once that file documents any `/api/v1` path.
 * Until then it is `tests/fixtures/<service>-routes.json`, copied from the owning spec's route
 * inventory. The gateway's own routes (`/api/v1/me`, `/api/v1/auth`) come from the gateway
 * `openapi.yaml`. The REST ownership table of pl-000 design.md is encoded below and checked
 * against both the registry and the sources. ADR-0002 exceptions RT-21 and RT-26 are asserted
 * by id and owner.
 *
 * Registry rows with several method/path pairs share one id, so ids are grouped, never keyed.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import {
  ROUTE_REGISTRY,
  resolveRoute,
} from "../src/authorization/route-registry.ts";
import type { RouteEntry } from "../src/authorization/route-registry.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const FIXTURES = join(here, "fixtures");

const API_PREFIX = "/api/v1/";
const HTTP_METHODS = [
  "get",
  "put",
  "post",
  "delete",
  "patch",
  "head",
  "options",
];

/** Service name to the directory that holds its openapi.yaml. */
const SERVICE_DIRS: Readonly<Record<string, string>> = {
  "organization-service": "apps/services/organization-service",
  "donation-service": "apps/services/donation-service",
  "matching-service": "apps/services/matching-service",
  "reservation-service": "apps/services/reservation-service",
  "fulfillment-service": "apps/services/fulfillment-service",
  "notification-service": "apps/services/notification-service",
  "impact-service": "apps/services/impact-service",
  "ai-intelligence-service": "services/ai-intelligence-service",
};

/**
 * REST ownership table of pl-000-foundation design.md: first path segment after `/api/v1/`
 * to owner. `audit` and `admin` follow registry rows RT-30 to RT-33 (PL-011, F-19/OD-17).
 * `memberships`, `verifications`, `service-areas` and `capabilities` are listed in the table
 * as proposals but PL-003 serves them under `/organizations`, so no registry entry uses them.
 */
const OWNERSHIP: Readonly<Record<string, string>> = {
  me: "gateway",
  auth: "gateway",
  organizations: "organization-service",
  // Admin-side verification review paths (PL-003 CR-4).
  "verification-cases": "organization-service",
  memberships: "organization-service",
  verifications: "organization-service",
  "service-areas": "organization-service",
  capabilities: "organization-service",
  donations: "donation-service",
  marketplace: "matching-service",
  matches: "matching-service",
  "match-policies": "matching-service",
  reservations: "reservation-service",
  fulfillments: "fulfillment-service",
  "delivery-tasks": "fulfillment-service",
  notifications: "notification-service",
  activity: "notification-service",
  preferences: "notification-service",
  impact: "impact-service",
  dashboards: "impact-service",
  audit: "impact-service",
  admin: "impact-service",
  ai: "ai-intelligence-service",
};

/** ADR-0002 exceptions: id to the one entry that overrides its prefix owner. */
const ADR_0002: Readonly<Record<string, { method: string; path: string }>> = {
  "RT-21": {
    method: "GET",
    path: "/api/v1/reservations/sample-id/pickup-details",
  },
  "RT-26": {
    method: "GET",
    path: "/api/v1/delivery-tasks/sample-id/route-details",
  },
};

interface SourceRoute {
  readonly method: string;
  readonly path: string;
}

interface Source {
  readonly owner: string;
  readonly origin: string;
  readonly routes: readonly SourceRoute[];
}

const segs = (p: string): string[] => p.split("/").filter((s) => s !== "");
const isParam = (s: string): boolean => s.startsWith("{") && s.endsWith("}");
const concrete = (p: string): string =>
  segs(p)
    .map((s) => (isParam(s) ? "sample-id" : s))
    .join("/")
    .replace(/^/, "/");
const prefixOf = (path: string): string => segs(path)[2] ?? "";

function openApiRoutes(file: string): SourceRoute[] {
  const doc = parse(readFileSync(file, "utf8")) as {
    paths?: Record<string, Record<string, unknown>>;
  };
  const out: SourceRoute[] = [];
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    if (!path.startsWith(API_PREFIX)) continue;
    for (const m of HTTP_METHODS) {
      if (item[m] !== undefined) out.push({ method: m.toUpperCase(), path });
    }
  }
  return out;
}

function fixtureRoutes(service: string): SourceRoute[] {
  const file = join(FIXTURES, `${service}-routes.json`);
  const doc = JSON.parse(readFileSync(file, "utf8")) as {
    service: string;
    routes: { path: string; methods: string[] }[];
  };
  assert.equal(doc.service, service, `${file} names another service`);
  return doc.routes.flatMap((r) =>
    r.methods.map((method) => ({ method, path: r.path })),
  );
}

function loadSources(): Source[] {
  const sources: Source[] = [];
  for (const [service, dir] of Object.entries(SERVICE_DIRS)) {
    const yamlFile = join(repoRoot, dir, "openapi.yaml");
    const fromYaml = existsSync(yamlFile) ? openApiRoutes(yamlFile) : [];
    // A skeleton that documents only the routing probe is not a domain document yet.
    const domain = fromYaml.filter((r) => !r.path.endsWith("/ping"));
    if (domain.length > 0) {
      sources.push({ owner: service, origin: yamlFile, routes: fromYaml });
    } else {
      const fixture = fixtureRoutes(service);
      const extra = fromYaml.filter(
        (r) => !fixture.some((f) => f.method === r.method && f.path === r.path),
      );
      sources.push({
        owner: service,
        origin: `fixtures/${service}-routes.json`,
        routes: [...fixture, ...extra],
      });
    }
  }
  // The gateway document also lists a probe route that belongs to organization-service. Route
  // by the ownership table rather than assuming every documented path is gateway-owned.
  const gwFile = join(repoRoot, "apps", "api-gateway", "openapi.yaml");
  const gwRoutes = openApiRoutes(gwFile);
  const own = gwRoutes.filter((r) => OWNERSHIP[prefixOf(r.path)] === "gateway");
  sources.push({ owner: "gateway", origin: gwFile, routes: own });
  const foreign = gwRoutes.filter(
    (r) => OWNERSHIP[prefixOf(r.path)] !== "gateway",
  );
  for (const r of foreign) {
    const owner = OWNERSHIP[prefixOf(r.path)];
    assert.ok(owner, `gateway openapi.yaml documents unknown prefix ${r.path}`);
    const target = sources.find((s) => s.owner === owner);
    assert.ok(target, `no source for ${owner}`);
    // Adds the route to the owner's source only when its own source lacks it.
    const has = target.routes.some(
      (t) => t.method === r.method && t.path === r.path,
    );
    if (!has) (target.routes as SourceRoute[]).push(r);
  }
  return sources;
}

/** Does registry `pattern` cover the source `path`? Source params match registry params only. */
function patternCovers(pattern: string, path: string): boolean {
  let pat = segs(pattern);
  const tail = pat.at(-1) === "**";
  if (tail) pat = pat.slice(0, -1);
  const p = segs(path);
  if (tail ? p.length < pat.length : p.length !== pat.length) return false;
  return pat.every((s, i) => {
    const q = p[i] ?? "";
    return isParam(s) ? true : !isParam(q) && s === q;
  });
}

const entryMethods = (e: RouteEntry): readonly string[] | "ALL" => e.methods;

function groupById(): Map<string, RouteEntry[]> {
  const groups = new Map<string, RouteEntry[]>();
  for (const e of ROUTE_REGISTRY) {
    const list = groups.get(e.id) ?? [];
    list.push(e);
    groups.set(e.id, list);
  }
  return groups;
}

const SOURCES = loadSources();

describe("route registry consistency (task 20.5)", () => {
  test("a fixture exists for every owning service and parses", () => {
    for (const s of SOURCES) {
      assert.ok(s.routes.length > 0, `${s.owner}: no routes from ${s.origin}`);
      for (const r of s.routes) {
        assert.ok(r.path.startsWith(API_PREFIX), `${s.owner}: ${r.path}`);
      }
    }
  });

  test("registry ids RT-01 to RT-34 are all present and each id has one owner", () => {
    const groups = groupById();
    const expected = Array.from(
      { length: 34 },
      (_, i) => `RT-${String(i + 1).padStart(2, "0")}`,
    );
    assert.deepEqual([...groups.keys()].sort(), expected);
    for (const [id, entries] of groups) {
      assert.equal(
        new Set(entries.map((e) => e.owner)).size,
        1,
        `${id} owners`,
      );
    }
  });

  test("every registry entry and method has a matching source route of its owner", () => {
    const missing: string[] = [];
    for (const e of ROUTE_REGISTRY) {
      const src = SOURCES.find((s) => s.owner === e.owner);
      assert.ok(src, `${e.id}: no source for owner ${e.owner}`);
      const wanted = entryMethods(e);
      const methods = wanted === "ALL" ? [undefined] : wanted;
      for (const m of methods) {
        const hit = src.routes.some(
          (r) =>
            (m === undefined || r.method === m) &&
            patternCovers(e.pattern, r.path),
        );
        if (!hit) missing.push(`${e.id} ${m ?? "ALL"} ${e.pattern}`);
      }
    }
    assert.deepEqual(missing, [], "registry entries without a source route");
  });

  test("every source route resolves to an entry owned by its service", () => {
    const problems: string[] = [];
    for (const s of SOURCES) {
      for (const r of s.routes) {
        const entry = resolveRoute(r.method, concrete(r.path));
        if (entry === undefined) {
          problems.push(`${s.owner}: ${r.method} ${r.path} has no entry`);
        } else if (entry.owner !== s.owner) {
          problems.push(
            `${s.owner}: ${r.method} ${r.path} resolves to ${entry.id} (${entry.owner})`,
          );
        }
      }
    }
    assert.deepEqual(problems, [], "source routes without a correct entry");
  });

  test("owner of every registry entry follows the REST ownership table", () => {
    for (const e of ROUTE_REGISTRY) {
      const prefix = prefixOf(e.pattern);
      const owner = OWNERSHIP[prefix];
      assert.ok(
        owner,
        `${e.id}: prefix ${prefix} is not in the ownership table`,
      );
      const exception = ADR_0002[e.id] !== undefined;
      if (exception) {
        assert.equal(e.owner, "fulfillment-service", e.id);
        // RT-26 sits under `delivery-tasks`, which the table already gives to fulfillment.
        // RT-21 sits under `reservations`, which the table gives to reservation.
        if (e.id === "RT-21") assert.notEqual(owner, e.owner, e.id);
      } else {
        assert.equal(e.owner, owner, `${e.id} ${e.pattern}`);
      }
    }
  });

  test("RT-21 and RT-26 resolve to fulfillment-service, not to the prefix owner", () => {
    for (const [id, { method, path }] of Object.entries(ADR_0002)) {
      const entry = resolveRoute(method, path);
      assert.ok(entry, `${id} did not resolve`);
      assert.equal(entry.id, id);
      assert.equal(entry.owner, "fulfillment-service");
    }
    // Other methods and neighbours of the exception paths stay with the prefix owner.
    assert.equal(
      resolveRoute("POST", "/api/v1/reservations/sample-id/pickup-details")?.id,
      "RT-19",
    );
    assert.equal(
      resolveRoute("GET", "/api/v1/reservations/sample-id")?.owner,
      "reservation-service",
    );
  });
});
