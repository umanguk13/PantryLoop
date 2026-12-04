import { baseConfigSchema, loadConfigOrExit } from "@pantryloop/backend-common";
import { z } from "zod";

/** An empty value counts as not set, so Compose files can leave variables blank. */
const optionalUrl = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.url().optional(),
);

/** An empty value counts as not set for every optional variable. */
const emptyToUndefined = (value: unknown): unknown =>
  value === "" ? undefined : value;

const optionalString = z.preprocess(
  emptyToUndefined,
  z.string().min(1).optional(),
);

/** Optional positive integer. No default: policy values are decided in the owning spec (OD-6). */
const optionalInt = (min: number, max: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(min).max(max).optional(),
  );

const splitList = (value: string): string[] =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

/** Comma-separated origin allowlist. A wildcard is rejected (R23). */
const originList = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .transform(splitList)
    .pipe(
      z.array(
        z
          .url()
          .refine((origin) => !origin.includes("*"), "wildcard origin")
          .refine((origin) => {
            const parsed = new URL(origin);
            return (
              (parsed.pathname === "/" || parsed.pathname === "") &&
              parsed.search === "" &&
              parsed.hash === ""
            );
          }, "must be an origin without a path"),
      ),
    )
    .optional(),
);

/** Comma-separated JWT algorithm allowlist. `none` and HMAC algorithms are rejected (R4). */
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
    .transform(splitList)
    .pipe(z.array(z.enum(ALLOWED_ASYMMETRIC_ALGORITHMS)).min(1))
    .optional(),
);

/** JSON map of service name to public key (PEM or JWK string). Values never appear in errors. */
const publicKeyMap = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .transform((raw, ctx) => {
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "must be valid JSON" });
        return z.NEVER;
      }
    })
    .pipe(z.record(z.string().min(1), z.string().min(1)))
    .optional(),
);

/**
 * Environment of api-gateway. Names follow the inventory in design.md.
 * Connection URLs are optional in the skeleton and only feed readiness checks.
 * Auth, CORS, rate-limit and service-identity settings are optional at schema
 * level so the PL-000 tests and skeleton keep booting. Later PL-002 tasks that
 * need a value fail closed when it is missing. The Supabase service-role key is
 * deliberately not read by the Gateway.
 */
export const serviceConfigSchema = baseConfigSchema.extend({
  REDIS_URL: optionalUrl,

  // Downstream base URLs, one per service (route table, R1)
  ORGANIZATION_SERVICE_URL: optionalUrl,
  DONATION_SERVICE_URL: optionalUrl,
  MATCHING_SERVICE_URL: optionalUrl,
  RESERVATION_SERVICE_URL: optionalUrl,
  FULFILLMENT_SERVICE_URL: optionalUrl,
  NOTIFICATION_SERVICE_URL: optionalUrl,
  IMPACT_SERVICE_URL: optionalUrl,
  AI_INTELLIGENCE_SERVICE_URL: optionalUrl,

  // Upstream timeouts (R25). Class overrides fall back to UPSTREAM_TIMEOUT_MS.
  UPSTREAM_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60000)
    .default(5000),
  UPSTREAM_TIMEOUT_GENERAL_MS: optionalInt(100, 60000),
  UPSTREAM_TIMEOUT_SENSITIVE_MS: optionalInt(100, 60000),

  // Supabase Auth, server side only (R4, R35)
  SUPABASE_URL: optionalUrl,
  SUPABASE_ANON_KEY: optionalString,
  SUPABASE_JWKS_URL: optionalUrl,
  SUPABASE_JWT_ISSUER: optionalString,
  SUPABASE_JWT_AUDIENCE: optionalString,
  JWT_ALGORITHMS_ALLOWED: algorithmList,
  JWT_CLOCK_SKEW_SECONDS: optionalInt(0, 300),
  JWKS_CACHE_TTL_SECONDS: optionalInt(1, 86400),

  // Auth cookie (R37)
  AUTH_REFRESH_COOKIE_NAME: optionalString,
  AUTH_COOKIE_SAME_SITE: z.preprocess(
    emptyToUndefined,
    z.enum(["strict", "lax", "none"]).optional(),
  ),

  // CORS (R23, R38)
  CORS_ALLOWED_ORIGINS: originList,

  // Rate limiting per route class (R21). Values are decided in OD-6, so no defaults.
  RATE_LIMIT_GENERAL_WINDOW_SECONDS: optionalInt(1, 86400),
  RATE_LIMIT_GENERAL_MAX: optionalInt(1, 1000000),
  RATE_LIMIT_SENSITIVE_WINDOW_SECONDS: optionalInt(1, 86400),
  RATE_LIMIT_SENSITIVE_MAX: optionalInt(1, 1000000),

  // Organization context cache (R39)
  ORGANIZATION_CONTEXT_CACHE_TTL_SECONDS: optionalInt(0, 3600),

  // Service identity for internal calls (N4). Server only, never logged.
  SERVICE_IDENTITY_PRIVATE_KEY: optionalString,
  SERVICE_IDENTITY_PUBLIC_KEYS: publicKeyMap,
  INTERNAL_TOKEN_TTL_SECONDS: optionalInt(1, 3600),
});

export type ServiceConfig = z.output<typeof serviceConfigSchema>;

/** Validate the environment. Invalid configuration blocks startup. */
export const loadServiceConfig = (): ServiceConfig =>
  loadConfigOrExit(serviceConfigSchema);
