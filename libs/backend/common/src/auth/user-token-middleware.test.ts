import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Request, Response } from "express";
import { AuthProviderUnavailableError } from "./auth-provider.ts";
import type { AuthProvider } from "./auth-provider.ts";
import {
  extractBearerToken,
  userTokenMiddleware,
} from "./user-token-middleware.ts";

function run(provider: AuthProvider, authorization?: string) {
  const res = { locals: {} } as unknown as Response;
  const req = {
    headers: authorization === undefined ? {} : { authorization },
  } as Request;
  return new Promise<{ error: unknown; res: Response }>((resolve) => {
    userTokenMiddleware(provider)(req, res, (error?: unknown) =>
      resolve({ error, res }),
    );
  });
}

function countingProvider(result: () => Promise<never> | Promise<unknown>) {
  let calls = 0;
  const provider = {
    verifyAccessToken: () => {
      calls += 1;
      return result();
    },
  } as unknown as AuthProvider;
  return { provider, calls: () => calls };
}

describe("extractBearerToken", () => {
  it("extracts a bearer token and rejects everything else", () => {
    assert.equal(extractBearerToken("Bearer abc.def"), "abc.def");
    assert.equal(extractBearerToken("bearer abc"), "abc");
    for (const bad of [
      undefined,
      "",
      "Bearer",
      "Bearer ",
      "Basic abc",
      "abc",
      "Bearer a b",
      ["Bearer a"],
    ]) {
      assert.equal(extractBearerToken(bad as string | undefined), undefined);
    }
  });
});

describe("userTokenMiddleware", () => {
  for (const header of [undefined, "", "Basic abc", "Bearer "]) {
    it(`fails UNAUTHENTICATED 401 without calling the provider for ${JSON.stringify(header)}`, async () => {
      const { provider, calls } = countingProvider(async () => ({}));
      const { error } = await run(provider, header);
      assert.equal((error as { code: string }).code, "UNAUTHENTICATED");
      assert.equal((error as { status: number }).status, 401);
      assert.equal(calls(), 0);
    });
  }

  it("attaches the identity on success", async () => {
    const identity = {
      userId: "u1",
      provider: "supabase",
      claims: {},
      expiresAt: 1,
    };
    const { provider } = countingProvider(async () => identity);
    const { error, res } = await run(provider, "Bearer t");
    assert.equal(error, undefined);
    assert.equal(res.locals["identity"], identity);
  });

  it("maps expired and invalid outcomes", async () => {
    const expired = await run(
      countingProvider(async () => ({ reason: "expired" })).provider,
      "Bearer t",
    );
    assert.equal((expired.error as { code: string }).code, "TOKEN_EXPIRED");
    const invalid = await run(
      countingProvider(async () => ({ reason: "invalid" })).provider,
      "Bearer t",
    );
    assert.equal((invalid.error as { code: string }).code, "UNAUTHENTICATED");
  });

  it("maps provider unavailability to AUTH_PROVIDER_UNAVAILABLE 503", async () => {
    const { provider } = countingProvider(() =>
      Promise.reject(new AuthProviderUnavailableError()),
    );
    const { error } = await run(provider, "Bearer t");
    assert.equal((error as { code: string }).code, "AUTH_PROVIDER_UNAVAILABLE");
    assert.equal((error as { status: number }).status, 503);
  });
});
