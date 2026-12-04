import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { JwtServiceIdentityVerifier } from "@pantryloop/backend-common";
import { HttpMembershipSnapshotReader } from "../src/modules/notification/infrastructure/organization/http-membership-snapshot-reader.ts";

test("membership reader signs the required service identity and validates the response", async () => {
  const keys = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const verifier = new JwtServiceIdentityVerifier({
    publicKeys: { "notification-service": keys.publicKey },
  });
  let validResponse = true;
  const server = createServer((request, response) => {
    const token = request.headers.authorization?.replace(/^Bearer /, "");
    if (
      !token ||
      request.url !== "/internal/v1/users/user-1/membership-snapshot"
    ) {
      response.writeHead(401).end();
      return;
    }
    verifier
      .verify(token, {
        audience: "organization-service",
        scopes: ["organization:read-membership"],
      })
      .then(
        () => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify(
              validResponse
                ? {
                    accountStatus: "ACTIVE",
                    memberships: [
                      { organizationId: "org-1", role: "NGO_ADMIN" },
                    ],
                  }
                : {
                    accountStatus: "ACTIVE",
                    memberships: [{ organizationId: "org-1", role: "UNKNOWN" }],
                  },
            ),
          );
        },
        () => response.writeHead(401).end(),
      );
  });
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test address.");
    const reader = new HttpMembershipSnapshotReader({
      baseUrl: `http://127.0.0.1:${address.port}`,
      privateKeyPem: keys.privateKey,
      tokenTtlSeconds: 30,
    });
    assert.deepEqual(await reader.getMembershipSnapshot("user-1"), {
      accountStatus: "ACTIVE",
      memberships: [{ organizationId: "org-1", role: "NGO_ADMIN" }],
    });
    validResponse = false;
    await assert.rejects(reader.getMembershipSnapshot("user-1"), {
      code: "UPSTREAM_UNAVAILABLE",
      status: 503,
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
