import { z } from "zod";

/**
 * Product Owner policy values of PL-004 (design.md, "Policy configuration").
 * Every field is optional on purpose: an unset value is a real state that the
 * use cases turn into 503 POLICY_NOT_CONFIGURED. No policy field has a default
 * anywhere in code (OD-01 to OD-07). Only the three engineering values at the
 * end may carry defaults (A-10), and those defaults live in config.ts.
 */
export interface DonationPolicyConfig {
  readonly categoryCatalog?: ReadonlySet<string>; // OD-01
  readonly unitCatalog?: ReadonlySet<string>; // OD-02
  readonly foodConditionCatalog?: ReadonlySet<string>; // OD-03
  readonly allergenCatalog?: ReadonlySet<string>; // OD-03
  readonly storageCatalog?: ReadonlySet<string>; // OD-03
  readonly handlingCatalog?: ReadonlySet<string>; // OD-03
  readonly publicCoordinatePrecisionMeters?: number; // OD-04
  readonly declarationPolicyVersion?: string; // OD-05
  readonly imageAllowedContentTypes?: readonly string[]; // OD-06
  readonly imageMaxBytes?: number; // OD-06
  readonly imageMaxCountPerDonation?: number; // OD-06
  readonly imageSignedUrlTtlSeconds?: number; // OD-07
  readonly listDefaultLimit?: number; // engineering value, A-10
  readonly listMaxLimit?: number; // engineering value, A-10
  readonly expirationSweepIntervalSeconds?: number; // engineering value, A-10
}

/** Environment variables that carry Product Owner policy values. They must stay empty in `.env.example`. */
export const DONATION_POLICY_ENV_VARS = [
  "DONATION_CATEGORY_CATALOG",
  "DONATION_UNIT_CATALOG",
  "DONATION_FOOD_CONDITION_CATALOG",
  "DONATION_ALLERGEN_CATALOG",
  "DONATION_STORAGE_CATALOG",
  "DONATION_HANDLING_CATALOG",
  "DONATION_PUBLIC_COORDINATE_PRECISION_METERS",
  "DONATION_DECLARATION_POLICY_VERSION",
  "DONATION_IMAGE_ALLOWED_CONTENT_TYPES",
  "DONATION_IMAGE_MAX_BYTES",
  "DONATION_IMAGE_MAX_COUNT_PER_DONATION",
  "DONATION_IMAGE_SIGNED_URL_TTL_SECONDS",
] as const;

/** An empty value means "not decided yet" and is read as unset. */
const unset = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const csv = z.preprocess(
  unset,
  z
    .string()
    .transform((value) =>
      value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    )
    .refine((items) => items.length > 0, "must list at least one value")
    .optional(),
);

const positiveInt = z.preprocess(
  unset,
  z.coerce.number().int().positive().optional(),
);

const text = z.preprocess(unset, z.string().trim().min(1).optional());

/** Raw policy variables. Invalid supplied values fail startup. Unset values pass. */
export const donationPolicyEnvShape = {
  DONATION_CATEGORY_CATALOG: csv,
  DONATION_UNIT_CATALOG: csv,
  DONATION_FOOD_CONDITION_CATALOG: csv,
  DONATION_ALLERGEN_CATALOG: csv,
  DONATION_STORAGE_CATALOG: csv,
  DONATION_HANDLING_CATALOG: csv,
  DONATION_PUBLIC_COORDINATE_PRECISION_METERS: positiveInt,
  DONATION_DECLARATION_POLICY_VERSION: text,
  DONATION_IMAGE_ALLOWED_CONTENT_TYPES: csv,
  DONATION_IMAGE_MAX_BYTES: positiveInt,
  DONATION_IMAGE_MAX_COUNT_PER_DONATION: positiveInt,
  DONATION_IMAGE_SIGNED_URL_TTL_SECONDS: positiveInt,
} as const;

/** Engineering values of the validated service configuration (A-10). */
export interface DonationEngineeringSettings {
  readonly DONATION_LIST_DEFAULT_LIMIT: number;
  readonly DONATION_LIST_MAX_LIMIT: number;
  readonly DONATION_EXPIRATION_SWEEP_INTERVAL_SECONDS: number;
}

type PolicyEnv = {
  readonly [K in keyof typeof donationPolicyEnvShape]?: z.output<
    (typeof donationPolicyEnvShape)[K]
  >;
};

const catalog = (items: readonly string[] | undefined) =>
  items === undefined ? undefined : new Set(items);

/** Build the policy view from validated configuration. Unset variables stay undefined. */
export function toDonationPolicyConfig(
  config: PolicyEnv & DonationEngineeringSettings,
): DonationPolicyConfig {
  const result: {
    -readonly [K in keyof DonationPolicyConfig]: DonationPolicyConfig[K];
  } = {
    listDefaultLimit: config.DONATION_LIST_DEFAULT_LIMIT,
    listMaxLimit: config.DONATION_LIST_MAX_LIMIT,
    expirationSweepIntervalSeconds:
      config.DONATION_EXPIRATION_SWEEP_INTERVAL_SECONDS,
  };
  const set = <K extends keyof DonationPolicyConfig>(
    key: K,
    value: DonationPolicyConfig[K],
  ): void => {
    if (value !== undefined) result[key] = value;
  };
  set("categoryCatalog", catalog(config.DONATION_CATEGORY_CATALOG));
  set("unitCatalog", catalog(config.DONATION_UNIT_CATALOG));
  set("foodConditionCatalog", catalog(config.DONATION_FOOD_CONDITION_CATALOG));
  set("allergenCatalog", catalog(config.DONATION_ALLERGEN_CATALOG));
  set("storageCatalog", catalog(config.DONATION_STORAGE_CATALOG));
  set("handlingCatalog", catalog(config.DONATION_HANDLING_CATALOG));
  set(
    "publicCoordinatePrecisionMeters",
    config.DONATION_PUBLIC_COORDINATE_PRECISION_METERS,
  );
  set("declarationPolicyVersion", config.DONATION_DECLARATION_POLICY_VERSION);
  set("imageAllowedContentTypes", config.DONATION_IMAGE_ALLOWED_CONTENT_TYPES);
  set("imageMaxBytes", config.DONATION_IMAGE_MAX_BYTES);
  set("imageMaxCountPerDonation", config.DONATION_IMAGE_MAX_COUNT_PER_DONATION);
  set("imageSignedUrlTtlSeconds", config.DONATION_IMAGE_SIGNED_URL_TTL_SECONDS);
  return result;
}
