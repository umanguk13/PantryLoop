import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import {
  JwtServiceIdentityVerifier,
  ServiceIdentitySigner,
} from "./service-identity-signer.ts";
import { ServiceIdentityError } from "./service-identity.ts";

function keypair() {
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
}

const gw = keypair();
const identity = {
  caller: "api-gateway",
  audience: "organization-service",
  scopes: ["organization:read-membership"],
};
const requirement = {
  audience: "organization-service",
  scopes: ["organization:read-membership"],
};

function setup(now = () => 1_000_000_000_000) {
  const signer = new ServiceIdentitySigner({
    privateKeyPem: gw.privateKeyPem,
    now,
  });
  const verifier = new JwtServiceIdentityVerifier({
    publicKeys: { "api-gateway": gw.publicKeyPem },
    now,
  });
  return { signer, verifier };
}

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ServiceIdentityError);
    return error.reason;
  }
  return "accepted";
}

test("round-trips a signed identity", async () => {
  const { signer, verifier } = setup();
  const token = await signer.sign(identity, 60);
  const result = await verifier.verify(token, requirement);
  assert.equal(result.caller, "api-gateway");
  assert.equal(result.audience, "organization-service");
  assert.deepEqual(result.scopes, identity.scopes);
  assert.equal(result.expiresAt, 1_000_000_060_000);
});

test("rejects a tampered payload", async () => {
  const { signer, verifier } = setup();
  const token = await signer.sign(identity, 60);
  const [h, p, s] = token.split(".") as [string, string, string];
  const claims = JSON.parse(Buffer.from(p, "base64url").toString()) as {
    scopes: string[];
  };
  claims.scopes.push("admin:everything");
  const forged = `${h}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${s}`;
  assert.equal(await reason(verifier.verify(forged, requirement)), "malformed");
});

test("rejects a token signed by another key", async () => {
  const other = keypair();
  const signer = new ServiceIdentitySigner({
    privateKeyPem: other.privateKeyPem,
  });
  const { verifier } = setup(Date.now);
  const token = await signer.sign(identity, 60);
  assert.equal(await reason(verifier.verify(token, requirement)), "malformed");
});

test("rejects an expired token", async () => {
  let clock = 1_000_000_000_000;
  const { signer, verifier } = setup(() => clock);
  const token = await signer.sign(identity, 10);
  clock += 11_000;
  assert.equal(await reason(verifier.verify(token, requirement)), "expired");
});

test("rejects the wrong audience", async () => {
  const { signer, verifier } = setup();
  const token = await signer.sign(identity, 60);
  assert.equal(
    await reason(
      verifier.verify(token, { audience: "donation-service", scopes: [] }),
    ),
    "wrong-audience",
  );
});

test("rejects a missing scope", async () => {
  const { signer, verifier } = setup();
  const token = await signer.sign(identity, 60);
  assert.equal(
    await reason(
      verifier.verify(token, {
        audience: "organization-service",
        scopes: ["organization:write"],
      }),
    ),
    "missing-scope",
  );
});

test("rejects an unknown caller and malformed input", async () => {
  const { signer, verifier } = setup();
  const token = await signer.sign({ ...identity, caller: "rogue" }, 60);
  assert.equal(await reason(verifier.verify(token, requirement)), "unknown");
  assert.equal(
    await reason(verifier.verify("not-a-token", requirement)),
    "malformed",
  );
});

// --- kid and rotation (A1.D6, task 24.2) ---

const NOW = () => 1_000_000_000_000;

function signerFor(
  pair: ReturnType<typeof keypair>,
  keyId?: string,
): ServiceIdentitySigner {
  return new ServiceIdentitySigner({
    privateKeyPem: pair.privateKeyPem,
    ...(keyId === undefined ? {} : { keyId }),
    now: NOW,
  });
}

function header(token: string): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(token.split(".")[0] as string, "base64url").toString(),
  ) as Record<string, unknown>;
}

test("sign puts alg, kid and typ in the header and nothing else", async () => {
  const token = await signerFor(gw, "gw-2026").sign(identity, 60);
  assert.deepEqual(header(token), {
    alg: "ES256",
    kid: "gw-2026",
    typ: "service+jwt",
  });
  assert.equal((await setup().signer.sign(identity, 60)).split(".").length, 3);
  assert.equal(
    header(await setup().signer.sign(identity, 60))["kid"],
    "default",
  );
});

