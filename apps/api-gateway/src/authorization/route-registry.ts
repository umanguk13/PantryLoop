/**
 * Route registry (PL-002 Amendment A1, task 20.1; R44, R45, R46, R14, R1).
 *
 * One typed constant whose rows equal requirements section A1.4 (RT-01 to RT-34). Routing,
 * access mode, active-organization mode, rate class, body-limit class and timeout class all
 * come from here. An entry carries no field that names a resource, status or business value:
 * the policy stays coarse and the owning service enforces everything else (R60).
 *
 * Conventions:
 * - A row of A1.4 that lists several method/path pairs expands into several entries that share
 *   the row `id`. `id` is the log and audit key (R63), so it is not unique per entry.
 * - Rows marked "(candidate)" in A1.4 keep rate class `general` until the owning spec confirms
 *   them (C-16). The candidate class is noted in a comment on each such row.
 * - Path patterns use `{name}` for one non-empty segment and a trailing `**` for "this path and
 *   everything below it".
 * - Path forms written as `...` in A1.4 are spelled out from the PL-003 route inventory
 *   (requirements.md of pl-003, "Verification" rows). See ASSUMPTIONS in the task report.
 */
import type { PlatformRole } from "../clients/organization-service-client.ts";

export type DownstreamServiceName =
  | "organization-service"
  | "donation-service"
  | "matching-service"
  | "reservation-service"
  | "fulfillment-service"
  | "notification-service"
  | "impact-service"
  | "ai-intelligence-service";

export type HttpMethod =
  "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS";

export type AccessMode =
  | { readonly kind: "PUBLIC" }
  | { readonly kind: "ANY_AUTHENTICATED" }
  | { readonly kind: "ROLES"; readonly roles: readonly PlatformRole[] }
  | { readonly kind: "PLATFORM_ADMIN" };

export type RateClass = "general" | "sensitive";
export type BodyClass =
  "default" | "upload-document" | "upload-image" | "upload-evidence";
export type TimeoutClass = "default" | "ai" | "upload";

export interface RouteEntry {
  /** Row id of A1.4, for example "RT-21". Shared by the entries a multi-path row expands into. */
  readonly id: string;
  readonly methods: readonly HttpMethod[] | "ALL";
  readonly pattern: string;
  readonly owner: DownstreamServiceName | "gateway";
  readonly access: AccessMode;
  /** The only mode in Phase 1: the Gateway never requires an active organization. */
  readonly activeOrganization: "OPTIONAL";
  readonly suspendedMode: "BLOCK_ALL" | "BLOCK_UNSAFE_METHODS";
  readonly rateClass: RateClass;
  readonly bodyClass: BodyClass;
  readonly timeoutClass: TimeoutClass;
}

// Role shorthand of A1.4.
const D_STAR: readonly PlatformRole[] = ["DONOR_ADMIN", "DONOR_STAFF"];
const N_STAR: readonly PlatformRole[] = ["NGO_ADMIN", "NGO_STAFF"];
const L_STAR: readonly PlatformRole[] = ["DELIVERY_ADMIN", "DELIVERY_OPERATOR"];
const PA: readonly PlatformRole[] = ["PLATFORM_ADMIN"];

const PUBLIC: AccessMode = { kind: "PUBLIC" };
const ANY_AUTH: AccessMode = { kind: "ANY_AUTHENTICATED" };
const PLATFORM_ADMIN: AccessMode = { kind: "PLATFORM_ADMIN" };
const rolesOf = (...groups: (readonly PlatformRole[])[]): AccessMode => ({
  kind: "ROLES",
  roles: groups.flat(),
});

interface Row {
  readonly id: string;
  readonly owner: RouteEntry["owner"];
  /** `[methods, pattern]` pairs. `"ALL"` means every method. */
  readonly routes: readonly (readonly [RouteEntry["methods"], string])[];
  readonly access: AccessMode;
  readonly rate?: RateClass;
  readonly body?: BodyClass;
  readonly timeout?: TimeoutClass;
}

const row = (r: Row): readonly RouteEntry[] =>
  r.routes.map(([methods, pattern]) =>
    Object.freeze({
      id: r.id,
      methods,
      pattern,
      owner: r.owner,
      access: r.access,
      activeOrganization: "OPTIONAL" as const,
      suspendedMode: "BLOCK_ALL" as const,
      rateClass: r.rate ?? "general",
      bodyClass: r.body ?? "default",
      timeoutClass: r.timeout ?? "default",
    }),
  );

const ORG = "/api/v1/organizations";
const VC = "/api/v1/verification-cases";
const DON = "/api/v1/donations";
const RES = "/api/v1/reservations";
const FUL = "/api/v1/fulfillments";
const DT = "/api/v1/delivery-tasks";

