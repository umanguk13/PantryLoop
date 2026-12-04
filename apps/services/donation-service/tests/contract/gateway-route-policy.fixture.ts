/**
 * PL-004 task 16.4 (OD-16, API-001): the Gateway route-policy entries that PL-004 requires.
 *
 * This is a copy of the shape of `apps/api-gateway/src/authorization/route-registry.ts`
 * (`RouteEntry`), kept here so the donation service does not import Gateway code. It states what
 * PL-004 needs. It does not change the Gateway. Applying a difference is a PL-002 change request
 * (see docs/api/pl-004-gateway-change-requests.md).
 *
 * Patterns use `{name}` for one non-empty segment and a trailing `**` for "this path and
 * everything below it", the same as the Gateway.
 */

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type RateClass = "general" | "sensitive";
export type BodyClass = "default" | "upload-image";
export type TimeoutClass = "default" | "upload";

export interface RequiredRouteEntry {
  /** Gateway registry row id, for example "RT-12". */
  readonly id: string;
  readonly methods: readonly HttpMethod[] | "ALL";
  readonly pattern: string;
  readonly rateClass: RateClass;
  readonly bodyClass: BodyClass;
  readonly timeoutClass: TimeoutClass;
  /** Why PL-004 needs this entry. */
  readonly reason: string;
}

const DON = "/api/v1/donations";

export const REQUIRED_ROUTE_ENTRIES: readonly RequiredRouteEntry[] = [
  {
    id: "RT-10",
    methods: "ALL",
    pattern: `${DON}/**`,
    rateClass: "general",
    bodyClass: "default",
    timeoutClass: "default",
    reason:
      "Catch-all so every donation route is routed to the donation service.",
  },
  {
    id: "RT-11",
    methods: ["GET"],
    pattern: `${DON}/reference-data`,
    rateClass: "general",
    bodyClass: "default",
    timeoutClass: "default",
    reason: "FR-105: any authenticated user reads reference data.",
  },
  {
    id: "RT-12",
    methods: ["POST"],
    pattern: `${DON}/{id}/images`,
    rateClass: "sensitive",
    bodyClass: "upload-image",
    timeoutClass: "upload",
    reason:
      "OD-16: multipart body-size override and sensitive rate limit for image upload.",
  },
  {
    id: "RT-13",
    methods: ["POST"],
    pattern: `${DON}/{id}/publish`,
    rateClass: "sensitive",
    bodyClass: "default",
    timeoutClass: "default",
    reason: "OD-16: sensitive rate limit for publication.",
  },
  {
    id: "RT-14",
    methods: ["GET", "PUT"],
    pattern: `${DON}/{id}/pickup-location`,
    rateClass: "sensitive",
    bodyClass: "default",
    timeoutClass: "default",
    reason:
      "OD-16: sensitive rate limit for the private-location read (and write).",
  },
];

/** Routes PL-004 needs to be `sensitive`. Every one must resolve to a sensitive fixture entry. */
export const MUST_BE_SENSITIVE: readonly {
  readonly method: HttpMethod;
  readonly path: string;
}[] = [
  { method: "POST", path: `${DON}/{id}/images` },
  { method: "POST", path: `${DON}/{id}/publish` },
  { method: "GET", path: `${DON}/{id}/pickup-location` },
  { method: "PUT", path: `${DON}/{id}/pickup-location` },
];

const split = (p: string): string[] => p.split("/").filter((s) => s.length > 0);
const isParam = (s: string): boolean => /^\{[a-zA-Z]+\}$/.test(s);

interface Compiled {
  readonly entry: RequiredRouteEntry;
  readonly segments: string[];
  readonly hasTail: boolean;
  readonly literals: number;
}

function compile(entry: RequiredRouteEntry): Compiled {
  const all = split(entry.pattern);
  const hasTail = all.at(-1) === "**";
  const segments = hasTail ? all.slice(0, -1) : all;
  return {
    entry,
    segments,
    hasTail,
    literals: segments.filter((s) => !isParam(s)).length,
  };
}

/**
 * Same resolution rule as the Gateway: among entries that list the method and match the path,
 * the one with the most literal segments wins. Ties prefer a non-`**` entry.
 */
export function resolveFixture(
  method: string,
  path: string,
  entries: readonly RequiredRouteEntry[] = REQUIRED_ROUTE_ENTRIES,
): RequiredRouteEntry | undefined {
  const parts = split(path);
  let best: Compiled | undefined;
  for (const c of entries.map(compile)) {
    const methodOk =
      c.entry.methods === "ALL" ||
      (c.entry.methods as readonly string[]).includes(method);
    const lengthOk = c.hasTail
      ? parts.length >= c.segments.length
      : parts.length === c.segments.length;
    if (!methodOk || !lengthOk) continue;
    if (!c.segments.every((s, i) => isParam(s) || s === parts[i])) continue;
    if (
      best === undefined ||
      c.literals > best.literals ||
      (c.literals === best.literals && best.hasTail && !c.hasTail)
    ) {
      best = c;
    }
  }
  return best?.entry;
}
