import {
  compactVerify,
  CompactSign,
  importPKCS8,
  importSPKI,
  type CryptoKey,
  type KeyObject,
} from "jose";
import {
  assertIdentityMatches,
  ServiceIdentityError,
  type ServiceIdentity,
  type ServiceIdentityRequirement,
  type ServiceIdentityVerifier,
} from "./service-identity.ts";

/** Asymmetric algorithm for service tokens. HS* and "none" are never accepted. */
export const SERVICE_TOKEN_ALG = "ES256";
export const SERVICE_TOKEN_TYP = "service+jwt";

type VerifyKey = CryptoKey | KeyObject;

/**
 * Key id used when no `keyId` is configured and when a legacy single PEM
 * string is given for a caller. New deployments set an explicit `kid`.
 */
export const DEFAULT_SERVICE_KEY_ID = "default";

/** Same pattern as `$defs/header/kid` in service-token.schema.json. */
const KID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** A caller has one key, or two during a rotation overlap (A1.D6). */
const MAX_KEYS_PER_CALLER = 2;

export interface ServiceIdentitySignerOptions {
  /** PKCS8 PEM private key (value of SERVICE_IDENTITY_PRIVATE_KEY). */
  readonly privateKeyPem: string;
  /** `kid` header value. Defaults to DEFAULT_SERVICE_KEY_ID. */
  readonly keyId?: string;
  /** Epoch milliseconds clock, injectable for tests. */
  readonly now?: () => number;
}

/**
 * Signs short-lived service tokens. Payload claims map one to one to
 * ServiceIdentity (`expiresAt` in epoch seconds).
 */
export class ServiceIdentitySigner {
  private keyPromise: Promise<VerifyKey> | undefined;
  private readonly privateKeyPem: string;
  private readonly keyId: string;
  private readonly now: () => number;

  constructor(options: ServiceIdentitySignerOptions) {
    const keyId = options.keyId ?? DEFAULT_SERVICE_KEY_ID;
    if (!KID_PATTERN.test(keyId)) {
      throw new RangeError("keyId must match ^[A-Za-z0-9._-]{1,64}$.");
    }
    this.privateKeyPem = options.privateKeyPem;
    this.keyId = keyId;
    this.now = options.now ?? Date.now;
  }

  async sign(
    identity: Omit<ServiceIdentity, "expiresAt">,
    ttlSeconds: number,
  ): Promise<string> {
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
      throw new RangeError("ttlSeconds must be a positive number.");
    }
    this.keyPromise ??= importPKCS8(this.privateKeyPem, SERVICE_TOKEN_ALG);
    const key = await this.keyPromise;
    const payload = {
      caller: identity.caller,
      audience: identity.audience,
      scopes: [...identity.scopes],
      expiresAt: Math.floor(this.now() / 1000) + Math.ceil(ttlSeconds),
    };
    return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
      .setProtectedHeader({
        alg: SERVICE_TOKEN_ALG,
        kid: this.keyId,
        typ: SERVICE_TOKEN_TYP,
      })
      .sign(key);
  }
}

export interface ServiceIdentityPublicKey {
  readonly kid: string;
  /** SPKI PEM public key. */
  readonly publicKey: string;
}

/**
 * Public keys per caller (SERVICE_IDENTITY_PUBLIC_KEYS). A list holds one or
 * two `{ kid, publicKey }` entries (two during rotation). A bare PEM string is
 * accepted as a single key with kid DEFAULT_SERVICE_KEY_ID.
 */
export type ServiceIdentityPublicKeys = Readonly<
  Record<string, string | readonly ServiceIdentityPublicKey[]>
>;

export interface JwtServiceIdentityVerifierOptions {
  readonly publicKeys: ServiceIdentityPublicKeys;
  readonly now?: () => number;
}

/**
 * Verifies signed service tokens. The key is chosen by the payload `caller`
 * and the header `kid`. Unknown caller or kid fails closed ("unknown").
 */
export class JwtServiceIdentityVerifier implements ServiceIdentityVerifier {
  /** caller to kid to SPKI PEM. Maps, so names like "__proto__" are plain keys. */
  private readonly publicKeys = new Map<string, Map<string, string>>();
  private readonly keys = new Map<string, Promise<VerifyKey>>();
  private readonly now: () => number;