export const ROUTE_REGISTRY: readonly RouteEntry[] = Object.freeze([
  // Gateway-owned.
  ...row({
    id: "RT-01",
    owner: "gateway",
    routes: [
      [["POST"], "/api/v1/auth/session"],
      [["POST"], "/api/v1/auth/refresh"],
      [["POST"], "/api/v1/auth/logout"],
    ],
    access: PUBLIC,
    rate: "sensitive",
  }),
  ...row({
    id: "RT-02",
    owner: "gateway",
    routes: [[["GET"], "/api/v1/me"]],
    access: ANY_AUTH,
  }),
  ...row({
    id: "RT-03",
    owner: "gateway",
    routes: [[["POST"], "/api/v1/me/active-organization"]],
    access: ANY_AUTH,
    rate: "sensitive",
  }),

  // Organization.
  ...row({
    id: "RT-04",
    owner: "organization-service",
    routes: [["ALL", `${ORG}/**`]],
    access: ANY_AUTH,
  }),
  // Admin-side verification paths sit outside `/organizations` (PL-003 CR-4, OD-18 approved
  // 2026-12-01). Same row id as the organization catch-all, Platform_Admin only.
  ...row({
    id: "RT-04",
    owner: "organization-service",
    routes: [["ALL", `${VC}/**`]],
    access: PLATFORM_ADMIN,
  }),
  ...row({
    id: "RT-05",
    owner: "organization-service",
    routes: [[["POST"], `${ORG}/invitations/accept`]],
    access: ANY_AUTH,
    rate: "sensitive",
  }),
  // RT-06: `sensitive` confirmed by PL-003 CR-3 (C-16).
  ...row({
    id: "RT-06",
    owner: "organization-service",
    routes: [[["POST"], `${ORG}/{id}/invitations`]],
    access: ANY_AUTH,
    rate: "sensitive",
  }),
  // RT-07: `sensitive` confirmed by PL-003 CR-3 (C-16).
  ...row({
    id: "RT-07",
    owner: "organization-service",
    routes: [[["POST"], `${ORG}/{id}/verification-cases/{caseId}/documents`]],
    access: ANY_AUTH,
    rate: "sensitive",
    body: "upload-document",
    timeout: "upload",
  }),
  // RT-08: paths corrected to the implemented ones (PL-003 CR-5).
  ...row({
    id: "RT-08",
    owner: "organization-service",
    routes: [
      [
        ["GET"],
        `${ORG}/{id}/verification-cases/{caseId}/documents/{documentId}/access`,
      ],
    ],
    access: ANY_AUTH,
    rate: "sensitive",
  }),
  ...row({
    id: "RT-08",
    owner: "organization-service",
    routes: [[["GET"], `${VC}/{caseId}/documents/{documentId}/access`]],
    access: PLATFORM_ADMIN,
    rate: "sensitive",
  }),
  // RT-09: `sensitive` confirmed by PL-003 CR-3 (C-16). Private-contact path corrected (CR-5).
  ...row({
    id: "RT-09",
    owner: "organization-service",
    routes: [
      [["GET"], `${ORG}/{id}/contacts`],
      [["GET"], `${ORG}/{id}/locations/{locationId}/private`],
    ],
    access: ANY_AUTH,
    rate: "sensitive",
  }),
  ...row({
    id: "RT-09",
    owner: "organization-service",
    routes: [[["GET"], `${VC}/{caseId}/private-contacts`]],
    access: PLATFORM_ADMIN,
    rate: "sensitive",
  }),

  // Donation.
  ...row({
    id: "RT-10",
    owner: "donation-service",
    routes: [["ALL", `${DON}/**`]],
    access: rolesOf(D_STAR, N_STAR, PA),
  }),
  ...row({
    id: "RT-11",
    owner: "donation-service",
    routes: [[["GET"], `${DON}/reference-data`]],
    access: ANY_AUTH,
  }),
  ...row({
    id: "RT-12",
    owner: "donation-service",
    routes: [[["POST"], `${DON}/{id}/images`]],
    access: rolesOf(D_STAR, N_STAR, PA),
    rate: "sensitive",
    body: "upload-image",
    timeout: "upload",
  }),
  ...row({
    id: "RT-13",
    owner: "donation-service",
    routes: [[["POST"], `${DON}/{id}/publish`]],
    access: rolesOf(D_STAR, N_STAR, PA),
    rate: "sensitive",
  }),
  ...row({
    id: "RT-14",
    owner: "donation-service",
    routes: [[["GET", "PUT"], `${DON}/{id}/pickup-location`]],
    access: rolesOf(D_STAR, N_STAR, PA),
    rate: "sensitive",
  }),
  // RT-15: candidate `sensitive`, kept `general` until PL-004 confirms (C-16).
  ...row({
    id: "RT-15",
    owner: "donation-service",
    routes: [[["GET"], `${DON}/{id}/images/{imageId}/access`]],
    access: rolesOf(D_STAR, N_STAR, PA),
  }),

  // Matching.
  // RT-16: rate class pending PL-006 OD-14, stays `general`.
  ...row({
    id: "RT-16",
    owner: "matching-service",
    routes: [
      [["GET"], "/api/v1/marketplace/**"],
      [["GET"], "/api/v1/matches/for-ngo"],
    ],
    access: rolesOf(N_STAR),
  }),
  ...row({
    id: "RT-17",
    owner: "matching-service",
    routes: [[["GET"], "/api/v1/matches/for-donation/{donationId}"]],
    access: rolesOf(D_STAR, PA),
  }),
  ...row({
    id: "RT-18",
    owner: "matching-service",
    routes: [["ALL", "/api/v1/match-policies/**"]],
    access: PLATFORM_ADMIN,
  }),

  // Reservation.
  ...row({
    id: "RT-19",
    owner: "reservation-service",
    routes: [["ALL", `${RES}/**`]],
    access: rolesOf(D_STAR, N_STAR, PA),
  }),
  ...row({
    id: "RT-20",
    owner: "reservation-service",
    routes: [
      [["POST"], RES],
      [["POST"], `${RES}/{id}/accept`],
      [["POST"], `${RES}/{id}/cancel`],
      [["POST"], `${RES}/{id}/no-show/appeal`],
    ],
    access: rolesOf(D_STAR, N_STAR, PA),
    rate: "sensitive",
  }),

  // Fulfillment (ADR-0002 exception: RT-21 is served here, not by reservation-service).
  ...row({
    id: "RT-21",
    owner: "fulfillment-service",
    routes: [[["GET"], `${RES}/{id}/pickup-details`]],
    access: rolesOf(D_STAR, N_STAR, L_STAR, PA),
    rate: "sensitive",
  }),
  ...row({
    id: "RT-22",
    owner: "fulfillment-service",
    routes: [["ALL", `${FUL}/**`]],
    access: rolesOf(D_STAR, N_STAR, L_STAR, PA),
  }),
  ...row({
    id: "RT-23",
    owner: "fulfillment-service",
    routes: [
      [["POST"], `${FUL}/{id}/otp`],
      [["POST"], `${FUL}/{id}/pickup-confirmation`],
      [["POST"], `${DT}/{id}/deliver`],
    ],
    access: rolesOf(D_STAR, N_STAR, L_STAR, PA),
    rate: "sensitive",
  }),
  ...row({
    id: "RT-24",
    owner: "fulfillment-service",
    routes: [[["POST"], `${FUL}/{id}/evidence`]],
    access: rolesOf(D_STAR, N_STAR, L_STAR, PA),
    rate: "sensitive",
    body: "upload-evidence",
    timeout: "upload",
  }),
  ...row({
    id: "RT-25",
    owner: "fulfillment-service",
    routes: [["ALL", `${DT}/**`]],
    access: rolesOf(L_STAR, PA),
  }),
  ...row({
    id: "RT-26",
    owner: "fulfillment-service",
    routes: [[["GET"], `${DT}/{id}/route-details`]],
    access: rolesOf(L_STAR, PA),
    rate: "sensitive",
  }),

  // Notification.
  ...row({
    id: "RT-27",
    owner: "notification-service",
    routes: [
      ["ALL", "/api/v1/notifications/**"],
      ["ALL", "/api/v1/activity/**"],
      ["ALL", "/api/v1/preferences/**"],
    ],
    access: ANY_AUTH,
  }),
  // RT-28: A1.4 gives `sensitive` with "where applicable (C-16)" as source. Taken as confirmed
  // by the row text, which has no "(candidate)" marker.
  ...row({
    id: "RT-28",
    owner: "notification-service",
    routes: [
      [["PUT"], "/api/v1/preferences/**"],
      [["POST"], "/api/v1/notifications/read-all"],
    ],
    access: ANY_AUTH,
    rate: "sensitive",
  }),

  // Impact.
  ...row({
    id: "RT-29",
    owner: "impact-service",
    routes: [
      ["ALL", "/api/v1/impact/**"],
      ["ALL", "/api/v1/dashboards/**"],
    ],
    access: rolesOf(D_STAR, N_STAR, L_STAR, PA),
  }),
  ...row({
    id: "RT-30",
    owner: "impact-service",
    routes: [
      [["GET"], "/api/v1/impact/exceptions"],
      [["GET"], "/api/v1/impact/audit-events"],
      [["GET"], "/api/v1/dashboards/platform"],
    ],
    access: PLATFORM_ADMIN,
  }),
  ...row({
    id: "RT-31",
    owner: "impact-service",
    routes: [["ALL", "/api/v1/audit/**"]],
    access: PLATFORM_ADMIN,
    rate: "sensitive",
  }),
  ...row({
    id: "RT-32",
    owner: "impact-service",
    routes: [["ALL", "/api/v1/admin/**"]],
    access: PLATFORM_ADMIN,
  }),
  // RT-33: candidate `sensitive`, kept `general` until PL-011 confirms (C-16).
  ...row({
    id: "RT-33",
    owner: "impact-service",
    routes: [[["POST"], "/api/v1/admin/read-models/backfill"]],
    access: PLATFORM_ADMIN,
  }),

  // AI Intelligence.
  ...row({
    id: "RT-34",
    owner: "ai-intelligence-service",
    routes: [["ALL", "/api/v1/ai/**"]],
    access: rolesOf(D_STAR, PA),
    rate: "sensitive",
    timeout: "ai",
  }),
]);