test("rejects an invalid keyId when signing", () => {
  assert.throws(() => signerFor(gw, "bad kid!"), RangeError);
});

test("accepts both keys during a rotation overlap, selected by kid", async () => {
  const next = keypair();
  const verifier = new JwtServiceIdentityVerifier({
    publicKeys: {
      "api-gateway": [
        { kid: "old", publicKey: gw.publicKeyPem },
        { kid: "new", publicKey: next.publicKeyPem },
      ],
    },
    now: NOW,
  });
  const oldToken = await signerFor(gw, "old").sign(identity, 60);
  const newToken = await signerFor(next, "new").sign(identity, 60);
  assert.equal(
    (await verifier.verify(oldToken, requirement)).caller,
    "api-gateway",
  );
  assert.equal(
    (await verifier.verify(newToken, requirement)).caller,
    "api-gateway",
  );
});

test("rejects a token whose kid names a different key than the one that signed it", async () => {
  const next = keypair();
  const verifier = new JwtServiceIdentityVerifier({
    publicKeys: {
      "api-gateway": [
        { kid: "old", publicKey: gw.publicKeyPem },
        { kid: "new", publicKey: next.publicKeyPem },
      ],
    },
    now: NOW,
  });
  const token = await signerFor(next, "old").sign(identity, 60);
  assert.equal(await reason(verifier.verify(token, requirement)), "malformed");
});

test("rejects an unknown kid and a removed old key", async () => {
  const next = keypair();
  const verifier = new JwtServiceIdentityVerifier({
    publicKeys: {
      "api-gateway": [{ kid: "new", publicKey: next.publicKeyPem }],
    },
    now: NOW,
  });
  const oldToken = await signerFor(gw, "old").sign(identity, 60);
  assert.equal(await reason(verifier.verify(oldToken, requirement)), "unknown");
});

test("rejects headers outside the allowlist", async () => {
  const { verifier } = setup();
  const token = await signerFor(gw).sign(identity, 60);
  const [, p, s] = token.split(".") as [string, string, string];
  const forge = (h: Record<string, unknown>) =>
    `${Buffer.from(JSON.stringify(h)).toString("base64url")}.${p}.${s}`;
  const base = { alg: "ES256", kid: "default", typ: "service+jwt" };
  for (const h of [
    { ...base, typ: "JWT" },
    { alg: "ES256", kid: "default" },
    { ...base, alg: "none" },
    { ...base, alg: "HS256" },
    { ...base, jku: "https://evil.example/keys" },
    { ...base, jwk: {} },
    { ...base, kid: "a/b" },
    { ...base, kid: 1 },
  ]) {
    assert.equal(
      await reason(verifier.verify(forge(h), requirement)),
      "malformed",
    );
  }
});

test("rejects a legitimately signed token with a wrong typ", async () => {
  const { verifier } = setup();
  const { CompactSign, importPKCS8 } = await import("jose");
  const key = await importPKCS8(gw.privateKeyPem, "ES256");
  const payload = {
    caller: "api-gateway",
    audience: "organization-service",
    scopes: ["organization:read-membership"],
    expiresAt: 1_000_000_060,
  };
  const token = await new CompactSign(
    new TextEncoder().encode(JSON.stringify(payload)),
  )
    .setProtectedHeader({ alg: "ES256", kid: "default", typ: "JWT" })
    .sign(key);
  assert.equal(await reason(verifier.verify(token, requirement)), "malformed");
});

test("rejects a key list that is empty, too long or has duplicate kids", () => {
  const entry = (kid: string) => ({ kid, publicKey: gw.publicKeyPem });
  for (const list of [
    [],
    [entry("a"), entry("b"), entry("c")],
    [entry("a"), entry("a")],
    [entry("bad kid")],
  ]) {
    assert.throws(
      () =>
        new JwtServiceIdentityVerifier({ publicKeys: { "api-gateway": list } }),
      RangeError,
    );
  }
});
