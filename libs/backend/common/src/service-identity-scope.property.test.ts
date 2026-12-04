import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import express from "express";
import fc from "fast-check";
import { correlationIdMiddleware } from "./correlation.ts";
import { errorHandler } from "./errors.ts";
import { createLogger } from "./logger.ts";
import {
  requireServiceIdentity,
  ServiceIdentityError,
} from "./service-identity.ts";
import {
  JwtServiceIdentityVerifier,
  ServiceIdentitySigner,
} from "./service-identity-signer.ts";
import { closeServer, listen } from "./test-helpers.ts";

// Feature: pl-002-api-gateway-auth-authorization, Property 13:
// Service-identity audience and scope checks are exact.
// **Validates: Requirements 20**

const NOW_MS = 1_800_000_000_000;
const now = () => NOW_MS;
const CALLER = "reservation-service";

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
const verifier = new JwtServiceIdentityVerifier({
  publicKeys: { [CALLER]: publicKeyPem },
  now,
});

// Small pools make equal audiences and overlapping scope sets common.
const audienceArb = fc.constantFrom(
  "donation-service",
  "donation-service ",
  "Donation-Service",
  "matching-service",
  "",
);
const scopeArb = fc.constantFrom(
  "donation:read",
  "donation:write",
  "donation:*",
  "Donation:read",
  "org:read",
);
const scopesArb = fc.array(scopeArb, { maxLength: 5 });

const runs = { numRuns: 120 };

void test("Property 13: verification succeeds iff audience equals and every required scope is present", async () => {
  await fc.assert(
    fc.asyncProperty(
      audienceArb,
      scopesArb,
      audienceArb,
      scopesArb,
      async (audience, scopes, reqAudience, reqScopes) => {
        const token = await signer.sign(
          { caller: CALLER, audience, scopes },
          60,
        );
        const expected =
          audience === reqAudience &&
          reqScopes.every((s) => scopes.includes(s));
        let outcome: "ok" | "wrong-audience" | "missing-scope" = "ok";
        try {
          const identity = await verifier.verify(token, {
            audience: reqAudience,
            scopes: reqScopes,
          });
          assert.equal(identity.audience, audience);
        } catch (error) {
          assert.ok(error instanceof ServiceIdentityError);
          assert.ok(
            error.reason === "wrong-audience" ||
              error.reason === "missing-scope",
          );
          outcome = error.reason;
        }
        assert.equal(outcome === "ok", expected);
        if (audience !== reqAudience) assert.equal(outcome, "wrong-audience");
      },
    ),
    runs,
  );
});

void test("Property 13: a requirement without scopes only checks the audience", async () => {
  await fc.assert(
    fc.asyncProperty(
      audienceArb,
      scopesArb,
      audienceArb,
      async (audience, scopes, reqAudience) => {
        const token = await signer.sign(
          { caller: CALLER, audience, scopes },
          60,
        );
        const result = verifier.verify(token, { audience: reqAudience });
        if (audience === reqAudience) {
          assert.equal((await result).audience, audience);
        } else {
          await assert.rejects(result, ServiceIdentityError);
        }
      },
    ),
    runs,
  );
});

// Middleware mapping (A16, A17, A18).
void test("requireServiceIdentity maps wrong audience and missing scope to 403, expired and malformed to 401", async () => {
  const app = express();
  app.use(correlationIdMiddleware());
  app.get(
    "/internal/v1/ping",
    requireServiceIdentity(verifier, {
      audience: "donation-service",
      scopes: ["donation:read"],
    }),
    (_req, res) => {
      res.json({ ok: true });
    },
  );
  app.use(errorHandler(createLogger({ service: "t", level: "error" })));

  const expiredSigner = new ServiceIdentitySigner({
    privateKeyPem,
    now: () => NOW_MS - 120_000,
  });
  const good = {
    caller: CALLER,
    audience: "donation-service",
    scopes: ["donation:read"],
  };
  const tokens = {
    ok: await signer.sign(good, 60),
    wrongAudience: await signer.sign(
      { ...good, audience: "matching-service" },
      60,
    ),
    missingScope: await signer.sign({ ...good, scopes: ["org:read"] }, 60),
    expired: await expiredSigner.sign(good, 60),
  };
  const tampered = `${tokens.ok.slice(0, -4)}AAAA`;

  const { server, url } = await listen(app);
  try {
    const call = async (authorization?: string) =>
      fetch(`${url}/internal/v1/ping`, {
        headers: authorization ? { authorization } : {},
      });
    assert.equal((await call(`Bearer ${tokens.ok}`)).status, 200);
    assert.equal((await call(`Bearer ${tokens.wrongAudience}`)).status, 403);
    assert.equal((await call(`Bearer ${tokens.missingScope}`)).status, 403);
    assert.equal((await call(`Bearer ${tokens.expired}`)).status, 401);
    assert.equal((await call("Bearer not-a-jwt")).status, 401);
    assert.equal((await call(`Bearer ${tampered}`)).status, 401);
    assert.equal((await call()).status, 401);
  } finally {
    await closeServer(server);
  }
});
