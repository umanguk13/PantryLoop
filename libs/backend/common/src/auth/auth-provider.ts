/**
 * AuthProvider port, JWKS-backed verifier and in-process test provider
 * (PL-002 task 2.2, R4, R5, R8, R9, R32; design A1.D7).
 *
 * `JwksAuthProvider` verifies a Supabase access token: signature, issuer, audience,
 * expiry, not-before, algorithm allowlist and clock skew. After that it requires a
 * non-empty `sub` and `role === "authenticated"`, so Supabase anon and service-role
 * JWTs (same signer, other roles) are refused. Key references carried in the token
 * header (`jku`, `x5u`, `jwk`) are never read: keys come only from the configured
 * JWKS URL, through `jwks-cache.ts`.
 *
 * Outcomes:
 * - `VerifiedIdentity` on success.
 * - `{ reason: "expired" }` only when the token is otherwise valid (jose checks the
 *   signature before the claims) and its `exp` has passed.
 * - `{ reason: "invalid" }` for every other token problem (R9: one uniform outcome).
 * - The promise rejects with `AuthProviderUnavailableError` when the JWKS endpoint
 *   cannot be reached and no usable cached key exists. That is a provider problem,
 *   not a token problem, so the caller maps it to AUTH_PROVIDER_UNAVAILABLE.
 */
import {
  SignJWT,
  decodeProtectedHeader,
  errors as joseErrors,
  exportJWK,
  generateKeyPair,
  jwtVerify,
} from "jose";
import type { CryptoKey, JWK, JWTPayload } from "jose";
import { z } from "zod";
import { createJwksCache } from "./jwks-cache.ts";
import type { JwksCache, JwksFetchEvent } from "./jwks-cache.ts";

export interface VerifiedIdentity {
  readonly userId: string;
  readonly provider: "supabase";
  /** Raw claims, for forward compatibility only. Do not log. */
  readonly claims: Readonly<Record<string, unknown>>;
  /** Token expiry in epoch seconds (the `exp` claim). */
  readonly expiresAt: number;
}

export type AuthFailure =
  { readonly reason: "expired" } | { readonly reason: "invalid" };

export interface AuthProvider {
  verifyAccessToken(token: string): Promise<VerifiedIdentity | AuthFailure>;
}

export function isAuthFailure(
  result: VerifiedIdentity | AuthFailure,
): result is AuthFailure {
  return "reason" in result;
}

/** Raised when the key source is unreachable or returns an unusable response. */
export class AuthProviderUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super("Authentication provider is unavailable.", options);
    this.name = "AuthProviderUnavailableError";
  }
}

export type JwksDocumentLoader = () => Promise<{ readonly keys: JWK[] }>;

export interface JwksAuthProviderOptions {
  readonly jwksUrl: string;
  readonly issuer: string;
  readonly audience: string;
  /** Asymmetric JOSE algorithm names, e.g. ["RS256", "ES256"]. */
  readonly algorithms: readonly string[];
  readonly clockSkewSeconds: number;
  readonly cacheTtlSeconds: number;
  readonly minRefreshIntervalSeconds?: number;
  readonly fetchTimeoutMs?: number;
  /** Defaults to `process.env.NODE_ENV`. Plain http is allowed only for development and test. */
  readonly nodeEnv?: string;
  /** Replaces the HTTP fetch of `jwksUrl`. Used by `TestAuthProvider`. */
  readonly loadJwks?: JwksDocumentLoader;
  /** Clock in epoch milliseconds. Injectable for tests. */
  readonly now?: () => number;
  readonly onFetch?: (event: JwksFetchEvent) => void;
}

const DEFAULT_FETCH_TIMEOUT_MS = 5000;

const jwksDocumentSchema = z.object({
  keys: z.array(z.record(z.string(), z.unknown())),
});

function assertAlgorithmAllowlist(algorithms: readonly string[]): void {
  if (algorithms.length === 0) {
    throw new RangeError("At least one JWT algorithm must be allowed.");
  }
  for (const alg of algorithms) {
    if (alg.toLowerCase() === "none" || alg.toUpperCase().startsWith("HS")) {
      throw new RangeError(
        `Algorithm ${alg} is not allowed. Only asymmetric algorithms may be configured.`,
      );
    }
  }
}

function createHttpLoader(
  url: string,
  timeoutMs: number,
  nodeEnv: string | undefined,
): JwksDocumentLoader {
  const parsed = new URL(url);
  const plainHttpAllowed = nodeEnv === "development" || nodeEnv === "test";
  if (
    parsed.protocol !== "https:" &&
    !(plainHttpAllowed && parsed.protocol === "http:")
  ) {
    throw new RangeError("The JWKS URL must use https.");
  }
  return async () => {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/json" },
      redirect: "error",
    });
    if (!response.ok) {
      throw new Error(`JWKS endpoint answered ${response.status}.`);
    }
    return jwksDocumentSchema.parse(await response.json()) as {
      keys: JWK[];
    };
  };
}

export class JwksAuthProvider implements AuthProvider {
  readonly #options: JwksAuthProviderOptions;
  readonly #cache: JwksCache<JWK>;
  readonly #now: () => number;

