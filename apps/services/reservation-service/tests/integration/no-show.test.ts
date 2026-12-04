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
import pickupSchema from "@pantryloop/contracts/events/PickupDetailsAuthorized.v1.schema.json" with { type: "json" };
import auditSchema from "@pantryloop/contracts/events/AuditEventRecorded.v1.schema.json" with { type: "json" };
import reservedSchema from "@pantryloop/contracts/events/DonationReserved.v1.schema.json" with { type: "json" };
import { createAccept } from "../../src/modules/reservation/application/accept.ts";
import { createDonorApproval } from "../../src/modules/reservation/application/donor-approval.ts";
import { createReservationTenantScope } from "../../src/modules/reservation/domain/tenant-scope.ts";
import { createNoShow } from "../../src/modules/reservation/application/no-show.ts";
import {
  createResolveAppeal,
  createSubmitAppeal,
} from "../../src/modules/reservation/application/no-show-appeal.ts";
import { createReserve } from "../../src/modules/reservation/application/reserve.ts";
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
import { createNoShowAppealRouter } from "../../src/modules/reservation/presentation/no-show-appeal.router.ts";
import { createNoShowRouter } from "../../src/modules/reservation/presentation/no-show.router.ts";
import {
  RT_URL,
  SKIP_REASON,
  UNIQUE_VIOLATION,
  connect,
  countRows,
  queryOne,
  sqlState,
  type DbClient,
} from "./db.ts";
import { buildAuditEvent, createPrisma } from "./harness.ts";

// PL-007 task 12.3 (AC-015, AC-016, FR-060 to FR-065): no-show and appeal against the real database,
// through the real routers, use cases, repositories, audit writer and outbox writer.
//
// Time: the reservation deadline and the no-show record are created with the database clock, and the use
// cases receive an injected clock, so each scenario moves "now" instead of sleeping.

const PICKUP_WINDOW_MINUTES = 30;
const APPEAL_WINDOW_HOURS = 24;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Reply {
  readonly status: number;
  readonly text: string;
  readonly json: {
    status?: string;
    appealStatus?: string;
    error?: { code?: string };
  };
}

