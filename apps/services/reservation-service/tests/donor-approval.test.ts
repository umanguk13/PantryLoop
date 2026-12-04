import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import fc from "fast-check";
import {
  AppError,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import { findPrivateData, type EventEnvelope } from "@pantryloop/contracts";
import acceptedSchema from "@pantryloop/contracts/events/ReservationAccepted.v1.schema.json" with { type: "json" };
import cancelledSchema from "@pantryloop/contracts/events/ReservationCancelled.v1.schema.json" with { type: "json" };
import pickupSchema from "@pantryloop/contracts/events/PickupDetailsAuthorized.v1.schema.json" with { type: "json" };
import auditSchema from "@pantryloop/contracts/events/AuditEventRecorded.v1.schema.json" with { type: "json" };
import reservedSchema from "@pantryloop/contracts/events/DonationReserved.v1.schema.json" with { type: "json" };
import {
  createDonorApproval,
  type DonorApprovalRecord,
  type DonorApprovalTransactionContext,
  type DonorApprovalUnitOfWork,
} from "../src/modules/reservation/application/donor-approval.ts";
import {
  createReserve,
  type ReserveInput,
} from "../src/modules/reservation/application/reserve.ts";
import {
  createReservationTenantScope,
  type ReservationActingAs,
} from "../src/modules/reservation/domain/tenant-scope.ts";
import { StubDonationServiceClient } from "../src/modules/reservation/infrastructure/clients/donation-service-client.ts";
import { StubMatchingServiceClient } from "../src/modules/reservation/infrastructure/clients/matching-service-client.ts";
import { StubOrganizationServiceClient } from "../src/modules/reservation/infrastructure/clients/organization-service-client.ts";
import { createAuditWriter } from "../src/modules/reservation/infrastructure/audit/audit-writer.ts";
import {
  compilePayloadValidators,
  createOutboxWriter,
} from "../src/modules/reservation/infrastructure/outbox/outbox-writer.ts";
import {
  asTransactionalClient,
  type ReservationTx,
} from "../src/modules/reservation/infrastructure/prisma/client.ts";
import type { PrismaClient } from "../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import {
  createReservationRepositories,
  type ReservationRepositories,
} from "../src/modules/reservation/infrastructure/prisma/repositories.ts";
import { UnitOfWork } from "../src/modules/reservation/infrastructure/prisma/unit-of-work.ts";
import {
  createDonorApprovalRouter,
  parseDonorApprovalBody,
} from "../src/modules/reservation/presentation/donor-approval.router.ts";
import {
  RT_URL,
  SKIP_REASON,
  connect,
  countRows,
  queryOne,
  type DbClient,
} from "./integration/db.ts";
import { buildAuditEvent, createPrisma } from "./integration/harness.ts";

// PL-007 task 9.2: donor approval. AC-008 (grant), AC-009 (deny), AC-010 (illegal state / lost race),
// FR-031..FR-035, PRV-002. Integration tests run against the local PostGIS container.

const POLICY_VERSION = "test-consent-v1";

describe("parseDonorApprovalBody", () => {
  test("grant fails closed before opening a transaction when the consent version is unset", async () => {
    let transactionCount = 0;
    const approve = createDonorApproval({
      unitOfWork: {
        run: () => {
          transactionCount += 1;
          return Promise.reject(new Error("transaction should not run"));
        },
      },
    });

    await assert.rejects(
      approve({
        scope: createReservationTenantScope({
          reservationId: "33333333-3333-4333-8333-333333333333",
          callerUserId: "user-1",
          actingAs: "DONOR",
          organizationId: "44444444-4444-4444-8444-444444444444",
        }),
        approved: true,
      }),
      (error: unknown) =>
        error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED",
    );
    assert.equal(transactionCount, 0);
  });

  test("accepts a boolean decision", () => {
    assert.deepEqual(parseDonorApprovalBody({ approved: true }), {
      approved: true,
    });
    assert.deepEqual(parseDonorApprovalBody({ approved: false }), {
      approved: false,
    });
  });

  test("rejects missing, non-boolean and extra fields without echoing values", () => {
    for (const bad of [
      {},
      { approved: "yes" },
      { approved: true, address: "12 Secret Street" },
      null,
    ]) {
      try {
        parseDonorApprovalBody(bad);
        assert.fail("expected rejection");
      } catch (error) {
        assert.ok(error instanceof AppError);
        assert.equal(error.code, "VALIDATION_FAILED");
        assert.doesNotMatch(JSON.stringify(error.details), /Secret|yes/);
      }
    }
  });
});

