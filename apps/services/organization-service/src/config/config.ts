import { baseConfigSchema, loadConfigOrExit } from "@pantryloop/backend-common";
import { z } from "zod";

/** An empty value counts as not set, so Compose files can leave variables blank. */
const emptyToUndefined = (value: unknown): unknown =>
  value === "" ? undefined : value;

const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());

const optionalString = z.preprocess(
  emptyToUndefined,
  z.string().min(1).optional(),
);

/** Optional integer in a range. No default: policy values are decided by the Product Owner (A-08). */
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

/** Parse a JSON string, reporting only that it is malformed (never the value). */
const jsonString = z.string().transform((raw, ctx) => {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    ctx.addIssue({ code: "custom", message: "must be valid JSON" });
    return z.NEVER;
  }
});

/**
 * JSON map of service name to a list of `{ kid, publicKey }` (one or two
 * entries), or to a single PEM string (kid "default"). Same shape as the
 * Gateway. Values never appear in errors.
 */
const publicKeyMap = z.preprocess(
  emptyToUndefined,
  jsonString
    .pipe(
      z.record(
        z.string().min(1),
        z.union([
          z.string().min(1),
          z
            .array(
              z.object({
                kid: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
                publicKey: z.string().min(1),
              }),
            )
            .min(1)
            .max(2),
        ]),
      ),
    )
    .optional(),
);

/** Comma-separated list of MIME types (policy OD-01). */
const contentTypeList = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .transform(splitList)
    .pipe(z.array(z.string().regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i)).min(1))
    .optional(),
);

/** JSON map of organization type to a list of document type codes (policy OD-01). */
const documentRequirements = z.preprocess(
  emptyToUndefined,
  jsonString
    .pipe(
      z.partialRecord(
        z.enum(["DONOR", "NGO", "DELIVERY_PARTNER"]),
        z.array(z.string().min(1)),
      ),
    )
    .optional(),
);

/** JSON map of consent type to policy version (policy OD-11). */
const consentVersions = z.preprocess(
  emptyToUndefined,
  jsonString.pipe(z.record(z.string().min(1), z.string().min(1))).optional(),
);

/**
 * Environment of organization-service. Names follow the inventory in design.md.
 *
 * Technical settings (URLs, keys, bucket, pagination bounds) are validated here
 * and an invalid value blocks startup (NFR-010). They are optional at schema
 * level so the skeleton keeps booting; the code paths that need one fail closed
 * when it is missing. Policy settings (the `ORG_*` variables and
 * STORAGE_SIGNED_URL_TTL_SECONDS) have NO defaults: unset means
 * POLICY_NOT_CONFIGURED at the point of use, never a guessed value (A-08).
 */
export const serviceConfigSchema = baseConfigSchema
  .extend({
    ORGANIZATION_DATABASE_URL: optionalUrl,
    REDIS_URL: optionalUrl,
    RABBITMQ_URL: optionalUrl,

    // User-token verification, same three variables as the Gateway (SEC-008)
    SUPABASE_JWKS_URL: optionalUrl,
    SUPABASE_JWT_ISSUER: optionalString,
    SUPABASE_JWT_AUDIENCE: optionalString,
    // Same names and semantics as the Gateway. Unset means token verification fails closed (503).
    JWT_ALGORITHMS_ALLOWED: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .transform(splitList)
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
    JWT_CLOCK_SKEW_SECONDS: optionalInt(0, 300),
    JWKS_CACHE_TTL_SECONDS: optionalInt(1, 86400),
    JWKS_REFRESH_MIN_INTERVAL_SECONDS: optionalInt(1, 86400),
    JWKS_FETCH_TIMEOUT_MS: optionalInt(100, 60000),

    // Service identity: public keys of calling services. Server only, never logged.
    SERVICE_IDENTITY_PUBLIC_KEYS: publicKeyMap,

    // Supabase Storage for verification documents (FR-073)
    SUPABASE_URL: optionalUrl,
    SUPABASE_SERVICE_ROLE_KEY: optionalString,
    STORAGE_BUCKET_VERIFICATION_DOCUMENTS: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^[a-z0-9][a-z0-9._-]{2,62}$/, "invalid bucket name")
        .optional(),
    ),

    // Keyed hash of invitation codes (FR-045, name proposed in design.md)
    INVITATION_CODE_HASH_SECRET: z.preprocess(
      emptyToUndefined,
      z.string().min(32, "must be at least 32 characters").optional(),
    ),

    // List pagination bounds: engineering values, the only ones with defaults (A-08)
    ORG_LIST_DEFAULT_LIMIT: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(1000).default(20),
    ),
    ORG_LIST_MAX_LIMIT: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1).max(1000).default(100),
    ),

    // Policy settings. No defaults anywhere (OD-01, OD-03, OD-08, OD-10, OD-11, OD-12).
    ORG_PUBLIC_COORDINATE_PRECISION_METERS: optionalInt(1, 100000),
    ORG_INVITATION_LIFETIME_SECONDS: optionalInt(1, 31536000),
    ORG_INVITATION_FAILED_ATTEMPT_LIMIT: optionalInt(1, 1000),
    ORG_SERVICE_AREA_MAX_RADIUS_METERS: optionalInt(1, 20000000),
    ORG_SERVICE_AREA_MAX_VERTICES: optionalInt(3, 10000),
    ORG_SERVICE_AREA_MAX_PER_ORGANIZATION: optionalInt(1, 1000),
    ORG_VERIFICATION_DOCUMENT_REQUIREMENTS: documentRequirements,
    ORG_VERIFICATION_ALLOWED_CONTENT_TYPES: contentTypeList,
    ORG_VERIFICATION_MAX_DOCUMENT_BYTES: optionalInt(1, 1073741824),
    ORG_CONSENT_POLICY_VERSIONS: consentVersions,
    STORAGE_SIGNED_URL_TTL_SECONDS: optionalInt(1, 86400),
  })
  .refine(
    (config) => config.ORG_LIST_DEFAULT_LIMIT <= config.ORG_LIST_MAX_LIMIT,
    {
      path: ["ORG_LIST_DEFAULT_LIMIT"],
      message: "must not exceed ORG_LIST_MAX_LIMIT",
    },
  );

export type ServiceConfig = z.output<typeof serviceConfigSchema>;

/** Validate the environment. Invalid configuration blocks startup. */
export const loadServiceConfig = (): ServiceConfig =>
  loadConfigOrExit(serviceConfigSchema);
