import { baseConfigSchema, loadConfigOrExit } from "@pantryloop/backend-common";
import { z } from "zod";
import { toImpactPolicyConfig } from "../modules/impact/infrastructure/policy/policy-config.ts";

/** An empty value counts as not set, so Compose files can leave variables blank. */
const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;
const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());
const optionalText = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1).optional(),
);
const optionalInt = (min: number, max: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(min).max(max).optional(),
  );
const engineeringInt = (fallback: number, max: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(max).default(fallback),
  );

const algorithmList = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .transform((value) => value.split(",").map((item) => item.trim()))
    .pipe(
      z
        .array(
          z.enum([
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
          ]),
        )
        .min(1),
    )
    .optional(),
);

/**
 * Environment of impact-service. Names follow the inventory in design.md.
 * Technical values refuse startup when invalid (NFR-006). Policy values
 * (report-range limits, OD-06) stay absent when unset: no code default.
 */
export const serviceConfigSchema = baseConfigSchema
  .extend({
    IMPACT_DATABASE_URL: optionalUrl,
    REDIS_URL: optionalUrl,
    RABBITMQ_URL: optionalUrl,
    SUPABASE_JWKS_URL: optionalUrl,
    SUPABASE_JWT_ISSUER: optionalText,
    SUPABASE_JWT_AUDIENCE: optionalText,
    JWT_ALGORITHMS_ALLOWED: algorithmList,
    JWT_CLOCK_SKEW_SECONDS: optionalInt(0, 300),
    JWKS_CACHE_TTL_SECONDS: optionalInt(1, 86400),
    ORGANIZATION_SERVICE_URL: optionalUrl,
    SERVICE_IDENTITY_PRIVATE_KEY: optionalText,
    INTERNAL_TOKEN_TTL_SECONDS: optionalInt(1, 3600),
    IMPACT_LIST_DEFAULT_LIMIT: engineeringInt(20, 1000),
    IMPACT_LIST_MAX_LIMIT: engineeringInt(100, 1000),
    // Engineering messaging values matching the PL-000 topology declaration.
    IMPACT_EVENTS_QUEUE: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1).default("impact.events"),
    ),
    IMPACT_EVENTS_EXCHANGE: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1).default("pantryloop.events"),
    ),
    CONSUMER_MAX_RETRIES: optionalInt(1, 100),
    CONSUMER_BACKOFF_MS: optionalInt(1, 86_400_000),
    // OD-06 policy values: optional with no default anywhere in code.
    IMPACT_MAX_REPORT_RANGE_DAYS: optionalInt(1, 3660),
    IMPACT_DEFAULT_REPORT_RANGE_DAYS: optionalInt(1, 3660),
  })
  .refine(
    (config) =>
      config.IMPACT_LIST_DEFAULT_LIMIT <= config.IMPACT_LIST_MAX_LIMIT,
    {
      path: ["IMPACT_LIST_DEFAULT_LIMIT"],
      message: "must not exceed IMPACT_LIST_MAX_LIMIT",
    },
  )
  .refine(
    (config) =>
      config.IMPACT_DEFAULT_REPORT_RANGE_DAYS === undefined ||
      config.IMPACT_MAX_REPORT_RANGE_DAYS === undefined ||
      config.IMPACT_DEFAULT_REPORT_RANGE_DAYS <=
        config.IMPACT_MAX_REPORT_RANGE_DAYS,
    {
      path: ["IMPACT_DEFAULT_REPORT_RANGE_DAYS"],
      message: "must not exceed IMPACT_MAX_REPORT_RANGE_DAYS",
    },
  );

export type ServiceConfig = z.output<typeof serviceConfigSchema>;

/** Validate the environment. Invalid configuration blocks startup. */
export const loadServiceConfig = (): ServiceConfig =>
  loadConfigOrExit(serviceConfigSchema);

export const policyFromConfig = (config: ServiceConfig) =>
  toImpactPolicyConfig(config);