  constructor(options: JwksAuthProviderOptions) {
    assertAlgorithmAllowlist(options.algorithms);
    if (
      options.clockSkewSeconds < 0 ||
      !Number.isFinite(options.clockSkewSeconds)
    ) {
      throw new RangeError("clockSkewSeconds must be zero or positive");
    }
    this.#options = options;
    this.#now = options.now ?? Date.now;
    const load =
      options.loadJwks ??
      createHttpLoader(
        options.jwksUrl,
        options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
        options.nodeEnv ?? process.env["NODE_ENV"],
      );
    this.#cache = createJwksCache<JWK>({
      ttlSeconds: options.cacheTtlSeconds,
      ...(options.minRefreshIntervalSeconds !== undefined && {
        minRefreshIntervalSeconds: options.minRefreshIntervalSeconds,
      }),
      now: this.#now,
      ...(options.onFetch !== undefined && { onFetch: options.onFetch }),
      fetchKeys: async () => {
        const document = await load();
        const entries: { kid: string; key: JWK }[] = [];
        for (const key of document.keys) {
          // Symmetric and encryption-only keys can never verify a user token.
          if (typeof key.kid !== "string" || key.kid === "") continue;
          if (key.kty === "oct" || key.use === "enc") continue;
          entries.push({ kid: key.kid, key });
        }
        return entries;
      },
    });
  }

  /** The key cache. Readiness checks use it to report JWKS health. */
  get keyCache(): JwksCache<JWK> {
    return this.#cache;
  }

  async verifyAccessToken(
    token: string,
  ): Promise<VerifiedIdentity | AuthFailure> {
    const invalid: AuthFailure = { reason: "invalid" };
    const { algorithms } = this.#options;

    // Allowlist and kid are checked on the unverified header before any key lookup,
    // so tokens that cannot succeed never cause a JWKS fetch. Only `alg` and `kid`
    // are read. `jku`, `x5u` and `jwk` are ignored.
    let alg: string | undefined;
    let kid: string | undefined;
    try {
      const header = decodeProtectedHeader(token);
      alg = header.alg;
      kid = header.kid;
    } catch {
      return invalid;
    }
    if (alg === undefined || !algorithms.includes(alg)) return invalid;
    if (typeof kid !== "string" || kid === "") return invalid;

    let providerError: unknown;
    let payload: JWTPayload;
    try {
      const result = await jwtVerify(
        token,
        async () => {
          let jwk: JWK | undefined;
          try {
            jwk = await this.#cache.getKey(kid);
          } catch (error) {
            providerError = error;
            throw error;
          }
          if (jwk === undefined) throw new Error("Unknown signing key.");
          if (jwk.alg !== undefined && jwk.alg !== alg) {
            throw new Error("Signing key algorithm mismatch.");
          }
          return jwk;
        },
        {
          algorithms: [...algorithms],
          issuer: this.#options.issuer,
          audience: this.#options.audience,
          clockTolerance: this.#options.clockSkewSeconds,
          currentDate: new Date(this.#now()),
          requiredClaims: ["exp"],
        },
      );
      payload = result.payload;
    } catch (error) {
      if (providerError !== undefined) {
        throw new AuthProviderUnavailableError({ cause: providerError });
      }
      if (error instanceof joseErrors.JWTExpired) return { reason: "expired" };
      return invalid;
    }

    const sub = payload.sub;
    if (typeof sub !== "string" || sub === "") return invalid;
    if (payload["role"] !== "authenticated") return invalid;
    const exp = payload.exp;
    if (typeof exp !== "number") return invalid;

    return {
      userId: sub,
      provider: "supabase",
      claims: { ...payload },
      expiresAt: exp,
    };
  }
}

// ---------------------------------------------------------------------------
// Test provider
// ---------------------------------------------------------------------------

export const TEST_ISSUER = "https://auth.test.invalid/auth/v1";
export const TEST_AUDIENCE = "authenticated";

export interface IssueTestTokenOptions {
  /** Subject. `null` omits the claim. Defaults to a fixed test user id. */
  readonly sub?: string | null;
  /** Role claim. `null` omits it. Defaults to `authenticated`. */
  readonly role?: string | null;
  readonly issuer?: string;
  readonly audience?: string;
  /** Epoch seconds. Defaults to now + 3600. */
  readonly expiresAt?: number;
  /** Epoch seconds. Defaults to now. */
  readonly issuedAt?: number;
  /** Epoch seconds. Omitted by default. */
  readonly notBefore?: number;
  /** Key id placed in the header. Defaults to the current signing key id. */
  readonly kid?: string;
  /** Sign with a throwaway key that is not published in the JWKS. */
  readonly signWithUnpublishedKey?: boolean;
  /** Extra claims merged last. */
  readonly claims?: Record<string, unknown>;
}

export interface TestAuthProviderOptions {
  readonly issuer?: string;
  readonly audience?: string;
  readonly clockSkewSeconds?: number;
  readonly cacheTtlSeconds?: number;
  readonly minRefreshIntervalSeconds?: number;
  readonly now?: () => number;
}

