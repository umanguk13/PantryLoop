import { baseConfigSchema, loadConfigOrExit } from "@pantryloop/backend-common";
import { z } from "zod";
import { toMatchingPolicyCatalogConfig } from "../modules/matching/infrastructure/policy/policy-catalog-port.ts";
import type { MatchingPolicyCatalogConfig } from "../modules/matching/infrastructure/policy/policy-catalog-port.ts";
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
/** Optional finite number above zero. An empty value counts as not set (no default). */
const optionalPositiveNumber = (max: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().positive().max(max).optional(),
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
/** Engineering value with a default (A-08 pattern). An empty value uses the default. */
const engineeringInt = (fallback: number, max: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(max).default(fallback),
  );
/** Broker names (queue, exchange). Defaults match infrastructure/rabbitmq/definitions.json. */
const brokerName = (fallback: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._-]{1,255}$/, "must be a valid broker name")
      .default(fallback),
  );
/** Comma-separated routing keys (event type names). An empty value uses the default list. */
const routingKeyList = (fallback: readonly string[]) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .transform((value) =>
        value
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0),
      )
      .pipe(z.array(z.string().regex(/^[A-Za-z0-9._-]{1,255}$/)).min(1))
      .default([...fallback]),
  );
/** Bindings of the matching queue in infrastructure/rabbitmq/definitions.json (FR-003, FR-004). */
export const DEFAULT_ORGANIZATION_EVENT_BINDINGS = [
  "OrganizationVerified",
  "OrganizationSuspended",
  "NgoCapabilitiesChanged",
  "OrganizationServiceAreaChanged",
] as const;
export const DEFAULT_DONATION_EVENT_BINDINGS = [
  "DonationPublished",
  "DonationUpdated",
  "DonationPaused",
  "DonationCancelled",
  "DonationExpired",
  "DonationReserved",
  "DonationCompleted",
] as const;
/**
 * Environment of matching-service. Names follow the inventory in design.md.
 * Connection URLs and technical settings are optional so the skeleton and
 * existing tests keep starting. A value that is set must be valid, or startup
 * fails (NFR-010). Business policy lives in PolicyVersion rows, not here.
 * MATCHING_GEO_SEARCH_MAX_RADIUS_METERS has no default: unset starts the service
 * and fails only the dependent query with POLICY_NOT_CONFIGURED.
 */
export const serviceConfigSchema = baseConfigSchema
  .extend({
    MATCHING_DATABASE_URL: optionalUrl,
    REDIS_URL: optionalUrl,
    RABBITMQ_URL: optionalUrl,
    // User-token verification (PL-002). Unset values make every user token fail closed with a 503.
    SUPABASE_JWKS_URL: optionalUrl,
    SUPABASE_JWT_ISSUER: optionalText,
    SUPABASE_JWT_AUDIENCE: optionalText,
    JWT_ALGORITHMS_ALLOWED: algorithmList,
    JWT_CLOCK_SKEW_SECONDS: optionalInt(0, 300),
    JWKS_CACHE_TTL_SECONDS: optionalInt(1, 86400),
    JWKS_REFRESH_MIN_INTERVAL_SECONDS: optionalInt(1, 86400),
    JWKS_FETCH_TIMEOUT_MS: optionalInt(100, 60000),
    // Verifies service tokens of internal callers (for example Reservation).
    SERVICE_IDENTITY_PUBLIC_KEYS: optionalPublicKeys,
    // Outbound call to Organization_Service's membership snapshot (same names as donation-service and the
    // gateway). Unset values make every call fail closed with UPSTREAM_UNAVAILABLE (503).
    ORGANIZATION_SERVICE_URL: optionalUrl,
    // Signs this service's own outbound service tokens. Server side only, never logged.
    SERVICE_IDENTITY_PRIVATE_KEY: optionalText,
    // Lifetime of an outbound service token. Unset uses the provider default (60 seconds).
    INTERNAL_TOKEN_TTL_SECONDS: optionalInt(1, 3600),
    // Projection rebuild (FR-007). The rebuild reads the owners' bulk snapshot APIs. None of the next three
    // values has a default: when one a rebuild needs is unset, the rebuild route fails closed with
    // REBUILD_NOT_CONFIGURED (503) and nothing is fetched.
    DONATION_SERVICE_URL: optionalUrl,
    // Snapshots requested per page and rows replaced per transaction. Organization_Service allows at most 200.
    MATCHING_REBUILD_BATCH_SIZE: optionalInt(1, 1000),
    // The Donation service's public coordinate precision (its own policy value, not in the snapshot payload).
    MATCHING_DONATION_COORDINATE_PRECISION_METERS:
      optionalPositiveNumber(1_000_000),
    // Per-request timeout of a snapshot page read. Engineering value (A-08 pattern), same as the
    // Organization membership client.
    MATCHING_SNAPSHOT_TIMEOUT_MS: engineeringInt(3000, 60000),
    // How often the projection-staleness gauge is sampled (FR-008). Engineering value, not business policy.
    MATCHING_STALENESS_SAMPLE_INTERVAL_SECONDS: engineeringInt(60, 86400),
    // RabbitMQ bindings. Queue and exchange come from infrastructure/rabbitmq/definitions.json.
    MATCHING_EVENTS_QUEUE: brokerName("matching.events"),
    MATCHING_EVENTS_EXCHANGE: brokerName("pantryloop.events"),
    MATCHING_ORGANIZATION_EVENT_BINDINGS: routingKeyList(
      DEFAULT_ORGANIZATION_EVENT_BINDINGS,
    ),
    MATCHING_DONATION_EVENT_BINDINGS: routingKeyList(
      DEFAULT_DONATION_EVENT_BINDINGS,
    ),
    // List pagination bounds: engineering values with defaults.
    MATCHING_LIST_DEFAULT_LIMIT: engineeringInt(20, 1000),
    MATCHING_LIST_MAX_LIMIT: engineeringInt(100, 1000),
    // OD-02 technical ceiling on a caller-supplied radius. No default.
    MATCHING_GEO_SEARCH_MAX_RADIUS_METERS: optionalInt(1, 20000000),
  })
  .refine(
    (config) =>
      config.MATCHING_LIST_DEFAULT_LIMIT <= config.MATCHING_LIST_MAX_LIMIT,
    {
      path: ["MATCHING_LIST_DEFAULT_LIMIT"],
      message: "must not exceed MATCHING_LIST_MAX_LIMIT",
    },
  );
export type ServiceConfig = z.output<typeof serviceConfigSchema>;
/** Validate the environment. Invalid configuration blocks startup. */
export const loadServiceConfig = (): ServiceConfig =>
  loadConfigOrExit(serviceConfigSchema);
/** Policy catalog view of a validated configuration. Unset values stay undefined. */
export const policyCatalogFromConfig = (
  config: ServiceConfig,
): MatchingPolicyCatalogConfig => toMatchingPolicyCatalogConfig(config);
