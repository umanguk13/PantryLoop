import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import { createReserve } from "../../src/modules/reservation/application/reserve.ts";
import { StubDonationServiceClient } from "../../src/modules/reservation/infrastructure/clients/donation-service-client.ts";
import { StubMatchingServiceClient } from "../../src/modules/reservation/infrastructure/clients/matching-service-client.ts";
import { StubOrganizationServiceClient } from "../../src/modules/reservation/infrastructure/clients/organization-service-client.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import { createReservationsRouter } from "../../src/modules/reservation/presentation/reservations.router.ts";
import {
  RT_URL,
  SKIP_REASON,
  connect,
  countRows,
  type DbClient,
} from "../integration/db.ts";
import { createPrisma, createUnitOfWork } from "../integration/harness.ts";

// PL-007 task 7.3 (AC-002, FR-002, FR-003): concurrent POST /api/v1/reservations against the real database.
// The stub clients let every NGO pass eligibility, so the partial unique index on active reservations is
// the only thing that decides the winner. Each scenario repeats for several rounds, each with a fresh
// donation, to flush races. reservation_rt cannot delete rows, so rounds leave their rows in place.

const ROUNDS = 5;
const MANY = 8;

interface Reply {
  readonly status: number;
  readonly body: { id?: string; status?: string; error?: { code?: string } };
}

describe(
  "reserve concurrency (real database, HTTP)",
  { skip: SKIP_REASON },
  () => {
    let prisma: PrismaClient;
    let pg: DbClient;
    let server: Server;
    let base: string;
    let auth: TestAuthProvider;
    let donation: StubDonationServiceClient;
    let organization: StubOrganizationServiceClient;

    before(async () => {
      prisma = createPrisma();
      pg = await connect(RT_URL as string);
      auth = await TestAuthProvider.create();
      donation = new StubDonationServiceClient([]);
      organization = new StubOrganizationServiceClient([]);
      const reserve = createReserve({
        unitOfWork: createUnitOfWork(prisma),
        donation,
        organization,
        matching: new StubMatchingServiceClient(),
      });
      const logger = createLogger({
        service: "reservation-service",
        level: "error",
        write: () => undefined,
      });
      const app = express();
      app.use(correlationIdMiddleware());
      app.use(
        createReservationsRouter({
          auth: {
            authProvider: auth,
            accounts: {
              getAccountContext: () =>
                Promise.resolve({
                  accountStatus: "ACTIVE" as const,
                  platformRoles: [],
                }),
            },
          },
          reserve,
        }),
      );
      app.use(errorHandler(logger));
      server = await new Promise<Server>((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
      });
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    after(async () => {
      server?.closeAllConnections();
      await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
      await pg?.end();
      await prisma?.$disconnect();
    });

    /** A fresh donation and `count` NGOs, each with its own organization and user. */
    function scenario(count: number) {
      const donationId = randomUUID();
      const donorOrg = randomUUID();
      donation.set({
        donationId,
        donorOrganizationId: donorOrg,
        status: "PUBLISHED",
        collectionDeadline: new Date(Date.now() + 86_400_000).toISOString(),
        quantity: 10,
        unit: "kg",
        aggregateVersion: 1,
      });
      const ngos = Array.from({ length: count }, () => {
        const organizationId = randomUUID();
        organization.set({
          organizationId,
          organizationType: "NGO",
          verificationStatus: "VERIFIED",
          callerMembership: { active: true, role: "NGO_ADMIN" },
          capabilityVersion: 1,
          serviceAreas: [],
          aggregateVersion: 1,
        });
        return { organizationId, userId: randomUUID() };
      });
      return { donationId, ngos };
    }

    async function post(
      ngo: { organizationId: string; userId: string },
      donationId: string,
      key: string,
    ): Promise<Reply> {
      const token = await auth.issueToken({ sub: ngo.userId });
      const res = await fetch(`${base}/api/v1/reservations`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "idempotency-key": key,
        },
        body: JSON.stringify({
          donationId,
          organizationId: ngo.organizationId,
          fulfillmentMode: "DELIVERY_PARTNER",
        }),
      });
      return { status: res.status, body: (await res.json()) as Reply["body"] };
    }

    const activeRows = (donationId: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.reservation WHERE donation_id = $1 AND status IN ('RESERVED','ACCEPTED')",
        donationId,
      );
    const allRows = (donationId: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.reservation WHERE donation_id = $1",
        donationId,
      );
    const outboxRows = (reservationId: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.outbox WHERE event_type = 'DonationReserved' AND payload->>'aggregateId' = $1",
        reservationId,
      );

    test("AC-002: two concurrent requests from different NGOs give exactly one 201 and one 409 DONATION_ALREADY_RESERVED", async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const { donationId, ngos } = scenario(2);
        const replies = await Promise.all(
          ngos.map((ngo) => post(ngo, donationId, randomUUID())),
        );
        const created = replies.filter((r) => r.status === 201);
        const lost = replies.filter((r) => r.status === 409);
        assert.equal(
          created.length,
          1,
          `round ${round}: ${JSON.stringify(replies)}`,
        );
        assert.equal(
          lost.length,
          1,
          `round ${round}: ${JSON.stringify(replies)}`,
        );
        assert.equal(lost[0]?.body.error?.code, "DONATION_ALREADY_RESERVED");
        assert.equal(await activeRows(donationId), 1);
        assert.equal(await allRows(donationId), 1);
        assert.equal(await outboxRows(created[0]?.body.id as string), 1);
      }
    });

    test(`AC-002: ${MANY} concurrent requests give exactly one 201, ${MANY - 1} 409s and one active reservation`, async () => {
      for (let round = 0; round < 3; round++) {
        const { donationId, ngos } = scenario(MANY);
        const replies = await Promise.all(
          ngos.map((ngo) => post(ngo, donationId, randomUUID())),
        );
        const created = replies.filter((r) => r.status === 201);
        const lost = replies.filter((r) => r.status === 409);
        assert.equal(
          created.length,
          1,
          `round ${round}: ${JSON.stringify(replies)}`,
        );
        assert.equal(
          lost.length,
          MANY - 1,
          `round ${round}: ${JSON.stringify(replies)}`,
        );
        for (const r of lost) {
          assert.equal(r.body.error?.code, "DONATION_ALREADY_RESERVED");
        }
        assert.equal(await activeRows(donationId), 1);
        assert.equal(await allRows(donationId), 1);
        assert.equal(await outboxRows(created[0]?.body.id as string), 1);
      }
    });

    test("AC-002/FR-009: concurrent requests with the same Idempotency-Key create one reservation and return the same response", async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const { donationId, ngos } = scenario(1);
        const ngo = ngos[0] as (typeof ngos)[number];
        const key = randomUUID();
        const replies = await Promise.all(
          Array.from({ length: 4 }, () => post(ngo, donationId, key)),
        );
        for (const r of replies) {
          assert.equal(
            r.status,
            201,
            `round ${round}: ${JSON.stringify(replies)}`,
          );
        }
        assert.deepEqual(
          replies.map((r) => r.body),
          replies.map(() => replies[0]?.body),
        );
        assert.equal(await allRows(donationId), 1);
        assert.equal(await activeRows(donationId), 1);
        assert.equal(await outboxRows(replies[0]?.body.id as string), 1);
        assert.equal(
          await countRows(
            pg,
            "SELECT count(*) AS n FROM reservation.idempotency_record WHERE user_id = $1 AND key = $2",
            ngo.userId,
            key,
          ),
          1,
        );
      }
    });
  },
);
