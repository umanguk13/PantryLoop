/**
 * Route policy table (PL-002 task 10.1; R14, R15, R16, R17, R31).
 *
 * One entry per public path prefix of the REST ownership table in pl-000-foundation
 * design.md. A policy only gates by authentication, role in the active organization,
 * active-organization presence and organization status. It never encodes a business rule
 * (service area, quantity, reservation state and so on stay in the owning service).
 *
 * Amendment A1: this table is only a coarse VIEW derived from `route-registry.ts`, the single
 * source for routes, owners, roles and access modes. Authorization (`middleware/authz.ts`) and
 * the proxy route list (`app.ts`) read the registry, not this view (task 21.2). Role lists are
 * PROPOSALS (Product Owner review needed); each owning service re-checks authorization itself.
 *
 * Keys are path templates. A key without `{...}` is a prefix (`/x` matches `/x` and `/x/...`).
 * A key with `{param}` segments is an exact template (one non-empty segment per parameter,
 * optional trailing slash) and wins over any prefix. This is how the ADR-0002 exception routes
 * go to fulfillment-service while `/api/v1/reservations` goes to reservation-service.
 */
import type { PlatformRole } from "../clients/organization-service-client.ts";
import { ROUTE_REGISTRY } from "./route-registry.ts";
import type { DownstreamServiceName, RouteEntry } from "./route-registry.ts";

export type { DownstreamServiceName };

export interface RoutePolicy {
  /** Owning service. `gateway` marks routes the gateway answers itself (never proxied). */
  readonly service: DownstreamServiceName | "gateway";
  readonly requiresAuth: boolean;
  /** Omitted means any authenticated caller. When set, the caller needs one of these roles in the active organization. */
  readonly allowedRoles?: readonly PlatformRole[];
  readonly requiresActiveOrganization?: boolean;
}

function toPolicy(entry: RouteEntry): RoutePolicy {
  const { access, owner } = entry;
  if (access.kind === "PUBLIC") return { service: owner, requiresAuth: false };
  if (access.kind === "ANY_AUTHENTICATED") {
    return { service: owner, requiresAuth: true };
  }
  const roles: readonly PlatformRole[] =
    access.kind === "ROLES" ? access.roles : ["PLATFORM_ADMIN"];
  return { service: owner, requiresAuth: true, allowedRoles: roles };
}

const TAIL = "/**";
const API_BASE = "/api/v1/";

/**
 * Derives the table from the registry. A key is:
 * - a `/**` entry with the tail removed (a prefix),
 * - an exact entry whose owner differs from the `/**` entry that covers it (the ADR-0002
 *   exceptions RT-21 and RT-26), or
 * - the first path segment of a gateway-owned entry (`/api/v1/auth`, `/api/v1/me`).
 * The first entry for a key wins. Method-specific refinements inside a prefix (rate, body and
 * timeout classes) are not part of the view.
 */
export function deriveRoutePolicies(
  registry: readonly RouteEntry[] = ROUTE_REGISTRY,
): ReadonlyMap<string, RoutePolicy> {
  const prefixOwners = registry
    .filter((e) => e.pattern.endsWith(TAIL))
    .map((e) => ({ prefix: e.pattern.slice(0, -TAIL.length), owner: e.owner }));
  const table = new Map<string, RoutePolicy>();
  const add = (key: string, entry: RouteEntry): void => {
    if (!table.has(key)) table.set(key, toPolicy(entry));
  };
  for (const entry of registry) {
    if (entry.owner === "gateway") {
      const first = entry.pattern.slice(API_BASE.length).split("/")[0] ?? "";
      add(`${API_BASE}${first}`, entry);
    } else if (entry.pattern.endsWith(TAIL)) {
      add(entry.pattern.slice(0, -TAIL.length), entry);
    } else if (isTemplate(entry.pattern)) {
      const cover = prefixOwners
        .filter((p) => entry.pattern.startsWith(`${p.prefix}/`))
        .sort((a, b) => b.prefix.length - a.prefix.length)[0];
      if (cover !== undefined && cover.owner !== entry.owner) {
        add(entry.pattern, entry);
      }
    }
  }
  return table;
}
export const ROUTE_POLICIES: ReadonlyMap<string, RoutePolicy> =
  deriveRoutePolicies();
export interface ResolvedRoutePolicy {
  /** The table key that matched. */
  readonly key: string;
  readonly policy: RoutePolicy;
}

export function isTemplate(key: string): boolean {
  return key.includes("{");
}

export function templateToRegExp(key: string): RegExp {
  const source = key
    .split("/")
    .map((segment) =>
      /^\{[a-zA-Z]+\}$/.test(segment)
        ? "[^/]+"
        : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    )
    .join("/");
  return new RegExp(`^${source}/?$`);
}

const TEMPLATE_MATCHERS: readonly {
  readonly key: string;
  readonly pattern: RegExp;
}[] = [...ROUTE_POLICIES.keys()]
  .filter(isTemplate)
  .map((key) => ({ key, pattern: templateToRegExp(key) }));

const PREFIX_KEYS: readonly string[] = [...ROUTE_POLICIES.keys()]
  .filter((key) => !isTemplate(key))
  .sort((a, b) => b.length - a.length);

/** True when `path` equals `prefix` or lies under it. */
export const pathUnderPrefix = (path: string, prefix: string): boolean =>
  path === prefix || path.startsWith(`${prefix}/`);

/**
 * Finds the policy for a request path. Exact templates win, then the longest prefix.
 * Returns undefined for an unlisted path (default-deny: the caller must answer 404).
 */
export function resolveRoutePolicy(
  path: string,
  policies: ReadonlyMap<string, RoutePolicy> = ROUTE_POLICIES,
): ResolvedRoutePolicy | undefined {
  const templates =
    policies === ROUTE_POLICIES
      ? TEMPLATE_MATCHERS
      : [...policies.keys()]
          .filter(isTemplate)
          .map((key) => ({ key, pattern: templateToRegExp(key) }));
  for (const { key, pattern } of templates) {
    const policy = policies.get(key);
    if (policy !== undefined && pattern.test(path)) return { key, policy };
  }
  const prefixes =
    policies === ROUTE_POLICIES
      ? PREFIX_KEYS
      : [...policies.keys()]
          .filter((key) => !isTemplate(key))
          .sort((a, b) => b.length - a.length);
  for (const key of prefixes) {
    const policy = policies.get(key);
    if (policy !== undefined && pathUnderPrefix(path, key)) {
      return { key, policy };
    }
  }
  return undefined;
}

/** The proxied entries (gateway-owned routes excluded), for building the downstream route list. */
export function proxiedRouteEntries(
  policies: ReadonlyMap<string, RoutePolicy> = ROUTE_POLICIES,
): readonly {
  readonly key: string;
  readonly service: DownstreamServiceName;
}[] {
  const entries: { key: string; service: DownstreamServiceName }[] = [];
  for (const [key, policy] of policies) {
    if (policy.service !== "gateway") {
      entries.push({ key, service: policy.service });
    }
  }
  // Templates first so they take precedence over their parent prefix in the proxy.
  return entries.sort(
    (a, b) => Number(isTemplate(b.key)) - Number(isTemplate(a.key)),
  );
}