test("Property 9: generated donor decisions deterministically grant consent or deny without it", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.stringMatching(/^[A-Za-z0-9._-]{1,20}$/),
      async (approved, policyVersion) => {
        const reservationId = randomUUID();
        const donationId = randomUUID();
        const donorOrganizationId = randomUUID();
        const ngoOrganizationId = randomUUID();
        const donorUserId = randomUUID();
        const row: {
          -readonly [
            Key in keyof DonorApprovalRecord
          ]: DonorApprovalRecord[Key];
        } = {
          id: reservationId,
          donationId,
          donorOrganizationId,
          ngoOrganizationId,
          fulfillmentMode: "NGO_SELF_PICKUP",
          status: "RESERVED",
          collectionDeadline: new Date("2030-01-01T10:00:00.000Z"),
          version: 1,
          createdAt: new Date("2029-12-31T10:00:00.000Z"),
        };
        const consents: unknown[] = [];
        const history: unknown[] = [];
        const audits: unknown[] = [];
        const events: EventEnvelope[] = [];
        const repositories = {
          reservations: {
            findById: async () => ({ ...row }),
            accept: async () => {
              row.status = "ACCEPTED";
              row.version += 1;
              return 1;
            },
            cancel: async () => {
              row.status = "CANCELLED";
              row.version += 1;
              return 1;
            },
          },
          statusHistory: {
            append: async (_scope: unknown, _id: string, entry: unknown) => {
              history.push(entry);
            },
          },
          consents: {
            append: async (_scope: unknown, _id: string, entry: unknown) => {
              consents.push(entry);
              return { id: reservationId };
            },
          },
        };
        const unitOfWork: DonorApprovalUnitOfWork = {
          run: async <T>(
            work: (context: DonorApprovalTransactionContext) => Promise<T>,
          ) =>
            work({
              repositories,
              audit: {
                record: async (entry) => {
                  audits.push(entry);
                },
              },
              outbox: {
                add: async (event) => {
                  events.push(event);
                },
              },
            }),
        };
        const approve = createDonorApproval({
          unitOfWork,
          consentPolicyVersion: policyVersion,
        });
        const result = await approve({
          scope: createReservationTenantScope({
            reservationId,
            callerUserId: donorUserId,
            actingAs: "DONOR",
            organizationId: donorOrganizationId,
          }),
          approved,
        });

        assert.equal(result.body.status, approved ? "ACCEPTED" : "CANCELLED");
        assert.equal(row.status, result.body.status);
        assert.equal(consents.length, approved ? 1 : 0);
        assert.deepEqual(
          events.map((event) => event.eventType).sort(),
          approved
            ? ["PickupDetailsAuthorized", "ReservationAccepted"]
            : ["ReservationCancelled"],
        );
        assert.deepEqual(
          findPrivateData(events.map((event) => event.payload)),
          [],
        );
        if (approved) {
          assert.equal(
            events.find(
              (event) => event.eventType === "PickupDetailsAuthorized",
            )?.payload["consentRecordId"],
            reservationId,
          );
        }
        assert.equal(history.length, 1);
        assert.equal(audits.length, 1);
      },
    ),
    { numRuns: 20 },
  );
});

