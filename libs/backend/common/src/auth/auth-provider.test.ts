import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SignJWT, generateKeyPair } from "jose";
import {
  AuthProviderUnavailableError,
  JwksAuthProvider,
  TestAuthProvider,
  isAuthFailure,
} from "./auth-provider.ts";

const b64 = (value: object): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

describe("TestAuthProvider / JwksAuthProvider", () => {
  it("accepts a valid token and returns the identity", async () => {
    const provider = await TestAuthProvider.create();
    const token = await provider.issueToken({ sub: "user-1" });
    const result = await provider.verifyAccessToken(token);
    assert.ok(!isAuthFailure(result));
    assert.equal(result.userId, "user-1");
    assert.equal(result.provider, "supabase");
  });

  it("classifies an expired token as expired", async () => {
    const provider = await TestAuthProvider.create();
    const past = Math.floor(Date.now() / 1000) - 120;
    const token = await provider.issueToken({ expiresAt: past });
    assert.deepEqual(await provider.verifyAccessToken(token), {
      reason: "expired",
    });
  });

  it("honours clock skew", async () => {
    const provider = await TestAuthProvider.create({ clockSkewSeconds: 60 });
    const token = await provider.issueToken({
      expiresAt: Math.floor(Date.now() / 1000) - 30,
    });
    assert.ok(!isAuthFailure(await provider.verifyAccessToken(token)));
  });

  it("rejects wrong issuer, audience, role and missing sub as invalid", async () => {
    const provider = await TestAuthProvider.create();
    const cases = [
      { issuer: "https://evil.invalid" },
      { audience: "other" },
      { role: "service_role" },
      { role: "anon" },
      { role: null },
      { sub: null },
      { sub: "" },
    ];
    for (const options of cases) {
      const token = await provider.issueToken(options);
      assert.deepEqual(
        await provider.verifyAccessToken(token),
        { reason: "invalid" },
        JSON.stringify(options),
      );
    }
  });

  it("rejects a token signed by an unpublished key", async () => {
    const provider = await TestAuthProvider.create();
    const token = await provider.issueToken({ signWithUnpublishedKey: true });
    assert.deepEqual(await provider.verifyAccessToken(token), {
      reason: "invalid",
    });
  });

  it("rejects alg none, HS256 and garbage", async () => {
    const provider = await TestAuthProvider.create();
    const payload = b64({ sub: "u", role: "authenticated" });
    const none = `${b64({ alg: "none", kid: provider.currentKid })}.${payload}.`;
    const hs = `${b64({ alg: "HS256", kid: provider.currentKid })}.${payload}.AAAA`;
    for (const token of [none, hs, "not-a-jwt", ""]) {
      assert.deepEqual(await provider.verifyAccessToken(token), {
        reason: "invalid",
      });
    }
    assert.equal(provider.jwksLoadCount, 0, "bad tokens must not fetch keys");
  });

  it("ignores jku, x5u and jwk header values", async () => {
    const provider = await TestAuthProvider.create();
    const attacker = await generateKeyPair("ES256", { extractable: true });
    const token = await new SignJWT({ role: "authenticated" })
      .setProtectedHeader({
        alg: "ES256",
        kid: provider.currentKid,
        jku: "https://evil.invalid/jwks.json",
        x5u: "https://evil.invalid/cert.pem",
      })
      .setSubject("u")
      .setIssuer(provider.issuer)
      .setAudience(provider.audience)
      .setExpirationTime("1h")
      .sign(attacker.privateKey);
    assert.deepEqual(await provider.verifyAccessToken(token), {
      reason: "invalid",
    });
  });

  it("refreshes once on kid miss after rotation", async () => {
    const provider = await TestAuthProvider.create();
    assert.ok(
      !isAuthFailure(
        await provider.verifyAccessToken(await provider.issueToken()),
      ),
    );
    assert.equal(provider.jwksLoadCount, 1);
    await provider.rotateKey();
    const result = await provider.verifyAccessToken(
      await provider.issueToken(),
    );
    assert.ok(!isAuthFailure(result));
    assert.equal(provider.jwksLoadCount, 2);
  });

  it("rejects a future nbf beyond skew and accepts one within skew", async () => {
    const now = 1_700_000_000_000;
    const provider = await TestAuthProvider.create({
      clockSkewSeconds: 10,
      now: () => now,
    });
    const nowS = Math.floor(now / 1000);
    const future = await provider.issueToken({ notBefore: nowS + 60 });
    assert.deepEqual(await provider.verifyAccessToken(future), {
      reason: "invalid",
    });
    const within = await provider.issueToken({ notBefore: nowS + 5 });
    assert.ok(!isAuthFailure(await provider.verifyAccessToken(within)));
  });

  it("a flood of unknown kids inside the interval causes no extra JWKS fetch", async () => {
    const provider = await TestAuthProvider.create({
      minRefreshIntervalSeconds: 30,
    });
    await provider.verifyAccessToken(await provider.issueToken());
    assert.equal(provider.jwksLoadCount, 1);
    for (let i = 0; i < 20; i += 1) {
      const token = await provider.issueToken({
        signWithUnpublishedKey: true,
        kid: `unknown-${i}`,
      });
      assert.deepEqual(await provider.verifyAccessToken(token), {
        reason: "invalid",
      });
    }
    assert.equal(provider.jwksLoadCount, 1);
  });

  it("uses the cache for repeated verification", async () => {
    const provider = await TestAuthProvider.create();
    const token = await provider.issueToken();
    await provider.verifyAccessToken(token);
    await provider.verifyAccessToken(token);
    assert.equal(provider.jwksLoadCount, 1);
  });

  it("rejects with AuthProviderUnavailableError when JWKS fails and nothing is cached", async () => {
    const provider = await TestAuthProvider.create();
    const token = await provider.issueToken();
    provider.failJwks();
    await assert.rejects(
      provider.verifyAccessToken(token),
      AuthProviderUnavailableError,
    );
  });
});

describe("JwksAuthProvider construction", () => {
  const base = {
    jwksUrl: "https://auth.example.invalid/jwks.json",
    issuer: "https://auth.example.invalid",
    audience: "authenticated",
    algorithms: ["ES256"],
    clockSkewSeconds: 0,
    cacheTtlSeconds: 60,
  };

  it("refuses symmetric or none algorithms and an empty allowlist", () => {
    for (const algorithms of [["HS256"], ["none"], []]) {
      assert.throws(() => new JwksAuthProvider({ ...base, algorithms }));
    }
  });

  it("requires https outside development and test", () => {
    assert.throws(
      () =>
        new JwksAuthProvider({
          ...base,
          jwksUrl: "http://auth.example.invalid/jwks.json",
          nodeEnv: "production",
        }),
    );
    assert.doesNotThrow(
      () =>
        new JwksAuthProvider({
          ...base,
          jwksUrl: "http://localhost:54321/jwks.json",
          nodeEnv: "development",
        }),
    );
  });
});
