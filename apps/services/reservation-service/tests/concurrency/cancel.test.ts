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
import acceptedSchema from "@pantryloop/contracts/events/ReservationAccepted.v1.schema.json" with { type: "json" };
import cancelledSchema from "@pantryloop/contracts/events/ReservationCancelled.v1.schema.json" with { type: "json" };
import auditSchema from "@pantryloop/contracts/events/AuditEventRecorded.v1.schema.json" with { type: "json" };
import reservedSchema from "@pantryloop/contracts/events/DonationReserved.v1.schema.json" with { type: "json" };
import { createAccept } from "../../src/modules/reservation/application/accept.ts";
import { createCancel } from "../../src/modules/reservation/application/cancel.ts";
import {
  createReserve,
  type ReserveInput,
} from "../../src/modules/reservation/application/reserve.ts";
import { StubDonationServiceClient } from "../../src/modules/reservation/infrastructure/clients/donation-service-client.ts";
import { StubMatchingServiceClient } from "../../src/modules/reservation/infrastructure/clients/matching-service-client.ts";
import { StubOrganizationServiceClient } from "../../src/modules/reservation/infrastructure/clients/organization-service-client.ts";
import { createAuditWriter } from "../../src/modules/reservation/infrastructure/audit/audit-writer.ts";
import {
  compilePayloadValidators,
  createOutboxWriter,
} from "../../src/modules/reservation/infrastructure/outbox/outbox-writer.ts";
import {
  asTransactionalClient,
  type ReservationTx,
} from "../../src/modules/reservation/infrastructure/prisma/client.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import {
  createReservationRepositories,
  type ReservationRepositories,
} from "../../src/modules/reservation/infrastructure/prisma/repositories.ts";
import { UnitOfWork } from "../../src/modules/reservation/infrastructure/prisma/unit-of-work.ts";
import { createAcceptRouter } from "../../src/modules/reservation/presentation/accept.router.ts";
import { createCancelRouter } from "../../src/modules/reservation/presentation/cancel.router.ts";
import {
  RT_URL,
  SKIP_REASON,
  connect,
  countRows,
  queryOne,
  type DbClient,
} from "../integration/db.ts";
import { buildAuditEvent, createPrisma } from "../integration/harness.ts";

// PL-007 task 10.2 (AC-013, FR-044): concurrent POST /api/v1/reservations/{id}/cancel against the real
// database, through createCancelRouter. The guarded `UPDATE ... WHERE status IN (...)` decides the winner.
// Each scenario repeats for several rounds, each with a fresh reservation. reservation_rt cannot delete
// history rows, so rounds leave their rows in place, keyed by random IDs.

const ROUNDS = 6;

interface Reply {
  readonly status: number;
  readonly body: { status?: string; error?: { code?: string } };
}

