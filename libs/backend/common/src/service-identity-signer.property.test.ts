import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import fc from "fast-check";
import {
  JwtServiceIdentityVerifier,
  ServiceIdentitySigner,
} from "./service-identity-signer.ts";

// Feature: pl-002-api-gateway-auth-authorization, Property 12:
// Service-identity tokens round-trip and detect tampering.

const NOW_MS = 1_800_000_000_000;
const now = () => NOW_MS;

// One keypair for the whole file keeps the 100+ runs fast.
const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
});
const privateKeyPem = privateKey.export({
  type: "pkcs8",
  format: "pem",
}) as string;
const publicKeyPem = publicKey.export({
  type: "spki",
  format: "pem",
}) as string;

const signer = new ServiceIdentitySigner({ privateKeyPem, now });

const nameArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,30}$/);
const claimsArb = fc.record({
  caller: nameArb,
  audience: fc.string({ minLength: 1, maxLength: 40 }),
  scopes: fc.array(fc.string({ minLength: 1, maxLength: 30 }), {
    maxLength: 6,
  }),
  ttlSeconds: fc.integer({ min: 1, max: 3600 }),
});

function verifierFor(caller: string): JwtServiceIdentityVerifier {
  return new JwtServiceIdentityVerifier({
    publicKeys: { [caller]: publicKeyPem },
    now,
  });
}

function mutateSegment(
  token: string,
  index: number,
  byteSeed: number,
  bit: number,
): string {
  const parts = token.split(".");
  const bytes = Buffer.from(parts[index] as string, "base64url");
  const pos = byteSeed % bytes.length;
  bytes[pos] = (bytes[pos] as number) ^ (1 << bit);
  parts[index] = bytes.toString("base64url");
  return parts.join(".");
}

const runs = { numRuns: 120 };

void test("Property 12: sign then verify recovers identical claims", async () => {
  await fc.assert(
    fc.asyncProperty(claimsArb, async (c) => {
      const token = await signer.sign(
        { caller: c.caller, audience: c.audience, scopes: c.scopes },
        c.ttlSeconds,
      );
      const result = await verifierFor(c.caller).verify(token, {
        audience: c.audience,
        scopes: c.scopes,
      });
      assert.deepEqual(result, {
        caller: c.caller,
        audience: c.audience,
        scopes: c.scopes,
        expiresAt: (Math.floor(NOW_MS / 1000) + c.ttlSeconds) * 1000,
      });
    }),
    runs,
  );
});

void test("Property 12: altering any signature or claim byte fails verification", async () => {
  await fc.assert(
    fc.asyncProperty(
      claimsArb,
      fc.constantFrom(0, 1, 2),
      fc.nat(),
      fc.integer({ min: 0, max: 7 }),
      async (c, segment, byteSeed, bit) => {
        const token = await signer.sign(
          { caller: c.caller, audience: c.audience, scopes: c.scopes },
          c.ttlSeconds,
        );
        // Segment 0 = header, 1 = claims, 2 = signature.
        const tampered = mutateSegment(token, segment, byteSeed, bit);
        assert.notEqual(tampered, token);
        await assert.rejects(
          verifierFor(c.caller).verify(tampered, {
            audience: c.audience,
            scopes: c.scopes,
          }),
        );
      },
    ),
    runs,
  );
});
