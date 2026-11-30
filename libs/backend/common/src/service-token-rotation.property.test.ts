import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { CompactSign, importPKCS8 } from "jose";
import fc from "fast-check";
import {
  JwtServiceIdentityVerifier,
  ServiceIdentitySigner,
  SERVICE_TOKEN_ALG,
  SERVICE_TOKEN_TYP,
} from "./service-identity-signer.ts";

// Feature: pl-002-api-gateway-auth-authorization, Property 26:
// Service token verification follows the key set.
// **Validates: R56, R19, R20**

const NOW_MS = 1_800_000_000_000;
const CALLER = "gateway";

// Small pre-generated pool keeps 100+ runs fast.
const POOL = Array.from({ length: 4 }, () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  return {
    privateKeyPem: privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string,
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }) as string,
  };
});
const KIDS = ["k1", "k2", "k3", "default"] as const;

const claimsArb = fc.record({
  audience: fc.constantFrom("organization-service", "donation-service"),
  scopes: fc.uniqueArray(fc.constantFrom("a:read", "b:write", "c:admin"), {
    maxLength: 3,
  }),
  ttlSeconds: fc.integer({ min: 1, max: 3600 }),
});

const keySetArb = fc
  .uniqueArray(fc.tuple(fc.constantFrom(...KIDS), fc.nat(POOL.length - 1)), {
    minLength: 1,
    maxLength: 2,
    selector: ([kid]) => kid,
  })
  .map((entries) => new Map<string, number>(entries));

const scenarioArb = fc.record({
  active: keySetArb,
  signKey: fc.nat(POOL.length - 1),
  headerKid: fc.constantFrom(...KIDS),
  claims: claimsArb,
  wrongAudience: fc.boolean(),
  missingScope: fc.boolean(),
  elapsedSeconds: fc.integer({ min: 0, max: 4000 }),
  otherCaller: fc.boolean(),
});

function verifierFor(active: Map<string, number>, nowMs: number) {
  return new JwtServiceIdentityVerifier({
    publicKeys: {
      [CALLER]: [...active].map(([kid, i]) => ({
        kid,
        publicKey: (POOL[i] as (typeof POOL)[number]).publicKeyPem,
      })),
    },
    now: () => nowMs,
  });
}

const runs = { numRuns: 150 };

void test("Property 26: verifier accepts iff kid is active, key matches and claim checks pass", async () => {
  await fc.assert(
    fc.asyncProperty(scenarioArb, async (s) => {
      const caller = s.otherCaller ? "someone-else" : CALLER;
      const signer = new ServiceIdentitySigner({
        privateKeyPem: (POOL[s.signKey] as (typeof POOL)[number]).privateKeyPem,
        keyId: s.headerKid,
        now: () => NOW_MS,
      });
      const token = await signer.sign(
        { caller, audience: s.claims.audience, scopes: s.claims.scopes },
        s.claims.ttlSeconds,
      );
      const verifier = verifierFor(s.active, NOW_MS + s.elapsedSeconds * 1000);
      const requiredScopes =
        s.missingScope && s.claims.scopes.length === 0
          ? ["x:missing"]
          : s.claims.scopes;
      const requirement = {
        audience: s.wrongAudience ? "other-service" : s.claims.audience,
        scopes: requiredScopes,
      };

      const keyOk = !s.otherCaller && s.active.get(s.headerKid) === s.signKey;
      const claimsOk =
        !s.wrongAudience &&
        !(s.missingScope && s.claims.scopes.length === 0) &&
        s.elapsedSeconds < s.claims.ttlSeconds;

      if (keyOk && claimsOk) {
        const identity = await verifier.verify(token, requirement);
        assert.equal(identity.caller, caller);
        assert.equal(identity.audience, s.claims.audience);
        assert.deepEqual(identity.scopes, s.claims.scopes);
        assert.equal(
          identity.expiresAt,
          (Math.floor(NOW_MS / 1000) + s.claims.ttlSeconds) * 1000,
        );
      } else {
        await assert.rejects(verifier.verify(token, requirement));
      }
    }),
    runs,
  );
});