/** `res.locals` key under which authz records the entry it resolved, for the proxy to reuse. */
export const ROUTE_ENTRY_LOCALS_KEY = "routeEntry";

/** The entry resolved for this request, or undefined. */
export function routeEntryOf(res: {
  readonly locals: Record<string, unknown>;
}): RouteEntry | undefined {
  const value = res.locals[ROUTE_ENTRY_LOCALS_KEY];
  return value === undefined ? undefined : (value as RouteEntry);
}

const TAIL = "**";

interface CompiledEntry {
  readonly entry: RouteEntry;
  readonly segments: readonly string[];
  readonly hasTail: boolean;
  readonly literalCount: number;
}

const splitPath = (path: string): string[] =>
  path.split("/").filter((s) => s.length > 0);

const isParam = (segment: string): boolean => /^\{[a-zA-Z]+\}$/.test(segment);

function compile(entry: RouteEntry): CompiledEntry {
  const all = splitPath(entry.pattern);
  const hasTail = all.at(-1) === TAIL;
  const segments = hasTail ? all.slice(0, -1) : all;
  return {
    entry,
    segments,
    hasTail,
    literalCount: segments.filter((s) => !isParam(s)).length,
  };
}

const COMPILED: readonly CompiledEntry[] = ROUTE_REGISTRY.map(compile);

