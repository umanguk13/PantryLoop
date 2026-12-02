import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  InMemoryServiceIdentityVerifier,
} from "@pantryloop/backend-common";
import { createReadActiveReservation } from "../src/modules/reservation/application/read-active-reservation.ts";
import { PLATFORM_ADMIN_BYPASS } from "../src/modules/reservation/infrastructure/prisma/access.ts";
import { createInternalRouter } from "../src/modules/reservation/presentation/internal.router.ts";
import {
  createInternalAuth,
  INTERNAL_SCOPES,
} from "../src/modules/reservation/presentation/middleware/internal-auth.middleware.ts";

// PL-007 task 14.3: API-002, SEC-005, OD-09.

const NOW = 1_000;
const DONATION = "66666666-6666-4666-8666-666666666666";
const NO_ACTIVE = "77777777-7777-4777-8777-777777777777";
const RESERVATION_ID = "33333333-3333-4333-8333-333333333333";
const NGO_ORG = "22222222-2222-4222-8222-222222222222";
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const userToken = `${b64({ alg: "HS256" })}.${b64({ sub: "u1", aud: "authenticated", role: "authenticated" })}.sig`;

async function withServer<T>(
  fn: (get: (path: string, token?: string) => Promise<Response>) => Promise<T>,
): Promise<T> {
  const verifier = new InMemoryServiceIdentityVerifier(() => NOW);
  const base = {
    caller: "fulfillment-service",
    audience: "reservation-service",
    scopes: [INTERNAL_SCOPES.readSnapshot],
    expiresAt: 5_000,
  };
  verifier.issue("good", base);
  verifier.issue("other-aud", { ...base, audience: "donation-service" });
  verifier.issue("wrong-scope", { ...base, scopes: ["donation:read"] });
  verifier.issue("expired", { ...base, expiresAt: 500 });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createInternalRouter({
      internalAuth: createInternalAuth({ verifier }),
      readActiveReservation: createReadActiveReservation({
        access: PLATFORM_ADMIN_BYPASS,
        reader: {
          findActiveByDonation: (_access, donationId) =>
            Promise.resolve(
              donationId === DONATION
                ? {
                    id: RESERVATION_ID,
                    status: "ACCEPTED",
                    ngoOrganizationId: NGO_ORG,
                    fulfillmentMode: "DELIVERY_PARTNER",
                    version: 3,
                    // Extra row fields must never reach the response.
                    donorOrganizationId: "secret-donor",
                    reason: "secret-reason",
                  }
                : null,
            ),
        },
      }),
    }),
  );
  app.use(
    errorHandler(
      createLogger({
        service: "reservation-service",
        level: "error",
        write: () => undefined,
      }),
    ),
  );
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  try {
    return await fn((path, token) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      }),
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

const path = (id: string) => `/internal/v1/reservations/${id}/active`;

test("valid service token returns only the allowlisted snapshot fields, no-store", async () => {
  await withServer(async (get) => {
    const res = await get(path(DONATION), "good");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const text = await res.text();
    assert.deepEqual(JSON.parse(text), {
      reservationId: RESERVATION_ID,
      status: "ACCEPTED",
      ngoOrganizationId: NGO_ORG,
      fulfillmentMode: "DELIVERY_PARTNER",
      aggregateVersion: 3,
    });
    assert.doesNotMatch(text, /secret/);
  });
});

test("no active reservation gives 404 NOT_FOUND", async () => {
  await withServer(async (get) => {
    const res = await get(path(NO_ACTIVE), "good");
    assert.equal(res.status, 404);
    assert.match(await res.text(), /NOT_FOUND/);
  });
});

test("a malformed donation id gives 400 VALIDATION_FAILED", async () => {
  await withServer(async (get) => {
    const res = await get(path("not-a-uuid"), "good");
    assert.equal(res.status, 400);
    assert.match(await res.text(), /VALIDATION_FAILED/);
  });
});

test("a user token is rejected with 403 and no data", async () => {
  await withServer(async (get) => {
    const res = await get(path(DONATION), userToken);
    assert.equal(res.status, 403);
    const text = await res.text();
    assert.match(text, /FORBIDDEN/);
    assert.doesNotMatch(text, new RegExp(RESERVATION_ID));
  });
});

test("wrong audience and wrong scope give 403, missing, expired and unknown tokens give 401", async () => {
  await withServer(async (get) => {
    for (const t of ["other-aud", "wrong-scope"]) {
      assert.equal((await get(path(DONATION), t)).status, 403, t);
    }
    for (const t of [undefined, "expired", "garbage"]) {
      const res = await get(path(DONATION), t);
      assert.equal(res.status, 401, String(t));
      assert.doesNotMatch(await res.text(), new RegExp(RESERVATION_ID));
    }
  });
});