describe("donor approval (real database)", { skip: SKIP_REASON }, () => {
  let prisma: PrismaClient;
  let pg: DbClient;
  let uow: UnitOfWork<ReservationRepositories, ReservationTx>;

  before(async () => {
    prisma = createPrisma();
    pg = await connect(RT_URL as string);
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
  });
  after(async () => {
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
    const ngoUser = `user-${randomUUID()}`;
    const donorUser = `user-${randomUUID()}`;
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
      idempotencyKey: "k1",
      callerUserId: ngoUser,
    });
    const id = (result.body as { id: string }).id;
    const scopeFor = (actingAs: ReservationActingAs) =>
      createReservationTenantScope({
        reservationId: id,
        callerUserId: actingAs === "NGO" ? ngoUser : donorUser,
        actingAs,
        organizationId: actingAs === "NGO" ? ngoOrg : donorOrg,
      });
    return { id, donationId, ngoOrg, donorOrg, ngoUser, donorUser, scopeFor };
  }

  const approval = () =>
    createDonorApproval({
      unitOfWork: uow,
      consentPolicyVersion: POLICY_VERSION,
    });

  const state = async (id: string) =>
    queryOne<{ status: string; version: number }>(
      pg,
      "SELECT status, version FROM reservation.reservation WHERE id = $1",
      [id],
    );
  const count = (sql: string, id: string) => countRows(pg, sql, id);
  const consents = (id: string) =>
    count(
      "SELECT count(*) AS n FROM reservation.consent_record WHERE reservation_id = $1",
      id,
    );
  const outboxPayloads = async (
    id: string,
    type: string,
  ): Promise<Record<string, unknown>[]> => {
    const result = await pg.query(
      "SELECT payload FROM reservation.outbox WHERE event_type = $1 AND payload->>'aggregateId' = $2",
      [type, id],
    );
    return (
      result.rows as { payload: { payload: Record<string, unknown> } }[]
    ).map((row) => row.payload.payload);
  };

  async function rejection(promise: Promise<unknown>): Promise<AppError> {
    try {
      await promise;
    } catch (error) {
      assert.ok(error instanceof AppError, String(error));
      return error;
    }
    assert.fail("expected the call to be rejected");
  }

  test("AC-008: grant -> ACCEPTED with one consent record, history, audit and two address-free events", async () => {
    const r = await reserved();
    const result = await approval()({
      scope: r.scopeFor("DONOR"),
      approved: true,
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.status, "ACCEPTED");

    const row = await state(r.id);
    assert.equal(row?.status, "ACCEPTED");
    assert.equal(row?.version, 2);

    assert.equal(await consents(r.id), 1);
    const consent = await queryOne<{
      id: string;
      user_id: string;
      purpose: string;
      policy_version: string;
    }>(
      pg,
      "SELECT * FROM reservation.consent_record WHERE reservation_id = $1",
      [r.id],
    );
    assert.equal(consent?.user_id, r.donorUser);
    assert.equal(consent?.purpose, "PICKUP_ADDRESS_DISCLOSURE_APPROVAL");
    assert.equal(consent?.policy_version, POLICY_VERSION);

    assert.equal(
      await count(
        "SELECT count(*) AS n FROM reservation.status_history WHERE reservation_id = $1 AND from_status = 'RESERVED' AND to_status = 'ACCEPTED'",
        r.id,
      ),
      1,
    );
    assert.equal(
      await count(
        "SELECT count(*) AS n FROM reservation.audit_event WHERE resource = 'reservation:' || $1::text AND action = 'reservation.donor_approval'",
        r.id,
      ),
      1,
    );

    const accepted = await outboxPayloads(r.id, "ReservationAccepted");
    const pickup = await outboxPayloads(r.id, "PickupDetailsAuthorized");
    assert.equal(accepted.length, 1);
    assert.equal(pickup.length, 1);
    assert.equal(accepted[0]?.["fulfillmentMode"], "NGO_SELF_PICKUP");
    assert.equal(pickup[0]?.["consentPolicyVersion"], POLICY_VERSION);
    assert.equal(pickup[0]?.["consentRecordId"], consent?.id);
    assert.equal(pickup[0]?.["aggregateVersion"], 2);
    assert.deepEqual(findPrivateData(accepted[0]), []);
    assert.deepEqual(findPrivateData(pickup[0]), []);
    assert.doesNotMatch(
      JSON.stringify([accepted[0], pickup[0]]),
      /address|phone|email|contact/i,
    );
  });

  test("AC-009: deny -> CANCELLED with DONOR_APPROVAL_DENIED, ReservationCancelled, no consent record", async () => {
    const r = await reserved();
    const result = await approval()({
      scope: r.scopeFor("DONOR"),
      approved: false,
    });
    assert.equal(result.body.status, "CANCELLED");
    assert.equal((await state(r.id))?.status, "CANCELLED");
    assert.equal(await consents(r.id), 0);

    const history = await queryOne<{ reason: string; actor: string }>(
      pg,
      "SELECT reason, actor FROM reservation.status_history WHERE reservation_id = $1 AND to_status = 'CANCELLED'",
      [r.id],
    );
    assert.equal(history?.reason, "DONOR_APPROVAL_DENIED");
    assert.equal(history?.actor, r.donorUser);

    const cancelled = await outboxPayloads(r.id, "ReservationCancelled");
    assert.equal(cancelled.length, 1);
    assert.equal(cancelled[0]?.["cancelledBy"], "DONOR");
    assert.equal(cancelled[0]?.["noShow"], false);
    assert.deepEqual(findPrivateData(cancelled[0]), []);
    assert.equal((await outboxPayloads(r.id, "ReservationAccepted")).length, 0);
    assert.equal(
      (await outboxPayloads(r.id, "PickupDetailsAuthorized")).length,
      0,
    );
  });

  test("AC-010/FR-034: a second decision on a decided reservation is 409 and adds nothing", async () => {
    const r = await reserved();
    await approval()({ scope: r.scopeFor("DONOR"), approved: true });
    for (const approved of [true, false]) {
      const error = await rejection(
        approval()({ scope: r.scopeFor("DONOR"), approved }),
      );
      assert.equal(error.code, "INVALID_STATE_TRANSITION");
      assert.equal(error.status, 409);
    }
    assert.equal(await consents(r.id), 1);
    assert.equal((await state(r.id))?.status, "ACCEPTED");
    assert.equal((await outboxPayloads(r.id, "ReservationAccepted")).length, 1);
  });

  test("FR-034: a decision on a CANCELLED reservation is 409 and adds no consent or event", async () => {
    const r = await reserved();
    await approval()({ scope: r.scopeFor("DONOR"), approved: false });
    for (const approved of [true, false]) {
      const error = await rejection(
        approval()({ scope: r.scopeFor("DONOR"), approved }),
      );
      assert.equal(error.code, "INVALID_STATE_TRANSITION");
    }
    assert.equal((await state(r.id))?.status, "CANCELLED");
    assert.equal(await consents(r.id), 0);
    assert.equal(
      (await outboxPayloads(r.id, "ReservationCancelled")).length,
      1,
    );
  });

  test("FR-031: a DELIVERY_PARTNER reservation cannot take donor approval", async () => {
    const r = await reserved("DELIVERY_PARTNER");
    for (const approved of [true, false]) {
      const error = await rejection(
        approval()({ scope: r.scopeFor("DONOR"), approved }),
      );
      assert.equal(error.code, "INVALID_STATE_TRANSITION");
    }
    assert.equal((await state(r.id))?.status, "RESERVED");
    assert.equal(await consents(r.id), 0);
  });

  test("the NGO side and the platform admin cannot decide (FORBIDDEN, nothing written)", async () => {
    const r = await reserved();
    for (const side of ["NGO", "PLATFORM_ADMIN"] as const) {
      const error = await rejection(
        approval()({ scope: r.scopeFor(side), approved: true }),
      );
      assert.equal(error.code, "FORBIDDEN");
    }
    assert.equal((await state(r.id))?.status, "RESERVED");
    assert.equal(await consents(r.id), 0);
  });

  test("a scope for another donor organization finds nothing (NOT_FOUND)", async () => {
    const r = await reserved();
    const foreign = createReservationTenantScope({
      reservationId: r.id,
      callerUserId: "someone",
      actingAs: "DONOR",
      organizationId: randomUUID(),
    });
    const error = await rejection(
      approval()({ scope: foreign, approved: true }),
    );
    assert.equal(error.code, "NOT_FOUND");
    assert.equal((await state(r.id))?.status, "RESERVED");
  });

  test("concurrent grants: exactly one wins, the other is 409, one consent record", async () => {
    const r = await reserved();
    const outcomes = await Promise.allSettled([
      approval()({ scope: r.scopeFor("DONOR"), approved: true }),
      approval()({ scope: r.scopeFor("DONOR"), approved: true }),
    ]);
    const ok = outcomes.filter((o) => o.status === "fulfilled");
    const failed = outcomes.filter((o) => o.status === "rejected");
    assert.equal(ok.length, 1);
    assert.equal(failed.length, 1);
    const reason = (failed[0] as PromiseRejectedResult).reason;
    assert.ok(reason instanceof AppError);
    assert.equal(reason.code, "INVALID_STATE_TRANSITION");
    assert.equal(await consents(r.id), 1);
    assert.equal((await outboxPayloads(r.id, "ReservationAccepted")).length, 1);
  });

  test("HTTP: donor grants through the route; NGO user gets 403; outsider gets 404; responses are no-store", async () => {
    const r = await reserved();
    const outsider = `user-${randomUUID()}`;
    const auth = await TestAuthProvider.create();
    const logger = createLogger({
      service: "reservation-service",
      level: "error",
      write: () => undefined,
    });
    const app = express();
    app.use(correlationIdMiddleware());
    app.use(
      createDonorApprovalRouter({
        auth: {
          authProvider: auth,
          accounts: {
            getAccountContext: () =>
              Promise.resolve({ accountStatus: "ACTIVE", platformRoles: [] }),
          },
        },
        scope: {
          reservations: {
            findParties: (id) =>
              Promise.resolve(
                id === r.id
                  ? {
                      reservationId: r.id,
                      ngoOrganizationId: r.ngoOrg,
                      donorOrganizationId: r.donorOrg,
                    }
                  : null,
              ),
          },
          organizations: {
            checkMembership: (organizationId, userId) =>
              Promise.resolve({
                organizationId,
                userId,
                active:
                  (organizationId === r.ngoOrg && userId === r.ngoUser) ||
                  (organizationId === r.donorOrg && userId === r.donorUser),
                role: "ADMIN",
                organizationStatus: "VERIFIED",
              }),
          },
          audit: { record: () => Promise.resolve() },
        },
        donorApproval: approval(),
      }),
    );
    app.use(errorHandler(logger));
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const { port } = server.address() as AddressInfo;
    const post = async (sub: string, body: unknown) => {
      const res = await fetch(
        `http://127.0.0.1:${port}/api/v1/reservations/${r.id}/donor-approval`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${await auth.issueToken({ sub })}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        },
      );
      return {
        status: res.status,
        cache: res.headers.get("cache-control"),
        text: await res.text(),
      };
    };
    try {
      const outsiderRes = await post(outsider, { approved: true });
      assert.equal(outsiderRes.status, 404);
      const ngoRes = await post(r.ngoUser, { approved: true });
      assert.equal(ngoRes.status, 403);
      const bad = await post(r.donorUser, { approved: "yes" });
      assert.equal(bad.status, 400);
      assert.equal((await state(r.id))?.status, "RESERVED");

      const ok = await post(r.donorUser, { approved: true });
      assert.equal(ok.status, 200);
      assert.equal(ok.cache, "no-store");
      assert.equal(
        (JSON.parse(ok.text) as { status: string }).status,
        "ACCEPTED",
      );
      const again = await post(r.donorUser, { approved: true });
      assert.equal(again.status, 409);
      assert.match(again.text, /INVALID_STATE_TRANSITION/);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
