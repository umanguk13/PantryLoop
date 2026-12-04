/**
 * Property tests for token classification (PL-002 task 2.3).
 *
 * Feature: pl-002-api-gateway-auth-authorization
 * Property 1: Token classification is sound
 * Property 2: Invalid-token rejection is uniform
 * Property 3: Expiry gets its own code
 *
 * The provider outcome is the whole decision: `{ reason: "invalid" }` becomes
 * 401/UNAUTHENTICATED and `{ reason: "expired" }` becomes 401/TOKEN_EXPIRED in the
 * authentication middleware (task 3.1, which owns the HTTP mapping test). These tests
 * assert that the outcome is exactly one of those two values with no extra detail, so
 * the mapping cannot leak which check failed.
 *
 * **Validates: Requirements 4, 5, 8, 9, 32**
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import fc from "fast-check";
import { TestAuthProvider, isAuthFailure } from "./auth-provider.ts";
import type { IssueTestTokenOptions } from "./auth-provider.ts";

const NUM_RUNS = 100;
const NOW_MS = Date.UTC(2030, 0, 1, 12, 0, 0);
const NOW_S = NOW_MS / 1000;

const b64 = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const INVALID = { reason: "invalid" } as const;
const BASE64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const subArb = fc.string({ minLength: 1, maxLength: 60 });
const extraClaimsArb = fc.dictionary(
  fc.constantFrom("app", "team", "locale", "flag", "n"),
  fc.oneof(fc.string({ maxLength: 20 }), fc.integer(), fc.boolean()),
);

/** Replaces one signature character with a different base64url character. */
function tamperSignature(
  token: string,
  index: number,
  replacement: number,
): string {
  const [header, payload, signature] = token.split(".") as [
    string,
    string,
    string,
  ];
  // Stay within the first 80 characters: the trailing characters of a 64-byte
  // signature carry unused bits, so changing them might not change the bytes.
  const at = index % 80;
  const original = signature[at] as string;
  let next = BASE64URL[replacement % BASE64URL.length] as string;
  if (next === original) {
    next = BASE64URL[
      (BASE64URL.indexOf(original) + 1) % BASE64URL.length
    ] as string;
  }
  return `${header}.${payload}.${signature.slice(0, at)}${next}${signature.slice(at + 1)}`;
}

function replaceAlg(token: string, alg: string): string {
  const [header, payload, signature] = token.split(".") as [
    string,
    string,
    string,
  ];
  const decoded = JSON.parse(
    Buffer.from(header, "base64url").toString("utf8"),
  ) as Record<string, unknown>;
  return `${b64({ ...decoded, alg })}.${payload}.${signature}`;
}

type Tamper = (
  provider: TestAuthProvider,
  options: IssueTestTokenOptions,
) => Promise<string>;

const tamperArb: fc.Arbitrary<{ name: string; apply: Tamper }> = fc.oneof(
  fc.tuple(fc.nat(), fc.nat()).map(([index, replacement]) => ({
    name: "signature",
    apply: async (p: TestAuthProvider, o: IssueTestTokenOptions) =>
      tamperSignature(await p.issueToken(o), index, replacement),
  })),
  fc
    .string({ maxLength: 40 })
    .filter((issuer) => issuer !== "https://auth.test.invalid/auth/v1")
    .map((issuer) => ({
      name: "issuer",
      apply: (p: TestAuthProvider, o: IssueTestTokenOptions) =>
        p.issueToken({ ...o, issuer }),
    })),
  fc
    .string({ minLength: 1, maxLength: 40 })
    .filter((audience) => audience !== "authenticated")
    .map((audience) => ({
      name: "audience",
      apply: (p: TestAuthProvider, o: IssueTestTokenOptions) =>
        p.issueToken({ ...o, audience }),
    })),
  fc
    .constantFrom("none", "HS256", "HS512", "RS256", "PS256", "ES384", "es256")
    .map((alg) => ({
      name: "algorithm",
      apply: async (p: TestAuthProvider, o: IssueTestTokenOptions) =>
        replaceAlg(await p.issueToken(o), alg),
    })),
  fc.constant({
    name: "sub removed",
    apply: (p: TestAuthProvider, o: IssueTestTokenOptions) =>
      p.issueToken({ ...o, sub: null }),
  }),
  fc
    .oneof(
      fc.constantFrom("anon", "service_role", "", "Authenticated", "admin"),
      fc.string({ maxLength: 30 }),
    )
    .filter((role) => role !== "authenticated")
    .map((role) => ({
      name: "role",
      apply: (p: TestAuthProvider, o: IssueTestTokenOptions) =>
        p.issueToken({ ...o, role }),
    })),
);

