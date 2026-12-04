import { createPrivateKey, createPublicKey } from "node:crypto";
import type { ServiceConfig } from "./config.ts";

/**
 * Startup secret validation (R62, S6, Amendment A1 design A1.D8).
 *
 * A finding carries only the variable name and a reason class. It never carries
 * the supplied value, a parser message or a key fragment, because those can leak
 * secret material into logs.
 */
export type SecretReason = "missing" | "unparsable" | "wrong_algorithm";

export interface SecretFinding {
  readonly variable: string;
  readonly reason: SecretReason;
}

/** Variables the Gateway cannot work without in production. */
const REQUIRED_IN_PRODUCTION = [
  "SUPABASE_URL",
  "SUPABASE_ANON_KEY",
  "SUPABASE_JWKS_URL",
  "SUPABASE_JWT_ISSUER",
  "SUPABASE_JWT_AUDIENCE",
  "JWT_ALGORITHMS_ALLOWED",
  "JWKS_CACHE_TTL_SECONDS",
  "SERVICE_IDENTITY_PRIVATE_KEY",
] as const satisfies readonly (keyof ServiceConfig)[];

/** Service tokens are ES256 (SERVICE_TOKEN_ALG), so keys must be EC P-256. */
const isEs256Key = (key: {
  asymmetricKeyType?: string;
  asymmetricKeyDetails?: { namedCurve?: string };
}): boolean =>
  key.asymmetricKeyType === "ec" &&
  key.asymmetricKeyDetails?.namedCurve === "prime256v1";

function checkPrivateKey(pem: string): SecretReason | undefined {
  try {
    return isEs256Key(createPrivateKey(pem)) ? undefined : "wrong_algorithm";
  } catch {
    return "unparsable";
  }
}

function checkPublicKey(pem: string): SecretReason | undefined {
  try {
    return isEs256Key(createPublicKey(pem)) ? undefined : "wrong_algorithm";
  } catch {
    return "unparsable";
  }
}

/** Public key PEMs of a `SERVICE_IDENTITY_PUBLIC_KEYS` map, in one flat list. */
function publicKeyPems(
  map: NonNullable<ServiceConfig["SERVICE_IDENTITY_PUBLIC_KEYS"]>,
): string[] {
  return Object.values(map).flatMap((entry) =>
    typeof entry === "string" ? [entry] : entry.map((item) => item.publicKey),
  );
}

/** Returns every problem found. An empty list means the secrets are usable. */
export function validateSecrets(config: ServiceConfig): SecretFinding[] {
  const findings: SecretFinding[] = [];

  if (config.NODE_ENV === "production") {
    for (const variable of REQUIRED_IN_PRODUCTION) {
      if (config[variable] === undefined) {
        findings.push({ variable, reason: "missing" });
      }
    }
  }

  if (config.SERVICE_IDENTITY_PRIVATE_KEY !== undefined) {
    const reason = checkPrivateKey(config.SERVICE_IDENTITY_PRIVATE_KEY);
    if (reason !== undefined) {
      findings.push({ variable: "SERVICE_IDENTITY_PRIVATE_KEY", reason });
    }
  }

  if (config.SERVICE_IDENTITY_PUBLIC_KEYS !== undefined) {
    const worst = publicKeyPems(config.SERVICE_IDENTITY_PUBLIC_KEYS)
      .map(checkPublicKey)
      .find((reason) => reason !== undefined);
    if (worst !== undefined) {
      findings.push({
        variable: "SERVICE_IDENTITY_PUBLIC_KEYS",
        reason: worst,
      });
    }
  }

  return findings;
}

export interface SecretStartupOptions {
  readonly exit?: (code: number) => never;
  readonly write?: (line: string) => void;
}

/**
 * Blocks startup with exit code 1 when a secret is missing or unusable. Writes
 * one JSON line that lists variable names and reason classes only.
 */
export function assertSecretsOrExit(
  config: ServiceConfig,
  options: SecretStartupOptions = {},
): void {
  const findings = validateSecrets(config);
  if (findings.length === 0) return;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const write =
    options.write ?? ((line: string) => process.stderr.write(`${line}\n`));
  write(
    JSON.stringify({
      level: "error",
      time: new Date().toISOString(),
      msg: "Invalid secrets, refusing to start",
      issues: findings.map((f) => `${f.variable}: ${f.reason}`),
    }),
  );
  exit(1);
}