describe(
  "cancel concurrency (real database, HTTP)",
  { skip: SKIP_REASON },
  () => {
    let prisma: PrismaClient;
    let pg: DbClient;
    let server: Server;
    let base: string;
    let auth: TestAuthProvider;
    let uow: UnitOfWork<ReservationRepositories, ReservationTx>;
    const members = new Map<string, string>();

    before(async () => {
      prisma = createPrisma();
      pg = await connect(RT_URL as string);
      auth = await TestAuthProvider.create();
      const validators = compilePayloadValidators({
        AuditEventRecorded: auditSchema,
        DonationReserved: reservedSchema,
        ReservationAccepted: acceptedSchema,
        ReservationCancelled: cancelledSchema,
      });
      uow = new UnitOfWork<ReservationRepositories, ReservationTx>({
        client: asTransactionalClient(prisma),
        factories: {
          repositories: createReservationRepositories,
          outbox: (tx) => createOutboxWriter(tx, { validators }),
          audit: (tx) =>
            createAuditWriter(tx, createOutboxWriter(tx, { validators }), {
              buildAuditEvent,
            }),
        },
      });
      const authDeps = {
        authProvider: auth,
        accounts: {
          getAccountContext: () =>
            Promise.resolve({
              accountStatus: "ACTIVE" as const,
              platformRoles: [],
            }),
        },
      };
      const scope = {
        reservations: {
          findParties: async (id: string) => {
            const [row] = await prisma.$queryRawUnsafe<
              {
                id: string;
                ngo_organization_id: string;
                donor_organization_id: string;
              }[]
            >(
              "SELECT id, ngo_organization_id, donor_organization_id FROM reservation.reservation WHERE id = $1",
              id,
            );
            return row === undefined
              ? null
              : {
                  reservationId: row.id,
                  ngoOrganizationId: row.ngo_organization_id,
                  donorOrganizationId: row.donor_organization_id,
                };
          },
        },
        organizations: {
          checkMembership: (organizationId: string, userId: string) =>
            Promise.resolve({
              active: members.get(userId) === organizationId,
              role: null,
            } as never),
        },
        audit: { record: () => Promise.resolve() },
      };
      const logger = createLogger({
        service: "reservation-service",
        level: "error",
        write: () => undefined,
      });
      const app = express();
      app.use(correlationIdMiddleware());
      app.use(
        createCancelRouter({
          auth: authDeps,
          scope,
          cancel: createCancel({ unitOfWork: uow }),
        }),
      );
      app.use(
        createAcceptRouter({
          auth: authDeps,
          scope,
          accept: createAccept({ unitOfWork: uow }),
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

    /** Creates a RESERVED reservation through the real reserve use case. */
    async function reserved(
      fulfillmentMode: ReserveInput["fulfillmentMode"] = "NGO_SELF_PICKUP",
    ) {
      const donationId = randomUUID();
      const ngoOrg = randomUUID();
      const donorOrg = randomUUID();
      const ngoUser = randomUUID();
      const donorUser = randomUUID();
      members.set(ngoUser, ngoOrg);
      members.set(donorUser, donorOrg);
      const reserve = createReserve({
        unitOfWork: uow,
        donation: new StubDonationServiceClient([
          {
            donationId,
            donorOrganizationId: donorOrg,
            status: "PUBLISHED",
            collectionDeadline: new Date(Date.now() + 86_400_000).toISOString(),
            quantity: 10,
            unit: "kg",
            aggregateVersion: 3,
          },
        ]),
        organization: new StubOrganizationServiceClient([
          {
            organizationId: ngoOrg,
            organizationType: "NGO",
            verificationStatus: "VERIFIED",
            callerMembership: { active: true, role: "NGO_ADMIN" },
            capabilityVersion: 1,
            serviceAreas: [],
            aggregateVersion: 1,
          },
        ]),
        matching: new StubMatchingServiceClient(),
      });
      const result = await reserve({
        donationId,
        organizationId: ngoOrg,
        fulfillmentMode,
        idempotencyKey: randomUUID(),
        callerUserId: ngoUser,
      });
      const id = (result.body as { id: string }).id;
      return { id, ngoUser, donorUser };
    }

    async function call(
      user: string,
      id: string,
      action: "cancel" | "accept",
    ): Promise<Reply> {
      const token = await auth.issueToken({ sub: user });
      const res = await fetch(`${base}/api/v1/reservations/${id}/${action}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...(action === "accept" ? { "idempotency-key": randomUUID() } : {}),
        },
        ...(action === "cancel"
          ? { body: JSON.stringify({ reason: "concurrency test" }) }
          : {}),
      });
      return { status: res.status, body: (await res.json()) as Reply["body"] };
    }

    const cancel = (user: string, id: string) => call(user, id, "cancel");

    const historyRows = (id: string, toStatus: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.status_history WHERE reservation_id = $1 AND to_status = $2",
        id,
        toStatus,
      );
    const outboxRows = (id: string, type: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.outbox WHERE event_type = $1 AND payload->>'aggregateId' = $2",
        type,
        id,
      );
    const auditRows = (id: string, action: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.audit_event WHERE action = $1 AND resource = $2",
        action,
        `reservation:${id}`,
      );
    const stateOf = (id: string) =>
      queryOne<{ status: string; version: number }>(
        pg,
        "SELECT status, version FROM reservation.reservation WHERE id = $1",
        [id],
      );

    /** Exactly one 200, every other reply a 409 INVALID_STATE_TRANSITION, one of each side effect. */
    async function assertOneWinner(
      id: string,
      replies: Reply[],
      round: number,
    ) {
      const msg = `round ${round}: ${JSON.stringify(replies)}`;
      const won = replies.filter((r) => r.status === 200);
      const lost = replies.filter((r) => r.status !== 200);
      assert.equal(won.length, 1, msg);
      assert.equal(won[0]?.body.status, "CANCELLED", msg);
      for (const r of lost) {
        assert.equal(r.status, 409, msg);
        assert.equal(r.body.error?.code, "INVALID_STATE_TRANSITION", msg);
      }
      assert.deepEqual(await stateOf(id), { status: "CANCELLED", version: 2 });
      assert.equal(await historyRows(id, "CANCELLED"), 1, msg);
      assert.equal(await outboxRows(id, "ReservationCancelled"), 1, msg);
      assert.equal(await auditRows(id, "reservation.cancel"), 1, msg);
    }

    for (const [label, count] of [
      ["two", 2],
      ["eight", 8],
    ] as const) {
      test(`AC-013: ${label} concurrent NGO cancellations give exactly one 200 and the rest 409 INVALID_STATE_TRANSITION`, async () => {
        for (let round = 0; round < ROUNDS; round++) {
          const r = await reserved();
          const replies = await Promise.all(
            Array.from({ length: count }, () => cancel(r.ngoUser, r.id)),
          );
          await assertOneWinner(r.id, replies, round);
        }
      });
    }

    test("AC-013: concurrent cancellations of an ACCEPTED reservation give exactly one 200", async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const r = await reserved("DELIVERY_PARTNER");
        const accepted = await call(r.ngoUser, r.id, "accept");
        assert.equal(accepted.status, 200, JSON.stringify(accepted));
        const replies = await Promise.all([
          cancel(r.ngoUser, r.id),
          cancel(r.donorUser, r.id),
          cancel(r.ngoUser, r.id),
        ]);
        const msg = `round ${round}: ${JSON.stringify(replies)}`;
        assert.equal(replies.filter((x) => x.status === 200).length, 1, msg);
        for (const x of replies.filter((y) => y.status !== 200)) {
          assert.equal(x.status, 409, msg);
          assert.equal(x.body.error?.code, "INVALID_STATE_TRANSITION", msg);
        }
        assert.equal(await historyRows(r.id, "CANCELLED"), 1, msg);
        assert.equal(await outboxRows(r.id, "ReservationCancelled"), 1, msg);
        assert.equal((await stateOf(r.id))?.status, "CANCELLED");
      }
    });

    test("AC-013: NGO and donor cancelling at once give one 200 and one 409, recorded for the winning side only", async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const r = await reserved();
        const replies = await Promise.all([
          cancel(r.ngoUser, r.id),
          cancel(r.donorUser, r.id),
        ]);
        await assertOneWinner(r.id, replies, round);
        const winnerIndex = replies.findIndex((x) => x.status === 200);
        const winner = winnerIndex === 0 ? r.ngoUser : r.donorUser;
        const history = await queryOne<{ actor: string; from_status: string }>(
          pg,
          "SELECT actor, from_status FROM reservation.status_history WHERE reservation_id = $1 AND to_status = 'CANCELLED'",
          [r.id],
        );
        assert.equal(history?.actor, winner);
        assert.equal(history?.from_status, "RESERVED");
        const event = await queryOne<{ cancelled_by: string }>(
          pg,
          "SELECT payload->'payload'->>'cancelledBy' AS cancelled_by FROM reservation.outbox WHERE event_type = 'ReservationCancelled' AND payload->>'aggregateId' = $1",
          [r.id],
        );
        assert.equal(event?.cancelled_by, winnerIndex === 0 ? "NGO" : "DONOR");
      }
    });

    test("AC-013: cancel racing accept leaves one consistent outcome with no duplicate or orphaned effects", async () => {
      const outcomes = new Set<string>();
      for (let round = 0; round < ROUNDS * 2; round++) {
        const r = await reserved("DELIVERY_PARTNER");
        const [c, a] = await Promise.all([
          cancel(r.donorUser, r.id),
          call(r.ngoUser, r.id, "accept"),
        ]);
        const msg = `round ${round}: cancel=${JSON.stringify(c)} accept=${JSON.stringify(a)}`;
        for (const x of [c, a]) {
          assert.ok(x.status === 200 || x.status === 409, msg);
          if (x.status === 409) {
            assert.equal(x.body.error?.code, "INVALID_STATE_TRANSITION", msg);
          }
        }
        // Cancel is legal from RESERVED and ACCEPTED, so it can only lose to an accept that commits
        // between its read and its guarded update. Accept can lose to a cancel.
        assert.ok(c.status === 200 || a.status === 200, msg);
        const finalStatus = (await stateOf(r.id))?.status;
        assert.equal(
          finalStatus,
          c.status === 200 ? "CANCELLED" : "ACCEPTED",
          msg,
        );
        assert.equal(
          await historyRows(r.id, "CANCELLED"),
          c.status === 200 ? 1 : 0,
          msg,
        );
        assert.equal(
          await historyRows(r.id, "ACCEPTED"),
          a.status === 200 ? 1 : 0,
          msg,
        );
        assert.equal(
          await outboxRows(r.id, "ReservationCancelled"),
          c.status === 200 ? 1 : 0,
          msg,
        );
        assert.equal(
          await outboxRows(r.id, "ReservationAccepted"),
          a.status === 200 ? 1 : 0,
          msg,
        );
        // The cancel row records the status it really left.
        if (c.status === 200) {
          const from = await queryOne<{ from_status: string }>(
            pg,
            "SELECT from_status FROM reservation.status_history WHERE reservation_id = $1 AND to_status = 'CANCELLED'",
            [r.id],
          );
          assert.equal(
            from?.from_status,
            a.status === 200 ? "ACCEPTED" : "RESERVED",
            msg,
          );
        }
        outcomes.add(`cancel=${c.status},accept=${a.status}`);
      }
      console.log(
        `cancel-vs-accept outcomes seen: ${[...outcomes].join(" | ")}`,
      );
    });
  },
);
