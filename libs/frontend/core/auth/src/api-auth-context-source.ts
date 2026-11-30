/**
 * `ApiAuthContextSource`: `AuthContextSource` backed by the `API_Client`
 * (Requirements 15.3, 15.7, 21.5).
 *
 * `core/auth` never imports `core/api` (design.md Library Catalogue). The client arrives through
 * the structural `ContextApi` port: `ApiClient` satisfies it as is, and the composition root builds
 *
 *     new ApiAuthContextSource({ api: inject(API_CLIENT), newSubmission: () => createSubmission() })
 *
 * The type parameter `I` carries the client's idempotency argument type without naming it here.
 *
 * The access token parameter of the port is not used for the request: the `API_Client` reads the
 * token from its own `AccessTokenSource`, which the app wires to `AuthAdapter.getAccessToken()`.
 * The adapter stores the grant before it calls this source, so both give the same token.
 *
 * A `401`/`TOKEN_EXPIRED` here is reported as `UNAUTHENTICATED`. The refresh-and-replay path is
 * the `API_Client`'s concern (task 19.13), not this file's.
 */
import {
  isApiError,
  type Membership,
  type PlatformRole,
  type RequestContext,
} from "@pantryloop/frontend/shared/models";
import type {
  AuthContextResult,
  AuthContextSource,
  ContextFailureCode,
} from "./auth-context-source.ts";

/** What this source needs from an HTTP response. `ApiResponse` has more fields. */
export interface ContextApiResponse {
  readonly status: number;
  readonly body: unknown;
}

/** The part of `ApiClient` used here. Method syntax keeps it assignable from `ApiClient`. */
export interface ContextApi<I> {
  get(path: string): Promise<ContextApiResponse>;
  post(
    path: string,
    body: unknown,
    idempotency: I,
  ): Promise<ContextApiResponse>;
}

export interface ApiAuthContextSourceDeps<I> {
  readonly api: ContextApi<I>;
  /** One new idempotency handle per user-initiated switch. */
  readonly newSubmission: () => I;
}

export const ME_PATH = "/me";
export const ACTIVE_ORGANIZATION_PATH = "/me/active-organization";

// TEMPORARY wire model (Requirement 21.4): `/me` and `/me/active-organization` are not in
// apps/api-gateway/openapi.yaml yet. Shape follows PL-001-PL-002-INTEGRATION-CONTRACT section 8
// (mirrored by `MeResponseBody` in shared/testing). Replace with the generated type in task 46.1.
// Only the fields read below are listed. Anything else in the body is ignored.
//   { userId: string, memberships: Membership[], activeOrganizationId: string | null, ... }
// The marked parsers below are registered in tools/scripts/api-types/temporary-models.json.

const ROLES: Readonly<Record<PlatformRole, true>> = {
  PLATFORM_ADMIN: true,
  DONOR_ADMIN: true,
  DONOR_STAFF: true,
  NGO_ADMIN: true,
  NGO_STAFF: true,
  DELIVERY_ADMIN: true,
  DELIVERY_OPERATOR: true,
};
const ORGANIZATION_TYPES: Readonly<
  Record<Membership["organizationType"], true>
> = {
  DONOR: true,
  NGO: true,
  DELIVERY_PARTNER: true,
};
const ORGANIZATION_STATUSES: Readonly<
  Record<Membership["organizationStatus"], true>
> = {
  PENDING: true,
  VERIFIED: true,
  REJECTED: true,
  SUSPENDED: true,
};

const isKey = <T extends string>(
  table: Readonly<Record<T, true>>,
  value: unknown,
): value is T => typeof value === "string" && Object.hasOwn(table, value);

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

