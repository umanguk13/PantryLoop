import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import {
  JwtServiceIdentityVerifier,
  loadConfig,
} from "@pantryloop/backend-common";
import fc from "fast-check";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { createOwnerClients } from "../../src/modules/fulfillment/infrastructure/clients/index.ts";

const keys = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const config = loadConfig(serviceConfigSchema, {
  SERVICE_NAME: "fulfillment-service",
  PORT: "3005",
  NODE_ENV: "test",
  SERVICE_IDENTITY_PRIVATE_KEY: keys.privateKey,
  INTERNAL_TOKEN_TTL_SECONDS: "60",
  ORGANIZATION_SERVICE_URL: "http://organization.test",
  DONATION_SERVICE_URL: "http://donation.test",
  RESERVATION_SERVICE_URL: "http://reservation.test",
  FULFILLMENT_ORGANIZATION_TOKEN_AUDIENCE: "organization-service",
  FULFILLMENT_DONATION_TOKEN_AUDIENCE: "donation-service",
  FULFILLMENT_RESERVATION_TOKEN_AUDIENCE: "reservation-service",
});
const verifier = new JwtServiceIdentityVerifier({
  publicKeys: { "fulfillment-service": keys.publicKey },
});
const donation = {
  id: "d",
  version: 3,
  donorOrganizationId: "donor",
  currentQuantity: 4.5,
  currentUnitCode: "kg",
  exactAddress: "must-not-leak",
};

test("owner routes use separately scoped signed identities and allowlisted snapshots", async () => {
  const seen: string[] = [];
  const clients = createOwnerClients(config, {
    fetchImpl: async (url, init) => {
      const target = new URL(String(url));
      const token =
        new Headers(init?.headers).get("authorization")?.slice(7) ?? "";
      const isOrg = target.hostname === "organization.test";
      const isReservation = target.hostname === "reservation.test";
      await verifier.verify(token, {
        audience: isOrg
          ? "organization-service"
          : isReservation
            ? "reservation-service"
            : "donation-service",
        scopes: [
          isOrg
            ? "organization:read-membership"
            : isReservation
              ? "reservation:read-snapshot"
              : "donation:read-snapshot",
        ],
      });
      seen.push(target.pathname);
      const body = isOrg
        ? {
            accountStatus: "ACTIVE",
            platformRoles: ["PLATFORM_ADMIN"],
            memberships: [
              {
                organizationId: "org",
                organizationType: "NGO",
                organizationStatus: "VERIFIED",
                role: "NGO_ADMIN",
                address: "private",
              },
            ],
          }
        : isReservation
          ? {
              reservationId: "r",
              status: "ACCEPTED",
              ngoOrganizationId: "org",
              fulfillmentMode: "NGO_SELF_PICKUP",
              aggregateVersion: 2,
            }
          : donation;
      return Response.json(body);
    },
  });
  assert.deepEqual(await clients.account("user"), {
    active: true,
    platformAdmin: true,
  });
  assert.deepEqual(await clients.memberships("user"), [
    {
      organizationId: "org",
      organizationType: "NGO",
      organizationStatus: "VERIFIED",
      role: "NGO_ADMIN",
      status: "ACTIVE",
    },
  ]);
  assert.deepEqual(await clients.donation("d"), {
    donationId: "d",
    donorOrganizationId: "donor",
    quantity: "4.5",
    unitCode: "kg",
    aggregateVersion: 3,
  });
  assert.equal((await clients.reservation("d"))?.donorOrganizationId, "donor");
  assert.ok(seen.includes("/internal/v1/reservations/d/active"));
});

test("invalid responses and mismatched donation identities fail closed", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(fc.jsonValue(), fc.constant({ ...donation, id: "another" })),
      async (body) => {
        const clients = createOwnerClients(config, {
          fetchImpl: async () => Response.json(body),
        });
        await assert.rejects(clients.donation("d"), {
          code: "UPSTREAM_UNAVAILABLE",
          status: 503,
        });
      },
    ),
    { numRuns: 100 },
  );
  const unavailable = createOwnerClients(config, {
    fetchImpl: async () => {
      throw new Error("private upstream detail");
    },
  });
  await assert.rejects(unavailable.donation("d"), {
    code: "UPSTREAM_UNAVAILABLE",
  });
});

test("reservation 404 maps to null; location calls are gated and never guessed", async () => {
  let calls = 0;
  const clients = createOwnerClients(config, {
    fetchImpl: async () => {
      calls++;
      return new Response(null, { status: 404 });
    },
  });
  assert.equal(await clients.reservation("d"), null);
  await assert.rejects(clients.privatePickup("d", "grant"), {
    code: "UPSTREAM_UNAVAILABLE",
  });
  await assert.rejects(clients.privateDropoff("org", "grant"), {
    code: "UPSTREAM_UNAVAILABLE",
  });
  assert.equal(calls, 1);
});

test("explicit pickup opt-in uses private scope, opaque grant, and masks extra data", async () => {
  const clients = createOwnerClients(config, {
    allowPrivateLocation: true,
    fetchImpl: async (url, init) => {
      const target = new URL(String(url));
      assert.equal(
        target.pathname,
        "/internal/v1/donations/d/private-location",
      );
      assert.equal(target.searchParams.get("purposeRef"), "grant");
      const token =
        new Headers(init?.headers).get("authorization")?.slice(7) ?? "";
      await verifier.verify(token, {
        audience: "donation-service",
        scopes: ["location:read-private"],
      });
      return Response.json({
        donationId: "d",
        exactAddress: "synthetic",
        exactLat: 1,
        exactLng: 2,
        pickupInstructions: null,
        extra: "masked",
      });
    },
  });
  assert.deepEqual(await clients.privatePickup("d", "grant"), {
    donationId: "d",
    exactAddress: "synthetic",
    exactLat: 1,
    exactLng: 2,
    pickupInstructions: null,
  });
  await assert.rejects(clients.privateDropoff("org", "grant"), {
    code: "UPSTREAM_UNAVAILABLE",
  });
});