describe(
  "no-show and appeal (real database, HTTP)",
  { skip: SKIP_REASON },
  () => {
    let prisma: PrismaClient;
    let pg: DbClient;
    let server: Server;
    let base: string;
    let auth: TestAuthProvider;
    let uow: UnitOfWork<ReservationRepositories, ReservationTx>;
    const members = new Map<string, string>();
    const ADMIN = randomUUID();
    // Mutable policy and clock so one server covers configured and unset policies.
    const policy: {
      pickupWindowMinutes: number | undefined;
      appealWindowHours: number | undefined;
      now: Date;
    } = {
      pickupWindowMinutes: PICKUP_WINDOW_MINUTES,
      appealWindowHours: APPEAL_WINDOW_HOURS,
      now: new Date(),
    };

    before(async () => {
      prisma = createPrisma();
      pg = await connect(RT_URL as string);
      auth = await TestAuthProvider.create();
      const validators = compilePayloadValidators({
        AuditEventRecorded: auditSchema,
        DonationReserved: reservedSchema,
        ReservationAccepted: acceptedSchema,
        ReservationCancelled: cancelledSchema,
        PickupDetailsAuthorized: pickupSchema,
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
          getAccountContext: (userId: string) =>
            Promise.resolve({
              accountStatus: "ACTIVE" as const,
              platformRoles:
                userId === ADMIN ? ["PLATFORM_ADMIN" as const] : [],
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
              "SELECT id, ngo_organization_id, donor_organization_id FROM reservation.reservation WHERE id = $1::uuid",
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
      const now = (): Date => policy.now;
      // Rebuilt per call so the mutable policy is read at request time.
      const noShow: ReturnType<typeof createNoShow> = (input) =>
        createNoShow({
          unitOfWork: uow,
          pickupWindowMinutes: policy.pickupWindowMinutes,
          now,
        })(input);
      const appealDeps = () => ({
        unitOfWork: uow,
        noShowAppealWindowHours: policy.appealWindowHours,
        now,
      });
      const logger = createLogger({
        service: "reservation-service",
        level: "error",
        write: () => undefined,
      });
      const app = express();
      app.use(correlationIdMiddleware());
      app.use(
        createAcceptRouter({
          auth: authDeps,
          scope,
          accept: createAccept({ unitOfWork: uow }),
        }),
      );
      app.use(createNoShowRouter({ auth: authDeps, scope, noShow }));
      app.use(
        createNoShowAppealRouter({
          auth: authDeps,
          scope,
          submitAppeal: (input) => createSubmitAppeal(appealDeps())(input),
          resolveAppeal: (input) => createResolveAppeal(appealDeps())(input),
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

    /** Creates an ACCEPTED reservation through the real reserve and accept paths. */
    async function accepted(
      fulfillmentMode:
        "NGO_SELF_PICKUP" | "DELIVERY_PARTNER" = "NGO_SELF_PICKUP",
    ) {
      const donationId = randomUUID();
      const ngoOrg = randomUUID();
      const donorOrg = randomUUID();
      const ngoUser = randomUUID();
      const donorUser = randomUUID();
      members.set(ngoUser, ngoOrg);
      members.set(donorUser, donorOrg);
      const deadline = new Date(Date.now() + DAY);
      const reserve = createReserve({
        unitOfWork: uow,
        donation: new StubDonationServiceClient([
          {
            donationId,
            donorOrganizationId: donorOrg,
            status: "PUBLISHED",
            collectionDeadline: deadline.toISOString(),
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
      if (fulfillmentMode === "DELIVERY_PARTNER") {
        const acc = await call("accept", ngoUser, id);
        assert.equal(acc.status, 200, acc.text);
      } else {
        // Self-pickup reservations become ACCEPTED only through donor approval (FR-031).
        const approved = await createDonorApproval({
          unitOfWork: uow,
          consentPolicyVersion: "no-show-test-v1",
        })({
          scope: createReservationTenantScope({
            reservationId: id,
            callerUserId: donorUser,
            actingAs: "DONOR",
            organizationId: donorOrg,
          }),
          approved: true,
        });
        assert.equal(approved.body.status, "ACCEPTED");
      }
      return { id, ngoUser, donorUser, deadline };
    }

    async function call(
      path: "accept" | "no-show" | "no-show/appeal" | "no-show/resolve",
      user: string,
      id: string,
      body?: unknown,
    ): Promise<Reply> {
      const token = await auth.issueToken({ sub: user });
      const res = await fetch(`${base}/api/v1/reservations/${id}/${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...(path === "accept" ? { "idempotency-key": randomUUID() } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      return {
        status: res.status,
        text,
        json: JSON.parse(text) as Reply["json"],
      };
    }

    /** Moves the injected clock past the pickup window. */
    const afterPickupWindow = (deadline: Date): void => {
      policy.now = new Date(
        deadline.getTime() + (PICKUP_WINDOW_MINUTES + 1) * 60_000,
      );
    };

    const recordNoShow = async (
      r: Awaited<ReturnType<typeof accepted>>,
      reason: string,
      user = r.ngoUser,
    ) => {
      afterPickupWindow(r.deadline);
      const res = await call("no-show", user, r.id, { reason });
      assert.equal(res.status, 200, res.text);
      return res;
    };

    const reservationState = (id: string) =>
      queryOne<{ status: string; version: number }>(
        pg,
        "SELECT status, version FROM reservation.reservation WHERE id = $1",
        [id],
      );
    const noShowCount = (id: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.no_show_record WHERE reservation_id = $1",
        id,
      );
    const eventCount = (id: string, type: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.outbox WHERE event_type = $1 AND payload->>'aggregateId' = $2",
        type,
        id,
      );
    const auditCount = (id: string, action: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.audit_event WHERE action = $1 AND resource = $2",
        action,
        `reservation:${id}`,
      );
    const historyCount = (id: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.status_history WHERE reservation_id = $1",
        id,
      );
    const consentCount = (id: string) =>
      countRows(
        pg,
        "SELECT count(*) AS n FROM reservation.consent_record WHERE reservation_id = $1",
        id,
      );
    /** Events and audit rows of one reservation, as text, for leak checks. */
    const emitted = async (id: string): Promise<string> => {
      const events = await pg.query(
        "SELECT payload::text AS t, headers::text AS h FROM reservation.outbox WHERE payload->>'aggregateId' = $1 OR payload::text LIKE '%' || $1 || '%'",
        [id],
      );
      const audits = await pg.query(
        "SELECT actor, action, resource, metadata::text AS m FROM reservation.audit_event WHERE resource = $1",
        [`reservation:${id}`],
      );
      return JSON.stringify([events.rows, audits.rows]);
    };

    test("AC-015, FR-060, FR-061: a no-show creates exactly one record and touches only this reservation's own rows", async () => {
      for (const mode of ["NGO_SELF_PICKUP", "DELIVERY_PARTNER"] as const) {
        const r = await accepted(mode);
        const sibling = await accepted();
        const siblingBefore = await reservationState(sibling.id);
        const before = {
          history: await historyCount(r.id),
          events: await eventCount(r.id, "ReservationCancelled"),
          audits: await auditCount(r.id, "reservation.no_show"),
          consents: await consentCount(r.id),
        };
        assert.equal(await noShowCount(r.id), 0);

        const reason = `nobody came ${randomUUID()}`;
        const res = await recordNoShow(r, reason, r.donorUser);
        assert.equal(res.json.status, "NO_SHOW");

        assert.deepEqual(await reservationState(r.id), {
          status: "NO_SHOW",
          version: 3,
        });
        assert.equal(await noShowCount(r.id), 1);
        const record = await queryOne<{
          reported_by: string;
          reason: string;
          appeal_status: string;
          appeal_statement: string | null;
        }>(
          pg,
          "SELECT reported_by, reason, appeal_status, appeal_statement FROM reservation.no_show_record WHERE reservation_id = $1",
          [r.id],
        );
        assert.deepEqual(record, {
          reported_by: r.donorUser,
          reason,
          appeal_status: "PENDING",
          appeal_statement: null,
        });
        assert.equal(await historyCount(r.id), before.history + 1);
        assert.equal(
          await eventCount(r.id, "ReservationCancelled"),
          before.events + 1,
        );
        assert.equal(
          await auditCount(r.id, "reservation.no_show"),
          before.audits + 1,
        );
        // Nothing else in the reservation schema moved: no consent row, and an unrelated reservation is untouched.
        assert.equal(await consentCount(r.id), before.consents);
        assert.deepEqual(await reservationState(sibling.id), siblingBefore);
        assert.equal(await noShowCount(sibling.id), 0);
        // The no-show event is the cancellation event flagged noShow.
        const event = await queryOne<{ payload: Record<string, unknown> }>(
          pg,
          "SELECT payload->'payload' AS payload FROM reservation.outbox WHERE event_type = 'ReservationCancelled' AND payload->>'aggregateId' = $1",
          [r.id],
        );
        assert.equal(event?.payload["noShow"], true);
        // FR-064 privacy: the reason is in the record and status history only.
        assert.ok(!(await emitted(r.id)).includes(reason));
        const hist = await queryOne<{ reason: string }>(
          pg,
          "SELECT reason FROM reservation.status_history WHERE reservation_id = $1 AND to_status = 'NO_SHOW'",
          [r.id],
        );
        assert.equal(hist?.reason, reason);
      }
    });

    test("FR-060: a duplicate no-show is 409 and a second record is rejected by the unique constraint", async () => {
      const r = await accepted();
      await recordNoShow(r, "first");
      const again = await call("no-show", r.donorUser, r.id, {
        reason: "second",
      });
      assert.equal(again.status, 409);
      assert.equal(again.json.error?.code, "INVALID_STATE_TRANSITION");
      const same = await call("no-show", r.ngoUser, r.id, { reason: "third" });
      assert.equal(same.status, 409);
      assert.equal(await noShowCount(r.id), 1);
      assert.equal(await eventCount(r.id, "ReservationCancelled"), 1);
      assert.equal(await auditCount(r.id, "reservation.no_show"), 1);
      assert.equal(
        await countRows(
          pg,
          "SELECT count(*) AS n FROM reservation.status_history WHERE reservation_id = $1 AND to_status = 'NO_SHOW'",
          r.id,
        ),
        1,
      );
      // The database itself refuses a second record.
      assert.equal(
        await sqlState(
          pg,
          "INSERT INTO reservation.no_show_record (reservation_id, reported_by, reason) VALUES ($1, 'u', 'dup')",
          [r.id],
        ),
        UNIQUE_VIOLATION,
      );
      assert.equal(await noShowCount(r.id), 1);
    });

    test("FR-060: a no-show before the window has elapsed is 409 and writes nothing", async () => {
      const r = await accepted();
      policy.now = new Date(
        r.deadline.getTime() + PICKUP_WINDOW_MINUTES * 60_000 - 1,
      );
      const res = await call("no-show", r.ngoUser, r.id, { reason: "early" });
      assert.equal(res.status, 409);
      assert.equal(await noShowCount(r.id), 0);
      assert.equal((await reservationState(r.id))?.status, "ACCEPTED");
      assert.equal(await eventCount(r.id, "ReservationCancelled"), 0);
      assert.equal(await auditCount(r.id, "reservation.no_show"), 0);
    });

    test("AC-016, FR-062: an appeal within the window is recorded; the statement stays out of the response, events and audit", async () => {
      const r = await accepted();
      await recordNoShow(r, "reason-text");
      const created = await queryOne<{ created_at: Date }>(
        pg,
        "SELECT created_at FROM reservation.no_show_record WHERE reservation_id = $1",
        [r.id],
      );
      const createdAt = (created as { created_at: Date }).created_at;
      policy.now = new Date(createdAt.getTime() + APPEAL_WINDOW_HOURS * HOUR);
      const statement = `we were there ${randomUUID()}`;
      const res = await call("no-show/appeal", r.ngoUser, r.id, { statement });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.appealStatus, "APPEALED");
      assert.ok(!res.text.includes(statement));
      const row = await queryOne<{
        appeal_status: string;
        appeal_statement: string;
        appealed_at: Date | null;
      }>(
        pg,
        "SELECT appeal_status, appeal_statement, appealed_at FROM reservation.no_show_record WHERE reservation_id = $1",
        [r.id],
      );
      assert.equal(row?.appeal_status, "APPEALED");
      assert.equal(row?.appeal_statement, statement);
      assert.ok(row?.appealed_at instanceof Date);
      assert.equal(await auditCount(r.id, "reservation.appeal"), 1);
      assert.ok(!(await emitted(r.id)).includes(statement));
      assert.equal(await eventCount(r.id, "ReservationCancelled"), 1);
      assert.equal((await reservationState(r.id))?.status, "NO_SHOW");
    });

    test("FR-062: an appeal outside the window is 409 and changes nothing", async () => {
      const r = await accepted();
      await recordNoShow(r, "r");
      const created = await queryOne<{ created_at: Date }>(
        pg,
        "SELECT created_at FROM reservation.no_show_record WHERE reservation_id = $1",
        [r.id],
      );
      const createdAt = (created as { created_at: Date }).created_at;
      policy.now = new Date(
        createdAt.getTime() + APPEAL_WINDOW_HOURS * HOUR + 1,
      );
      const res = await call("no-show/appeal", r.ngoUser, r.id, {
        statement: "too late",
      });
      assert.equal(res.status, 409);
      assert.equal(res.json.error?.code, "INVALID_STATE_TRANSITION");
      const row = await queryOne<{
        appeal_status: string;
        appeal_statement: string | null;
      }>(
        pg,
        "SELECT appeal_status, appeal_statement FROM reservation.no_show_record WHERE reservation_id = $1",
        [r.id],
      );
      assert.deepEqual(row, {
        appeal_status: "PENDING",
        appeal_statement: null,
      });
      assert.equal(await auditCount(r.id, "reservation.appeal"), 0);
    });

    for (const [decision, expected] of [
      ["uphold", "UPHELD"],
      ["overturn", "OVERTURNED"],
    ] as const) {
      test(`FR-063: ${decision} leaves reservation.status NO_SHOW, records the resolver and is audited without the statement`, async () => {
        const r = await accepted();
        await recordNoShow(r, "r");
        policy.now = new Date(Date.now() + HOUR);
        const statement = `appeal text ${randomUUID()}`;
        assert.equal(
          (await call("no-show/appeal", r.ngoUser, r.id, { statement })).status,
          200,
        );
        const before = await reservationState(r.id);
        const historyBefore = await historyCount(r.id);
        const eventsBefore = await eventCount(r.id, "ReservationCancelled");

        const res = await call("no-show/resolve", ADMIN, r.id, { decision });
        assert.equal(res.status, 200, res.text);
        assert.equal(res.json.appealStatus, expected);

        assert.deepEqual(await reservationState(r.id), before);
        assert.equal((await reservationState(r.id))?.status, "NO_SHOW");
        assert.equal(await historyCount(r.id), historyBefore);
        assert.equal(
          await eventCount(r.id, "ReservationCancelled"),
          eventsBefore,
        );
        const row = await queryOne<{
          appeal_status: string;
          resolved_by: string;
          resolved_at: Date | null;
        }>(
          pg,
          "SELECT appeal_status, resolved_by, resolved_at FROM reservation.no_show_record WHERE reservation_id = $1",
          [r.id],
        );
        assert.equal(row?.appeal_status, expected);
        assert.equal(row?.resolved_by, ADMIN);
        assert.ok(row?.resolved_at instanceof Date);
        assert.equal(await auditCount(r.id, "reservation.appeal_resolve"), 1);
        assert.ok(!(await emitted(r.id)).includes(statement));

        // Resolution is final: a second resolve and a new appeal are both 409.
        assert.equal(
          (await call("no-show/resolve", ADMIN, r.id, { decision })).status,
          409,
        );
        assert.equal(
          (
            await call("no-show/appeal", r.ngoUser, r.id, {
              statement: "again",
            })
          ).status,
          409,
        );
        assert.equal(await auditCount(r.id, "reservation.appeal_resolve"), 1);
      });
    }

    test("FR-064, AC-019: unset pickup and appeal window policies are 503 POLICY_NOT_CONFIGURED and write nothing", async () => {
      const r = await accepted();
      afterPickupWindow(r.deadline);
      policy.pickupWindowMinutes = undefined;
      try {
        const res = await call("no-show", r.ngoUser, r.id, { reason: "x" });
        assert.equal(res.status, 503);
        assert.equal(res.json.error?.code, "POLICY_NOT_CONFIGURED");
        assert.equal(await noShowCount(r.id), 0);
        assert.equal((await reservationState(r.id))?.status, "ACCEPTED");
        assert.equal(await eventCount(r.id, "ReservationCancelled"), 0);
        assert.equal(await auditCount(r.id, "reservation.no_show"), 0);
      } finally {
        policy.pickupWindowMinutes = PICKUP_WINDOW_MINUTES;
      }

      await recordNoShow(r, "now configured");
      policy.appealWindowHours = undefined;
      try {
        const res = await call("no-show/appeal", r.ngoUser, r.id, {
          statement: "x",
        });
        assert.equal(res.status, 503);
        assert.equal(res.json.error?.code, "POLICY_NOT_CONFIGURED");
        const row = await queryOne<{
          appeal_status: string;
          appeal_statement: string | null;
        }>(
          pg,
          "SELECT appeal_status, appeal_statement FROM reservation.no_show_record WHERE reservation_id = $1",
          [r.id],
        );
        assert.deepEqual(row, {
          appeal_status: "PENDING",
          appeal_statement: null,
        });
        assert.equal(await auditCount(r.id, "reservation.appeal"), 0);
      } finally {
        policy.appealWindowHours = APPEAL_WINDOW_HOURS;
      }
    });
  },
);