interface TestKey {
  readonly kid: string;
  readonly privateKey: CryptoKey;
  readonly publicJwk: JWK;
}

const TEST_ALG = "ES256";
const TEST_USER_ID = "00000000-0000-4000-8000-000000000001";

async function createTestKey(kid: string): Promise<TestKey> {
  const { privateKey, publicKey } = await generateKeyPair(TEST_ALG, {
    extractable: true,
  });
  const publicJwk = await exportJWK(publicKey);
  return {
    kid,
    privateKey,
    publicJwk: { ...publicJwk, kid, alg: TEST_ALG, use: "sig" },
  };
}

/**
 * In-process `AuthProvider` for tests. It owns a freshly generated ES256 keypair,
 * serves the public key as a local JWKS (no network, no production credentials) and
 * issues tokens signed with the private key. Verification runs through the real
 * `JwksAuthProvider`, so tests exercise the production code path.
 */
export class TestAuthProvider implements AuthProvider {
  readonly issuer: string;
  readonly audience: string;
  readonly #verifier: JwksAuthProvider;
  readonly #now: () => number;
  #current: TestKey;
  #published: TestKey[];
  #keyCounter = 1;
  #jwksLoads = 0;
  #jwksFailure: Error | undefined;

  private constructor(options: TestAuthProviderOptions, initial: TestKey) {
    this.issuer = options.issuer ?? TEST_ISSUER;
    this.audience = options.audience ?? TEST_AUDIENCE;
    this.#now = options.now ?? Date.now;
    this.#current = initial;
    this.#published = [initial];
    this.#verifier = new JwksAuthProvider({
      jwksUrl: "https://auth.test.invalid/auth/v1/.well-known/jwks.json",
      issuer: this.issuer,
      audience: this.audience,
      algorithms: [TEST_ALG],
      clockSkewSeconds: options.clockSkewSeconds ?? 0,
      cacheTtlSeconds: options.cacheTtlSeconds ?? 600,
      ...(options.minRefreshIntervalSeconds !== undefined && {
        minRefreshIntervalSeconds: options.minRefreshIntervalSeconds,
      }),
      now: this.#now,
      loadJwks: () => {
        this.#jwksLoads += 1;
        if (this.#jwksFailure !== undefined) {
          return Promise.reject(this.#jwksFailure);
        }
        return Promise.resolve({
          keys: this.#published.map((key) => key.publicJwk),
        });
      },
    });
  }

  static async create(
    options: TestAuthProviderOptions = {},
  ): Promise<TestAuthProvider> {
    return new TestAuthProvider(options, await createTestKey("test-key-1"));
  }

  /** Number of times the local JWKS document was requested. */
  get jwksLoadCount(): number {
    return this.#jwksLoads;
  }

  get currentKid(): string {
    return this.#current.kid;
  }

  /** The JWKS document currently published. */
  jwks(): { keys: JWK[] } {
    return { keys: this.#published.map((key) => key.publicJwk) };
  }

  /** Makes the next JWKS requests fail, or restores them when `undefined`. */
  failJwks(error: Error | undefined = new Error("JWKS unavailable")): void {
    this.#jwksFailure = error;
  }

  restoreJwks(): void {
    this.#jwksFailure = undefined;
  }

  /**
   * Generates a new signing key and publishes it. With `retireOld` (default) the old
   * key leaves the JWKS, as in a real key rotation.
   */
  async rotateKey(options: { retireOld?: boolean } = {}): Promise<string> {
    this.#keyCounter += 1;
    const next = await createTestKey(`test-key-${this.#keyCounter}`);
    this.#published =
      options.retireOld === false ? [...this.#published, next] : [next];
    this.#current = next;
    return next.kid;
  }

  async issueToken(options: IssueTestTokenOptions = {}): Promise<string> {
    const nowSeconds = Math.floor(this.#now() / 1000);
    const signer =
      options.signWithUnpublishedKey === true
        ? await createTestKey(options.kid ?? this.#current.kid)
        : this.#current;
    const claims: Record<string, unknown> = {};
    if (options.role !== null) claims["role"] = options.role ?? "authenticated";
    Object.assign(claims, options.claims);

    let jwt = new SignJWT(claims as JWTPayload)
      .setProtectedHeader({ alg: TEST_ALG, kid: options.kid ?? signer.kid })
      .setIssuer(options.issuer ?? this.issuer)
      .setAudience(options.audience ?? this.audience)
      .setIssuedAt(options.issuedAt ?? nowSeconds)
      .setExpirationTime(options.expiresAt ?? nowSeconds + 3600);
    if (options.sub !== null) jwt = jwt.setSubject(options.sub ?? TEST_USER_ID);
    if (options.notBefore !== undefined)
      jwt = jwt.setNotBefore(options.notBefore);
    return jwt.sign(signer.privateKey);
  }

  verifyAccessToken(token: string): Promise<VerifiedIdentity | AuthFailure> {
    return this.#verifier.verifyAccessToken(token);
  }

  /** The underlying verifier, for cache and fetch-count assertions. */
  get verifier(): JwksAuthProvider {
    return this.#verifier;
  }
}