describe("Property 1: Token classification is sound", () => {
  it("accepts every valid freshly signed token and returns the claimed userId", async () => {
    const provider = await TestAuthProvider.create({ now: () => NOW_MS });
    await fc.assert(
      fc.asyncProperty(subArb, extraClaimsArb, async (sub, claims) => {
        const token = await provider.issueToken({ sub, claims });
        const result = await provider.verifyAccessToken(token);
        assert.ok(!isAuthFailure(result), "valid token was rejected");
        assert.equal(result.userId, sub);
        assert.equal(result.provider, "supabase");
        assert.equal(result.expiresAt, NOW_S + 3600);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("rejects a valid token after exactly one tampering", async () => {
    const provider = await TestAuthProvider.create({ now: () => NOW_MS });
    await fc.assert(
      fc.asyncProperty(subArb, tamperArb, async (sub, tamper) => {
        const token = await tamper.apply(provider, { sub });
        const result = await provider.verifyAccessToken(token);
        assert.ok(isAuthFailure(result), `${tamper.name} tamper accepted`);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("Property 2: Invalid-token rejection is uniform", () => {
  it("gives the single outcome { reason: 'invalid' } for every non-expiry failure", async () => {
    const provider = await TestAuthProvider.create({ now: () => NOW_MS });
    await fc.assert(
      fc.asyncProperty(subArb, tamperArb, async (sub, tamper) => {
        const token = await tamper.apply(provider, { sub });
        assert.deepEqual(await provider.verifyAccessToken(token), INVALID);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("gives the same outcome for arbitrary and malformed token strings", async () => {
    const provider = await TestAuthProvider.create({ now: () => NOW_MS });
    const b64Part = fc.stringMatching(/^[A-Za-z0-9_-]{0,120}$/);
    const malformed = fc.oneof(
      fc.string({ maxLength: 200 }),
      fc.constant(""),
      fc.array(b64Part, { minLength: 1, maxLength: 5 }).map((p) => p.join(".")),
      // Unsigned "alg: none" tokens with arbitrary payloads.
      fc
        .dictionary(fc.string({ maxLength: 8 }), fc.string({ maxLength: 8 }))
        .map(
          (claims) =>
            `${b64({ alg: "none", typ: "JWT" })}.${b64({ ...claims, role: "authenticated", sub: "u" })}.`,
        ),
      // Well-formed header and payload, random signature.
      fc
        .tuple(b64Part, fc.constantFrom("ES256", "none", "HS256"))
        .map(
          ([signature, alg]) =>
            `${b64({ alg, kid: provider.currentKid })}.${b64({ sub: "u", role: "authenticated" })}.${signature}`,
        ),
    );
    await fc.assert(
      fc.asyncProperty(malformed, async (token) => {
        assert.deepEqual(await provider.verifyAccessToken(token), INVALID);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("gives the same outcome for a token signed by an unpublished key or with an unknown kid", async () => {
    const provider = await TestAuthProvider.create({ now: () => NOW_MS });
    await fc.assert(
      fc.asyncProperty(
        subArb,
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.boolean(),
        async (sub, kid, unpublished) => {
          const token = await provider.issueToken({
            sub,
            kid,
            signWithUnpublishedKey: unpublished,
          });
          assert.deepEqual(await provider.verifyAccessToken(token), INVALID);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

describe("Property 3: Expiry gets its own code", () => {
  it("returns { reason: 'expired' } for an otherwise valid token past exp beyond the skew", async () => {
    await fc.assert(
      fc.asyncProperty(
        subArb,
        fc.integer({ min: 0, max: 120 }),
        fc.integer({ min: 1, max: 10_000_000 }),
        async (sub, skew, beyond) => {
          const provider = await TestAuthProvider.create({
            now: () => NOW_MS,
            clockSkewSeconds: skew,
          });
          const token = await provider.issueToken({
            sub,
            issuedAt: NOW_S - 20_000_000,
            expiresAt: NOW_S - skew - beyond,
          });
          const result = await provider.verifyAccessToken(token);
          assert.deepEqual(result, { reason: "expired" });
          assert.notDeepEqual(result, INVALID);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("still returns invalid, not expired, when an expired token has a forged signature or algorithm", async () => {
    // Claim-level problems (role, sub) on a correctly signed expired token may report
    // "expired": the token is then authentic and only its lifetime is wrong. A forged
    // token must never reveal that it would have been expired.
    const provider = await TestAuthProvider.create({ now: () => NOW_MS });
    const forged = tamperArb.filter(
      (t) => t.name === "signature" || t.name === "algorithm",
    );
    await fc.assert(
      fc.asyncProperty(subArb, forged, async (sub, tamper) => {
        const token = await tamper.apply(provider, {
          sub,
          issuedAt: NOW_S - 10_000,
          expiresAt: NOW_S - 100,
        });
        assert.deepEqual(await provider.verifyAccessToken(token), INVALID);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