function matches(c: CompiledEntry, path: readonly string[]): boolean {
  if (
    c.hasTail
      ? path.length < c.segments.length
      : path.length !== c.segments.length
  ) {
    return false;
  }
  return c.segments.every((s, i) => isParam(s) || s === path[i]);
}

/** Positive when `a` ranks above `b`. */
function rank(a: CompiledEntry, b: CompiledEntry): number {
  if (a.literalCount !== b.literalCount) return a.literalCount - b.literalCount;
  // Same literal count: an entry without a `**` tail is more specific.
  if (a.hasTail !== b.hasTail) return a.hasTail ? -1 : 1;
  // An entry that names its methods beats one that accepts every method (RT-28 over RT-27).
  const aAll = a.entry.methods === "ALL";
  const bAll = b.entry.methods === "ALL";
  if (aAll !== bAll) return aAll ? -1 : 1;
  // A literal beats a parameter at the earliest differing position.
  const len = Math.min(a.segments.length, b.segments.length);
  for (let i = 0; i < len; i += 1) {
    const aParam = isParam(a.segments[i] ?? "");
    const bParam = isParam(b.segments[i] ?? "");
    if (aParam !== bParam) return aParam ? -1 : 1;
  }
  return 0;
}

const methodAllowed = (entry: RouteEntry, method: string): boolean =>
  entry.methods === "ALL" ||
  (entry.methods as readonly string[]).includes(method);

/**
 * Pure route lookup (R45). Returns the matching entry with the most literal segments among the
 * entries that list `method`, or undefined (the caller answers 404). `normalizedPath` is the
 * output of path normalization (task 20.2). One trailing slash is ignored. Matching is
 * case-sensitive. Method names are matched in upper case as Express reports them.
 */
export function resolveRoute(
  method: string,
  normalizedPath: string,
  registry: readonly RouteEntry[] = ROUTE_REGISTRY,
): RouteEntry | undefined {
  const path = splitPath(normalizedPath);
  const candidates = (
    registry === ROUTE_REGISTRY ? COMPILED : registry.map(compile)
  ).filter((c) => methodAllowed(c.entry, method) && matches(c, path));
  let best: CompiledEntry | undefined;
  for (const c of candidates) {
    if (best === undefined || rank(c, best) > 0) best = c;
  }
  return best?.entry;
}
