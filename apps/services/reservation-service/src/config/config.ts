import { baseConfigSchema, loadConfigOrExit } from "@pantryloop/backend-common";
import { z } from "zod";
import { toReservationPolicyConfig } from "../modules/reservation/infrastructure/policy/policy-config.ts";
import type { ReservationPolicyConfig } from "../modules/reservation/infrastructure/policy/policy-config.ts";

/** An empty value counts as not set, so Compose files can leave variables blank. */
const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;
const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());
const optionalText = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1).optional(),
);

/** Service identity public keys: a JSON object of key id to PEM public key. */
const optionalPublicKeys = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .transform((value, ctx) => {
      try {
        return JSON.parse(value) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "must be valid JSON" });
        return z.NEVER;
      }
    })
    .pipe(
      z
        .record(z.string().min(1), z.string().min(1))
        .refine((keys) => Object.keys(keys).length > 0, "must not be empty"),
    )
    .optional(),
);

/** Optional integer within a range. An empty value counts as not set (no default). */
const optionalInt = (min: number, max: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(min).max(max).optional(),
  );

/** Engineering value with a default (A-08). An empty value uses the default. */
const engineeringInt = (fallback: number, max: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(max).default(fallback),
  );

/** Comma-separated JWT algorithm allowlist. `none` and HMAC algorithms are rejected. */
const ALLOWED_ASYMMETRIC_ALGORITHMS = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
] as const;
const algorithmList = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .transform((value) =>
      value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    )
    .pipe(z.array(z.enum(ALLOWED_ASYMMETRIC_ALGORITHMS)).min(1))
    .optional(),
);

/**
 * Environment of reservation-service. Names follow the inventory in design.md.
 * Technical settings are optional so the skeleton keeps starting. A value that is set must be valid,
 * or startup fails (NFR-010). Missing user-token or upstream settings fail closed at request time.
 * Policy values (OD-01 to OD-03) have no default: unset starts the service and fails only the
 * dependent endpoint or process with POLICY_NOT_CONFIGURED (A-08, FR-051, FR-064).
 */
export const serviceConfigSchema = baseConfigSchema
  .extend({
    RESERVATION_DATABASE_URL: optionalUrl,
    REDIS_URL: optionalUrl,
    RABBITMQ_URL: optionalUrl,

    // User-token verification (PL-002), same names as the other services.
    SUPABASE_JWKS_URL: optionalUrl,
    SUPABASE_JWT_ISSUER: optionalText,
    SUPABASE_JWT_AUDIENCE: optionalText,
    JWT_ALGORITHMS_ALLOWED: algorithmList,
    JWT_CLOCK_SKEW_SECONDS: optionalInt(0, 300),
    JWKS_CACHE_TTL_SECONDS: optionalInt(1, 86400),
    JWKS_REFRESH_MIN_INTERVAL_SECONDS: optionalInt(1, 86400),
    JWKS_FETCH_TIMEOUT_MS: optionalInt(100, 60000),

    // Service identity. Public keys verify inbound service tokens. The private key signs outbound
    // tokens. Server side only, never logged.
    SERVICE_IDENTITY_PUBLIC_KEYS: optionalPublicKeys,
    SERVICE_IDENTITY_PRIVATE_KEY: optionalText,
    INTERNAL_TOKEN_TTL_SECONDS: optionalInt(1, 3600),

    // Synchronous reserve-time dependencies. Unset values fail closed with UPSTREAM_UNAVAILABLE (FR-005).
    DONATION_SERVICE_URL: optionalUrl,
    ORGANIZATION_SERVICE_URL: optionalUrl,
    MATCHING_SERVICE_URL: optionalUrl,
    // Audience claim of the outbound service token for each dependency.
    RESERVATION_DONATION_TOKEN_AUDIENCE: optionalText,
    RESERVATION_ORGANIZATION_TOKEN_AUDIENCE: optionalText,
    RESERVATION_MATCHING_TOKEN_AUDIENCE: optionalText,

    // List pagination bounds: engineering values with defaults (A-08).
    RESERVATION_LIST_DEFAULT_LIMIT: engineeringInt(20, 1000),
    RESERVATION_LIST_MAX_LIMIT: engineeringInt(100, 1000),

    // Policy values. No default anywhere in code.
    RESERVATION_DEADLINE_GRACE_MINUTES: optionalInt(0, 525600), // OD-01
    RESERVATION_EXPIRY_POLL_INTERVAL_MS: optionalInt(1000, 86_400_000), // OD-02
    RESERVATION_PICKUP_WINDOW_MINUTES: optionalInt(1, 525600), // OD-03
    RESERVATION_NO_SHOW_APPEAL_WINDOW_HOURS: optionalInt(1, 8760), // OD-03
    RESERVATION_CONSENT_POLICY_VERSION: optionalText, // PRV-002
  })
  .refine(
    (config) =>
      config.RESERVATION_LIST_DEFAULT_LIMIT <=
      config.RESERVATION_LIST_MAX_LIMIT,
    {
      path: ["RESERVATION_LIST_DEFAULT_LIMIT"],
      message: "must not exceed RESERVATION_LIST_MAX_LIMIT",
    },
  );

export type ServiceConfig = z.output<typeof serviceConfigSchema>;

/** Validate the environment. Invalid configuration blocks startup. */
export const loadServiceConfig = (): ServiceConfig =>
  loadConfigOrExit(serviceConfigSchema);

/** Policy view of a validated configuration. Unset values stay undefined. */
export const policyFromConfig = (
  config: ServiceConfig,
): ReservationPolicyConfig => toReservationPolicyConfig(config);
