import { baseConfigSchema, loadConfigOrExit } from "@pantryloop/backend-common";
import { z } from "zod";
import { toNotificationPolicyConfig } from "../modules/notification/infrastructure/policy/policy-config.ts";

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

const defaultChannels = z.preprocess(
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
      z.partialRecord(
        z.enum(["RESERVATIONS", "VERIFICATION", "FULFILLMENT", "SYSTEM"]),
        z.boolean(),
      ),
    )
    .optional(),
);

/**
 * Environment of notification-service. Names follow the inventory in design.md.
 * Unset policy and integration settings remain absent; invalid supplied values
 * refuse startup. Missing authentication or membership settings fail closed;
 * messaging is not wired yet.
 */
export const serviceConfigSchema = baseConfigSchema
  .extend({
    NOTIFICATION_DATABASE_URL: optionalUrl,
    REDIS_URL: optionalUrl,
    RABBITMQ_URL: optionalUrl,
    SUPABASE_JWKS_URL: optionalUrl,
    SUPABASE_JWT_ISSUER: optionalText,
    SUPABASE_JWT_AUDIENCE: optionalText,
    JWT_ALGORITHMS_ALLOWED: algorithmList,
    JWT_CLOCK_SKEW_SECONDS: optionalInt(0, 300),
    JWKS_CACHE_TTL_SECONDS: optionalInt(1, 86400),
    JWKS_REFRESH_MIN_INTERVAL_SECONDS: optionalInt(1, 86400),
    JWKS_FETCH_TIMEOUT_MS: optionalInt(100, 60000),
    ORGANIZATION_SERVICE_URL: optionalUrl,
    SERVICE_IDENTITY_PRIVATE_KEY: optionalText,
    INTERNAL_TOKEN_TTL_SECONDS: optionalInt(1, 3600),
    RATE_LIMIT_SENSITIVE_MAX: optionalInt(1, Number.MAX_SAFE_INTEGER),
    RATE_LIMIT_SENSITIVE_WINDOW_SECONDS: optionalInt(
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    NOTIFICATION_LIST_DEFAULT_LIMIT: engineeringInt(20, 1000),
    NOTIFICATION_LIST_MAX_LIMIT: engineeringInt(100, 1000),
    CONSUMER_MAX_RETRIES: optionalInt(0, 100),
    CONSUMER_BACKOFF_MS: optionalInt(1, 86_400_000),
    NOTIFICATION_DEFAULT_CHANNEL_ENABLED: defaultChannels,
    NOTIFICATION_FALLBACK_LOCALE: optionalText,
  })
  .refine(
    (config) =>
      config.NOTIFICATION_LIST_DEFAULT_LIMIT <=
      config.NOTIFICATION_LIST_MAX_LIMIT,
    {
      path: ["NOTIFICATION_LIST_DEFAULT_LIMIT"],
      message: "must not exceed NOTIFICATION_LIST_MAX_LIMIT",
    },
  );

export type ServiceConfig = z.output<typeof serviceConfigSchema>;

/** Validate the environment. Invalid configuration blocks startup. */
export const loadServiceConfig = (): ServiceConfig =>
  loadConfigOrExit(serviceConfigSchema);

export const policyFromConfig = (config: ServiceConfig) =>
  toNotificationPolicyConfig(config);
