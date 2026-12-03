// Pure types. No Angular, HTTP or storage import (design.md, Data Models).

export type ApiErrorKind =
  | "unauthenticated"
  | "tokenExpired"
  | "forbidden"
  | "organizationSuspended"
  | "notFound"
  | "validation"
  | "badRequest"
  | "internal"
  | "rateLimited"
  | "payloadTooLarge"
  | "upstreamUnavailable"
  | "upstreamTimeout"
  | "authProviderUnavailable"
  | "network"
  | "timeout"
  | "cancelled"
  | "contract"
  | "unknown";

export interface ApiError {
  readonly kind: ApiErrorKind;
  /** Preserved verbatim, even when kind is "unknown". */
  readonly code: string;
  readonly status?: number;
  readonly correlationId?: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;
  readonly details?: Readonly<
    Record<string, string | number | boolean | readonly string[]>
  >;
  /** VALIDATION_FAILED only. */
  readonly issues?: readonly {
    readonly path: string;
    readonly message: string;
  }[];
  readonly i18nKey: string;
}

/** The server sends { items, nextCursor }; PageAdapter derives hasNext. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string;
  readonly hasNext: boolean;
}

// Public and private location are never the same type (Requirement 29.2).
export interface PublicLocation {
  readonly localityLabel: string;
  readonly approxLat: number;
  readonly approxLng: number;
}

export interface PrivateLocationDisclosure {
  readonly exactAddress: string;
  readonly exactLat: number;
  readonly exactLng: number;
  readonly grantExpiresAt: string;
}

export type AuthState =
  | "initializing"
  | "unauthenticated"
  | "authenticated"
  | "refreshing"
  | "reauthRequired";

export type PlatformRole =
  | "PLATFORM_ADMIN"
  | "DONOR_ADMIN"
  | "DONOR_STAFF"
  | "NGO_ADMIN"
  | "NGO_STAFF"
  | "DELIVERY_ADMIN"
  | "DELIVERY_OPERATOR";

// Wire shape: components.schemas.Membership in apps/api-gateway/openapi.yaml. This library stays free
// of other libraries, so the match with the generated type is a compile-time check in
// core/api (gateway-contract.test.ts).
export interface Membership {
  readonly organizationId: string;
  readonly organizationType: "DONOR" | "NGO" | "DELIVERY_PARTNER";
  readonly role: PlatformRole;
  readonly organizationStatus:
    "PENDING" | "VERIFIED" | "REJECTED" | "SUSPENDED";
}

/**
 * Client-side identity context derived from /api/v1/me (components.schemas.MeResponse). It is not a
 * wire type: a null active organization becomes absent and provider details are not kept.
 */
export interface RequestContext {
  readonly userId: string;
  readonly memberships: readonly Membership[];
  readonly platformRoles?: readonly "PLATFORM_ADMIN"[];
  readonly activeOrganizationId?: string;
}

export interface RuntimeConfig {
  readonly apiBaseUrl: string;
  readonly environmentName: "development" | "staging" | "production";
  readonly defaultLocale: "en" | "gu" | "hi";
  readonly enabledLocales: readonly ("en" | "gu" | "hi")[];
  /** "Asia/Kolkata" for the demo. */
  readonly defaultTimeZone: string;
  readonly featureFlags: Readonly<Record<string, boolean>>;
}
