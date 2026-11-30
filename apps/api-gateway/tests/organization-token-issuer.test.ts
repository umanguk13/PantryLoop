import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  JwtServiceIdentityVerifier,
  ServiceIdentitySigner,
} from "@pantryloop/backend-common";
import { SERVICE_SCOPE_CATALOG } from "@pantryloop/contracts";
import {
  GatewayTokenPolicyError,
  OrganizationTokenIssuer,
  assertAllowedGatewayTokenRequest,
} from "../src/clients/organization-token-issuer.ts";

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

const NOW_MS = 1_900_000_000_000;

describe("OrganizationTokenIssuer (R57)", () => {
  const signer = new ServiceIdentitySigner({
    privateKeyPem,
    now: () => NOW_MS,
  });
  const verifier = new JwtServiceIdentityVerifier({
    publicKeys: { "api-gateway": publicKeyPem },
    now: () => NOW_MS,
  });

  test("signs caller api-gateway, audience organization-service, one scope, TTL from config", async () => {
    const token = await new OrganizationTokenIssuer({
      signer,
      ttlSeconds: 45,
    }).issue();
    const payload = JSON.parse(
      Buffer.from(token.split(".")[1] as string, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    assert.deepEqual(payload, {
      caller: "api-gateway",
      audience: "organization-service",
      scopes: ["organization:read-membership"],
      expiresAt: NOW_MS / 1000 + 45,
    });
    const identity = await verifier.verify(token, {
      audience: "organization-service",
      scopes: ["organization:read-membership"],
    });
    assert.equal(identity.caller, "api-gateway");
  });

  test("rejects any other audience or scope request at startup", () => {
    const bad = [
      {
        audience: "donation-service",
        scopes: ["organization:read-membership"],
      },
      { audience: "organization-service", scopes: ["donation:read-snapshot"] },
      {
        audience: "organization-service",
        scopes: ["organization:read-snapshot"],
      },
      {
        audience: "organization-service",
        scopes: ["organization:read-membership", "audit:read-bulk"],
      },
      { audience: "organization-service", scopes: [] },
    ];
    for (const request of bad) {
      assert.throws(
        () => assertAllowedGatewayTokenRequest(request),
        GatewayTokenPolicyError,
      );
      assert.throws(
        () => new OrganizationTokenIssuer({ signer, ttlSeconds: 30, request }),
        GatewayTokenPolicyError,
      );
    }
  });

  test("rejects a TTL outside 1..3600 or non-integer", () => {
    for (const ttlSeconds of [0, -1, 3601, 1.5, Number.NaN]) {
      assert.throws(
        () => new OrganizationTokenIssuer({ signer, ttlSeconds }),
        GatewayTokenPolicyError,
      );
    }
  });

  test("issue ignores any argument and cannot be steered to another audience", async () => {
    const issuer = new OrganizationTokenIssuer({ signer, ttlSeconds: 30 });
    const token = await (
      issuer.issue as unknown as (a: unknown) => Promise<string>
    )({ audience: "donation-service", scopes: ["audit:read-bulk"] });
    await assert.rejects(
      verifier.verify(token, {
        audience: "donation-service",
        scopes: ["audit:read-bulk"],
      }),
    );
  });

  test("the Gateway holds exactly one catalogued scope", () => {
    const held = SERVICE_SCOPE_CATALOG.scopes.filter((s) =>
      s.callers.includes("api-gateway"),
    );
    assert.deepEqual(
      held.map((s) => s.scope),
      ["organization:read-membership"],
    );
  });
});

describe("Gateway source signs tokens only through OrganizationTokenIssuer", () => {
  const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  function* files(dir: string): Generator<string> {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) yield* files(full);
      else if (full.endsWith(".ts")) yield full;
    }
  }

  test("only app.ts constructs a signer and only the issuer calls sign", () => {
    for (const file of files(srcDir)) {
      const text = readFileSync(file, "utf8");
      const normalized = file.replaceAll("\\", "/");
      if (/new ServiceIdentitySigner\(/.test(text)) {
        assert.ok(
          normalized.endsWith("/src/app.ts"),
          `${file} builds a signer`,
        );
      }
      if (/\.sign\(/.test(text)) {
        assert.ok(
          normalized.endsWith("/clients/organization-token-issuer.ts"),
          `${file} signs a token`,
        );
      }
    }
  });
});