void test("Property 26: during overlap, tokens from either key verify; a removed kid is rejected", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uniqueArray(fc.nat(POOL.length - 1), { minLength: 2, maxLength: 2 }),
      fc.uniqueArray(fc.constantFrom(...KIDS), { minLength: 2, maxLength: 2 }),
      claimsArb,
      async ([i0, i1], [kidA, kidB], c) => {
        const active = new Map<string, number>([
          [kidA as string, i0 as number],
          [kidB as string, i1 as number],
        ]);
        const requirement = { audience: c.audience, scopes: c.scopes };
        const tokens: string[] = [];
        for (const [kid, i] of active) {
          const signer = new ServiceIdentitySigner({
            privateKeyPem: (POOL[i] as (typeof POOL)[number]).privateKeyPem,
            keyId: kid,
            now: () => NOW_MS,
          });
          tokens.push(
            await signer.sign(
              { caller: CALLER, audience: c.audience, scopes: c.scopes },
              c.ttlSeconds,
            ),
          );
        }
        const both = verifierFor(active, NOW_MS);
        for (const t of tokens) {
          const identity = await both.verify(t, requirement);
          assert.deepEqual(identity.scopes, c.scopes);
        }
        // Rotation completes: old key (kidA) removed.
        const after = verifierFor(
          new Map([[kidB as string, i1 as number]]),
          NOW_MS,
        );
        await assert.rejects(after.verify(tokens[0] as string, requirement));
        await after.verify(tokens[1] as string, requirement);
      },
    ),
    runs,
  );
});

void test("Property 26: header allowlist rejects extra or altered header parameters", async () => {
  const headerArb = fc.oneof(
    fc
      .record({
        extra: fc.constantFrom("jku", "jwk", "x5u", "x5c", "cty", "zip"),
      })
      .map(({ extra }) => ({
        alg: SERVICE_TOKEN_ALG,
        kid: "k1",
        typ: SERVICE_TOKEN_TYP,
        [extra]: "x",
      })),
    fc.constant({ alg: SERVICE_TOKEN_ALG, kid: "k1", typ: "JWT" }),
    fc.constant({ alg: SERVICE_TOKEN_ALG, kid: "k1" }),
    fc.constant({ alg: SERVICE_TOKEN_ALG, typ: SERVICE_TOKEN_TYP }),
    fc.constant({
      alg: SERVICE_TOKEN_ALG,
      kid: "bad kid!",
      typ: SERVICE_TOKEN_TYP,
    }),
  );
  const key = await importPKCS8(
    (POOL[0] as (typeof POOL)[number]).privateKeyPem,
    SERVICE_TOKEN_ALG,
  );
  await fc.assert(
    fc.asyncProperty(headerArb, claimsArb, async (header, c) => {
      const payload = {
        caller: CALLER,
        audience: c.audience,
        scopes: c.scopes,
        expiresAt: Math.floor(NOW_MS / 1000) + c.ttlSeconds,
      };
      const token = await new CompactSign(
        new TextEncoder().encode(JSON.stringify(payload)),
      )
        .setProtectedHeader(header as never)
        .sign(key);
      const verifier = verifierFor(new Map([["k1", 0]]), NOW_MS);
      await assert.rejects(
        verifier.verify(token, { audience: c.audience, scopes: c.scopes }),
      );
    }),
    runs,
  );
});

void test("Property 26: flipping any bit of header, claims or signature is rejected", async () => {
  await fc.assert(
    fc.asyncProperty(
      scenarioArb,
      fc.constantFrom(0, 1, 2),
      fc.nat(),
      fc.integer({ min: 0, max: 7 }),
      async (s, segment, byteSeed, bit) => {
        const signKey = [...s.active.values()][0] as number;
        const kid = [...s.active.keys()][0] as string;
        const signer = new ServiceIdentitySigner({
          privateKeyPem: (POOL[signKey] as (typeof POOL)[number]).privateKeyPem,
          keyId: kid,
          now: () => NOW_MS,
        });
        const token = await signer.sign(
          {
            caller: CALLER,
            audience: s.claims.audience,
            scopes: s.claims.scopes,
          },
          s.claims.ttlSeconds,
        );
        const parts = token.split(".");
        const bytes = Buffer.from(parts[segment] as string, "base64url");
        const pos = byteSeed % bytes.length;
        bytes[pos] = (bytes[pos] as number) ^ (1 << bit);
        parts[segment] = bytes.toString("base64url");
        const tampered = parts.join(".");
        assert.notEqual(tampered, token);
        await assert.rejects(
          verifierFor(s.active, NOW_MS).verify(tampered, {
            audience: s.claims.audience,
            scopes: s.claims.scopes,
          }),
        );
      },
    ),
    runs,
  );
});