// TEMPORARY(contract: GET /api/v1/me memberships[] (not in apps/api-gateway/openapi.yaml; integration contract section 8), reconcile: task 46)
function parseMembership(value: unknown): Membership | undefined {
  const raw = asRecord(value);
  if (raw === undefined) return undefined;
  const { organizationId, organizationType, role, organizationStatus } = raw;
  if (typeof organizationId !== "string" || organizationId === "")
    return undefined;
  if (
    !isKey(ORGANIZATION_TYPES, organizationType) ||
    !isKey(ROLES, role) ||
    !isKey(ORGANIZATION_STATUSES, organizationStatus)
  ) {
    return undefined;
  }
  // Built from the four known fields, so nothing else in the payload reaches the context.
  return { organizationId, organizationType, role, organizationStatus };
}

// TEMPORARY(contract: GET /api/v1/me and POST /api/v1/me/active-organization responses (not in apps/api-gateway/openapi.yaml; integration contract section 8), reconcile: task 46)
/**
 * Maps the `/me` wire body to `RequestContext`, or returns `undefined` when the structure is wrong.
 * - A membership that does not parse is dropped (fewer permissions, never more).
 * - `activeOrganizationId` is kept only when it names a parsed membership; `null` becomes absent.
 */
export function parseMeBody(body: unknown): RequestContext | undefined {
  const raw = asRecord(body);
  if (raw === undefined) return undefined;
  const { userId, memberships, activeOrganizationId } = raw;
  if (
    typeof userId !== "string" ||
    userId === "" ||
    !Array.isArray(memberships)
  )
    return undefined;
  const parsed: Membership[] = [];
  for (const entry of memberships as unknown[]) {
    const membership = parseMembership(entry);
    if (membership !== undefined) parsed.push(membership);
  }
  const active =
    typeof activeOrganizationId === "string" &&
    parsed.some((m) => m.organizationId === activeOrganizationId)
      ? activeOrganizationId
      : undefined;
  return active === undefined
    ? { userId, memberships: parsed }
    : { userId, memberships: parsed, activeOrganizationId: active };
}

const failure = (code: ContextFailureCode): AuthContextResult => ({
  ok: false,
  code,
});

/** Maps whatever the client threw to a stable code. Messages and details are never copied. */
function toFailure(caught: unknown): AuthContextResult {
  if (!isApiError(caught)) return failure("UNEXPECTED");
  switch (caught.kind) {
    case "unauthenticated":
    case "tokenExpired":
      return failure("UNAUTHENTICATED");
    case "forbidden":
    case "organizationSuspended":
      return failure("FORBIDDEN");
    case "network":
    case "timeout":
    case "upstreamUnavailable":
    case "upstreamTimeout":
    case "authProviderUnavailable":
    case "rateLimited":
    case "internal":
      return failure("NETWORK_ERROR");
    case "contract":
      return failure("INVALID_RESPONSE");
    default:
      return failure("UNEXPECTED");
  }
}

export class ApiAuthContextSource<I> implements AuthContextSource {
  constructor(private readonly deps: ApiAuthContextSourceDeps<I>) {}

  // The access token argument of the port is intentionally not declared: see the file header.
  async load(): Promise<AuthContextResult> {
    try {
      return this.toContext(await this.deps.api.get(ME_PATH));
    } catch (caught) {
      return toFailure(caught);
    }
  }

  /**
   * The Gateway answers with the updated `/me` context, so that body is the result. A second
   * `GET /me` is not made: the active organization is not stored by the Gateway (the client sends
   * it per request), so the re-read would not show the switch.
   */
  async switchOrganization(
    _accessToken: string,
    organizationId: string,
  ): Promise<AuthContextResult> {
    void _accessToken;
    try {
      const response = await this.deps.api.post(
        ACTIVE_ORGANIZATION_PATH,
        { organizationId },
        this.deps.newSubmission(),
      );
      const result = this.toContext(response);
      // A switch must end on the requested organization, or it did not happen.
      if (result.ok && result.context.activeOrganizationId !== organizationId)
        return failure("FORBIDDEN");
      return result;
    } catch (caught) {
      return toFailure(caught);
    }
  }

  private toContext(response: ContextApiResponse): AuthContextResult {
    const context = parseMeBody(response.body);
    return context === undefined
      ? failure("INVALID_RESPONSE")
      : { ok: true, context };
  }
}
