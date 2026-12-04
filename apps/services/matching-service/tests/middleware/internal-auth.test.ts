import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  InMemoryServiceIdentityVerifier,
  JwtServiceIdentityVerifier,
  ServiceIdentitySigner,
} from "@pantryloop/backend-common";
import type { ServiceIdentityVerifier } from "@pantryloop/backend-common";
import {
  createInternalAuth,
  looksLikeUserToken,
  MATCHING_INTERNAL_SCOPES,
  MATCHING_SERVICE_AUDIENCE,
} from "../../src/modules/matching/presentation/middleware/internal-auth.middleware.ts";
import { bearer, buildApp, call } from "./harness.ts";

const NOW = 1_000;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const userToken = `${b64({ alg: "ES256" })}.${b64({ sub: "u1", aud: "authenticated", role: "authenticated" })}.sig`;

function appFor(verifier: ServiceIdentityVerifier) {
  const auth = createInternalAuth({ verifier });
  return buildApp((app) => {
    app.post(
      "/internal/v1/eligibility/evaluate",
      auth.requireScopes(MATCHING_INTERNAL_SCOPES.evaluate),
      (_req, res) => {
        res.json({ secret: "data" });
      },
    );
    app.get(
      "/internal/v1/match-policies/active",
      auth.requireScopes(MATCHING_INTERNAL_SCOPES.readPolicy),
      (_req, res) => {
        res.json({ secret: "data" });
      },
    );
  });
}

const EVALUATE = "/internal/v1/eligibility/evaluate";
const POLICY = "/internal/v1/match-policies/active";

function inMemory() {
  const verifier = new InMemoryServiceIdentityVerifier(() => NOW);
  const base = {
    caller: "reservation-service",
    audience: MATCHING_SERVICE_AUDIENCE,
    expiresAt: 5_000,
  };
  verifier.issue("evaluate-ok", {
    ...base,
    scopes: [MATCHING_INTERNAL_SCOPES.evaluate],
  });
  verifier.issue("policy-ok", {
    ...base,
    scopes: [MATCHING_INTERNAL_SCOPES.readPolicy],
  });
  verifier.issue("other-aud", {
    ...base,
    audience: "donation-service",
    scopes: [
      MATCHING_INTERNAL_SCOPES.evaluate,
      MATCHING_INTERNAL_SCOPES.readPolicy,
    ],
  });
  verifier.issue("no-scope", { ...base, scopes: [] });
  verifier.issue("expired", {
    ...base,
    expiresAt: 500,
    scopes: [MATCHING_INTERNAL_SCOPES.evaluate],
  });
  return appFor(verifier);
}

test("scope names match the contracts scope catalog", () => {
  const catalog = JSON.parse(
    readFileSync(
      new URL(
        "../../../../../libs/contracts/schemas/service-scopes.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as {
    scopes: { scope: string; audiences: string[]; callers: string[] }[];
  };
  for (const scope of Object.values(MATCHING_INTERNAL_SCOPES)) {
    const entry = catalog.scopes.find((s) => s.scope === scope);
    assert.ok(entry, `${scope} is registered`);
    assert.deepEqual(entry.audiences, [MATCHING_SERVICE_AUDIENCE]);
    assert.ok(entry.callers.includes("reservation-service"));
  }
});

test("valid service token with audience and scope passes on both internal routes", async () => {
  const app = inMemory();
  assert.equal(
    (await call(app, EVALUATE, bearer("evaluate-ok"), "POST")).status,
    200,
  );
  assert.equal((await call(app, POLICY, bearer("policy-ok"))).status, 200);
});

test("a scope for the other route is rejected (each route requires its own scope)", async () => {
  const app = inMemory();
  const a = await call(app, EVALUATE, bearer("policy-ok"), "POST");
  assert.equal(a.status, 403);
  assert.equal(a.code, "FORBIDDEN");
  const b = await call(app, POLICY, bearer("evaluate-ok"));
  assert.equal(b.status, 403);
  assert.equal(b.code, "FORBIDDEN");
});

test("user token on an internal route gives 403 FORBIDDEN and no data", async () => {
  const app = inMemory();
  for (const [path, method] of [
    [EVALUATE, "POST"],
    [POLICY, "GET"],
  ] as const) {
    const r = await call(app, path, bearer(userToken), method);
    assert.equal(r.status, 403, path);
    assert.equal(r.code, "FORBIDDEN");
    assert.doesNotMatch(r.text, /secret/);
  }
});

test("wrong audience and missing scope give 403 FORBIDDEN", async () => {
  const app = inMemory();
  for (const token of ["other-aud", "no-scope"]) {
    const r = await call(app, EVALUATE, bearer(token), "POST");
    assert.equal(r.status, 403, token);
    assert.equal(r.code, "FORBIDDEN");
    assert.doesNotMatch(r.text, /secret/);
  }
});

test("missing, expired and unknown tokens give 401 UNAUTHENTICATED", async () => {
  const app = inMemory();
  for (const headers of [{}, bearer("expired"), bearer("garbage")]) {
    const r = await call(app, EVALUATE, headers, "POST");
    assert.equal(r.status, 401);
    assert.equal(r.code, "UNAUTHENTICATED");
    assert.doesNotMatch(r.text, /secret/);
  }
});

test("error responses never echo the submitted token", async () => {
  const app = inMemory();
  const r = await call(app, EVALUATE, bearer("sensitive-token-value"), "POST");
  assert.doesNotMatch(r.text, /sensitive-token-value/);
});

test("looksLikeUserToken ignores service-shaped and non-JWT tokens", () => {
  assert.equal(looksLikeUserToken(userToken), true);
  assert.equal(looksLikeUserToken("good"), false);
  assert.equal(
    looksLikeUserToken(
      `${b64({})}.${b64({ caller: "x", aud: "authenticated" })}.s`,
    ),
    false,
  );
  assert.equal(looksLikeUserToken("a.%%%.c"), false);
});

test("JwtServiceIdentityVerifier: signed tokens pass, wrong audience, scope and signer are rejected", async () => {
  const pair = () =>
    generateKeyPairSync("ec", {
      namedCurve: "P-256",
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
  const reservation = pair();
  const attacker = pair();
  const verifier = new JwtServiceIdentityVerifier({
    publicKeys: { "reservation-service": reservation.publicKey },
  });
  const app = appFor(verifier);
  const sign = (
    key: string,
    over: { audience?: string; scopes?: string[]; ttl?: number } = {},
  ) =>
    new ServiceIdentitySigner({ privateKeyPem: key }).sign(
      {
        caller: "reservation-service",
        audience: over.audience ?? MATCHING_SERVICE_AUDIENCE,
        scopes: over.scopes ?? [MATCHING_INTERNAL_SCOPES.evaluate],
      },
      over.ttl ?? 60,
    );

  const good = await sign(reservation.privateKey);
  assert.equal((await call(app, EVALUATE, bearer(good), "POST")).status, 200);

  const wrongAud = await sign(reservation.privateKey, {
    audience: "donation-service",
  });
  const wrongScope = await sign(reservation.privateKey, {
    scopes: [MATCHING_INTERNAL_SCOPES.readPolicy],
  });
  for (const token of [wrongAud, wrongScope]) {
    const r = await call(app, EVALUATE, bearer(token), "POST");
    assert.equal(r.status, 403);
    assert.equal(r.code, "FORBIDDEN");
  }

  const forged = await sign(attacker.privateKey);
  const r = await call(app, EVALUATE, bearer(forged), "POST");
  assert.equal(r.status, 401);
  assert.equal(r.code, "UNAUTHENTICATED");
  assert.doesNotMatch(r.text, /secret/);
});
