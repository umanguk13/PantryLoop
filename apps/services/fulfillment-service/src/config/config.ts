import { createPrivateKey, createPublicKey } from "node:crypto";
import { baseConfigSchema, loadConfigOrExit } from "@pantryloop/backend-common";
import { z } from "zod";
import { toFulfillmentPolicyConfig } from "../modules/fulfillment/infrastructure/policy/policy-config.ts";

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;
const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());
const optionalHttpUrl = z.preprocess(
  emptyToUndefined,
  z.url({ protocol: /^https?$/ }).optional(),
);
const optionalText = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1).optional(),
);
const optionalInt = (min: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(min).max(Number.MAX_SAFE_INTEGER).optional(),
  );
const optionalBoolean = z.preprocess(
  emptyToUndefined,
  z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
);
const optionalList = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .transform((value) => value.split(",").map((part) => part.trim()))
    .pipe(z.array(z.string().min(1)).min(1))
    .optional(),
);
const isServiceKey = (pem: string, privateKey: boolean): boolean => {
  try {
    if (
      !pem.includes(
        privateKey
          ? "-----BEGIN PRIVATE KEY-----"
          : "-----BEGIN PUBLIC KEY-----",
      )
    )
      return false;
    const key = privateKey ? createPrivateKey(pem) : createPublicKey(pem);
    return (
      key.asymmetricKeyType === "ec" &&
      key.asymmetricKeyDetails?.namedCurve === "prime256v1"
    );
  } catch (error) {
    if (error instanceof Error) return false;
    throw error;
  }
};
const publicKey = z
  .string()
  .refine(
    (value) => isServiceKey(value, false),
    "must be an ES256 SPKI public key",
  );
const optionalPublicKeys = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .transform((value, ctx) => {
      try {
        return JSON.parse(value) as unknown;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        ctx.addIssue({ code: "custom", message: "must be valid JSON" });
        return z.NEVER;
      }
    })
    .pipe(
      z
        .record(
          z.string().min(1),
          z.union([
            publicKey,
            z
              .array(
                z
                  .object({
                    kid: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
                    publicKey,
                  })
                  .strict(),
              )
              .min(1)
              .max(2)
              .refine(
                (keys) =>
                  new Set(keys.map((key) => key.kid)).size === keys.length,
                "key ids must be unique",
              ),
          ]),
        )
        .refine((keys) => Object.keys(keys).length > 0, "must not be empty"),
    )
    .optional(),
);

/**
 * Unset technical settings preserve skeleton startup; configured values must be valid.
 * Business policy is never defaulted. Dependent operations fail closed when it is absent.
 */
export const serviceConfigSchema = baseConfigSchema
  .extend({
    FULFILLMENT_DATABASE_URL: optionalUrl,
    REDIS_URL: optionalUrl,
    RABBITMQ_URL: optionalUrl,
    SUPABASE_JWKS_URL: optionalHttpUrl,
    SUPABASE_JWT_ISSUER: optionalHttpUrl,
    SUPABASE_JWT_AUDIENCE: optionalText,
    JWT_ALGORITHMS_ALLOWED: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .transform((value) => value.split(",").map((part) => part.trim()))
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
    ),
    JWT_CLOCK_SKEW_SECONDS: optionalInt(0),
    JWKS_CACHE_TTL_SECONDS: optionalInt(1),
    JWKS_REFRESH_MIN_INTERVAL_SECONDS: optionalInt(1),
    JWKS_FETCH_TIMEOUT_MS: optionalInt(1),
    SERVICE_IDENTITY_PUBLIC_KEYS: optionalPublicKeys,
    SERVICE_IDENTITY_PRIVATE_KEY: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine(
          (value) => isServiceKey(value, true),
          "must be an ES256 PKCS8 private key",
        )
        .optional(),
    ),
    INTERNAL_TOKEN_TTL_SECONDS: optionalInt(1),
    DONATION_SERVICE_URL: optionalHttpUrl,
    ORGANIZATION_SERVICE_URL: optionalHttpUrl,
    RESERVATION_SERVICE_URL: optionalHttpUrl,
    FULFILLMENT_DONATION_TOKEN_AUDIENCE: optionalText,
    FULFILLMENT_ORGANIZATION_TOKEN_AUDIENCE: optionalText,
    FULFILLMENT_RESERVATION_TOKEN_AUDIENCE: optionalText,
    OTP_HASH_SECRET: z.preprocess(
      emptyToUndefined,
      z.string().min(32).optional(),
    ),
    SUPABASE_URL: optionalHttpUrl,
    SUPABASE_SERVICE_ROLE_KEY: optionalText,
    STORAGE_BUCKET_FULFILLMENT_EVIDENCE: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
        .optional(),
    ),
    FULFILLMENT_LIST_DEFAULT_LIMIT: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(1000).default(20),
    ),
    FULFILLMENT_LIST_MAX_LIMIT: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(1000).default(100),
    ),
    RATE_LIMIT_SENSITIVE_WINDOW_SECONDS: optionalInt(1),
    RATE_LIMIT_SENSITIVE_MAX: optionalInt(1),
    OTP_FORMAT: z.preprocess(
      emptyToUndefined,
      z.literal("NUMERIC_6").optional(),
    ),
    OTP_TTL_SECONDS: optionalInt(1),
    OTP_MAX_ATTEMPTS: optionalInt(1),
    FULFILLMENT_LOCATION_GRANT_TTL_SECONDS: optionalInt(1),
    FULFILLMENT_DELIVERY_SELF_ASSIGNMENT_ENABLED: optionalBoolean,
    FULFILLMENT_EVIDENCE_MAX_BYTES: optionalInt(1),
    FULFILLMENT_EVIDENCE_ALLOWED_CONTENT_TYPES: optionalList,
    STORAGE_SIGNED_URL_TTL_SECONDS: optionalInt(1),
    FULFILLMENT_MATERIAL_DISCREPANCY_THRESHOLD: z.preprocess(
      emptyToUndefined,
      z.coerce.number().finite().min(0).optional(),
    ),
  })
  .refine(
    (config) =>
      config.FULFILLMENT_LIST_DEFAULT_LIMIT <=
      config.FULFILLMENT_LIST_MAX_LIMIT,
    {
      path: ["FULFILLMENT_LIST_DEFAULT_LIMIT"],
      message: "must not exceed FULFILLMENT_LIST_MAX_LIMIT",
    },
  );

export type ServiceConfig = z.output<typeof serviceConfigSchema>;

/** Validate the environment. Invalid configuration blocks startup. */
export const loadServiceConfig = (): ServiceConfig =>
  loadConfigOrExit(serviceConfigSchema);

export const policyFromConfig = (config: ServiceConfig) =>
  toFulfillmentPolicyConfig(config);