  constructor(options: JwtServiceIdentityVerifierOptions) {
    for (const [caller, value] of Object.entries(options.publicKeys)) {
      const entries: readonly ServiceIdentityPublicKey[] =
        typeof value === "string"
          ? [{ kid: DEFAULT_SERVICE_KEY_ID, publicKey: value }]
          : value;
      if (entries.length < 1 || entries.length > MAX_KEYS_PER_CALLER) {
        throw new RangeError(
          `Caller "${caller}" must have one or two public keys.`,
        );
      }
      const byKid = new Map<string, string>();
      for (const entry of entries) {
        if (!KID_PATTERN.test(entry.kid) || byKid.has(entry.kid)) {
          throw new RangeError(
            `Caller "${caller}" has an invalid or duplicate kid.`,
          );
        }
        byKid.set(entry.kid, entry.publicKey);
      }
      this.publicKeys.set(caller, byKid);
    }
    this.now = options.now ?? Date.now;
  }

  async verify(
    token: string,
    requirement: ServiceIdentityRequirement,
  ): Promise<ServiceIdentity> {
    const claims = decodeUnverified(token);
    const callerKeys = this.publicKeys.get(claims.caller);
    if (!callerKeys) throw new ServiceIdentityError("unknown");
    const kid = decodeHeaderKid(token);
    const pem = callerKeys.get(kid);
    if (pem === undefined) throw new ServiceIdentityError("unknown");
    const cacheId = JSON.stringify([claims.caller, kid]);
    let keyPromise = this.keys.get(cacheId);
    if (!keyPromise) {
      keyPromise = importSPKI(pem, SERVICE_TOKEN_ALG);
      this.keys.set(cacheId, keyPromise);
    }
    let key: VerifyKey;
    try {
      key = await keyPromise;
    } catch {
      this.keys.delete(cacheId);
      throw new ServiceIdentityError("malformed");
    }
    try {
      await compactVerify(token, key, { algorithms: [SERVICE_TOKEN_ALG] });
    } catch {
      throw new ServiceIdentityError("malformed");
    }
    const identity: ServiceIdentity = {
      caller: claims.caller,
      audience: claims.audience,
      scopes: claims.scopes,
      expiresAt: claims.expiresAt * 1000,
    };
    assertIdentityMatches(identity, requirement, this.now());
    return identity;
  }
}

/**
 * Enforce the header allowlist of service-token.schema.json: exactly alg
 * (ES256), kid and typ (service+jwt). Any other parameter (jku, jwk, x5u,
 * crit, b64, ...) is rejected. Returns the kid.
 */
function decodeHeaderKid(token: string): string {
  try {
    const raw: unknown = JSON.parse(
      Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8"),
    );
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("shape");
    }
    const h = raw as Record<string, unknown>;
    const names = Object.keys(h);
    if (
      names.length !== 3 ||
      !["alg", "kid", "typ"].every((n) => Object.hasOwn(h, n)) ||
      h["alg"] !== SERVICE_TOKEN_ALG ||
      h["typ"] !== SERVICE_TOKEN_TYP ||
      typeof h["kid"] !== "string" ||
      !KID_PATTERN.test(h["kid"])
    ) {
      throw new Error("header");
    }
    return h["kid"];
  } catch {
    throw new ServiceIdentityError("malformed");
  }
}
interface Claims {
  caller: string;
  audience: string;
  scopes: string[];
  /** Epoch seconds. */
  expiresAt: number;
}

/** Read claims without trusting them; only used to choose the verification key. */
function decodeUnverified(token: string): Claims {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) {
    throw new ServiceIdentityError("malformed");
  }
  try {
    const raw: unknown = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    );
    if (typeof raw !== "object" || raw === null) throw new Error("shape");
    const c = raw as Record<string, unknown>;
    if (
      typeof c["caller"] !== "string" ||
      typeof c["audience"] !== "string" ||
      !Array.isArray(c["scopes"]) ||
      !c["scopes"].every((s): s is string => typeof s === "string") ||
      typeof c["expiresAt"] !== "number" ||
      !Number.isFinite(c["expiresAt"])
    ) {
      throw new Error("shape");
    }
    return {
      caller: c["caller"],
      audience: c["audience"],
      scopes: c["scopes"],
      expiresAt: c["expiresAt"],
    };
  } catch {
    throw new ServiceIdentityError("malformed");
  }
}
