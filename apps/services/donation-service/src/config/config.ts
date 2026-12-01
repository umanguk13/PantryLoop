import { baseConfigSchema, loadConfigOrExit } from "@pantryloop/backend-common";
import { z } from "zod";
import {
  donationPolicyEnvShape,
  toDonationPolicyConfig,
} from "../modules/donation/infrastructure/policy/policy-config.ts";
import type { DonationPolicyConfig } from "../modules/donation/infrastructure/policy/policy-config.ts";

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

/** Optional integer within a range. An empty value counts as not set. */
const optionalInt = (min: number, max: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(min).max(max).optional(),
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

/** Engineering value with a default (A-10). An empty value uses the default. */
const engineeringInt = (fallback: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().positive().default(fallback),
  );

/**
 * Environment of donation-service. Names follow the inventory in design.md.
 * Connection URLs and technical settings are optional so the skeleton and
 * existing tests keep starting. A value that is set must be valid, or startup fails.
 * Policy variables are never defaulted (see policy-config.ts).
 */
export const serviceConfigSchema = baseConfigSchema
  .extend({
    DONATION_DATABASE_URL: optionalUrl,
    REDIS_URL: optionalUrl,
    RABBITMQ_URL: optionalUrl,

    // User token validation (PL-002 settings, checked again by this service). Same names as the gateway.
    SUPABASE_JWKS_URL: optionalUrl,
    SUPABASE_JWT_ISSUER: optionalText,
    SUPABASE_JWT_AUDIENCE: optionalText,
    JWT_ALGORITHMS_ALLOWED: algorithmList,
    JWT_CLOCK_SKEW_SECONDS: optionalInt(0, 300),
    JWKS_CACHE_TTL_SECONDS: optionalInt(1, 86400),
    JWKS_REFRESH_MIN_INTERVAL_SECONDS: optionalInt(1, 86400),
    JWKS_FETCH_TIMEOUT_MS: optionalInt(100, 60000),
    // Signs this service's own outbound service tokens. Server side only, never logged.
    SERVICE_IDENTITY_PRIVATE_KEY: optionalText,
    // Verifies service tokens of internal callers.
    SERVICE_IDENTITY_PUBLIC_KEYS: optionalPublicKeys,
    ORGANIZATION_SERVICE_URL: optionalUrl,
    // Supabase Storage (server side only). Bucket stays private.
    SUPABASE_URL: optionalUrl,
    STORAGE_BUCKET_DONATION_IMAGES: optionalText,

    // Engineering values (A-10).
    DONATION_LIST_DEFAULT_LIMIT: engineeringInt(20),
    DONATION_LIST_MAX_LIMIT: engineeringInt(100),
    DONATION_EXPIRATION_SWEEP_INTERVAL_SECONDS: engineeringInt(60),

    ...donationPolicyEnvShape,
  })
  .refine(
    (config) =>
      config.DONATION_LIST_DEFAULT_LIMIT <= config.DONATION_LIST_MAX_LIMIT,
    {
      path: ["DONATION_LIST_DEFAULT_LIMIT"],
      message: "must not exceed DONATION_LIST_MAX_LIMIT",
    },
  );

export type ServiceConfig = z.output<typeof serviceConfigSchema>;

/** Validate the environment. Invalid configuration blocks startup. */
export const loadServiceConfig = (): ServiceConfig =>
  loadConfigOrExit(serviceConfigSchema);

/** Policy view of a validated configuration. Unset policy values stay undefined. */
export const policyFromConfig = (config: ServiceConfig): DonationPolicyConfig =>
  toDonationPolicyConfig(config);
