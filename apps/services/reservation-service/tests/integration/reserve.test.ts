import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AppError } from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import {
  createReserve,
  type ReserveInput,
} from "../../src/modules/reservation/application/reserve.ts";
import { StubDonationServiceClient } from "../../src/modules/reservation/infrastructure/clients/donation-service-client.ts";
import { StubMatchingServiceClient } from "../../src/modules/reservation/infrastructure/clients/matching-service-client.ts";
import { StubOrganizationServiceClient } from "../../src/modules/reservation/infrastructure/clients/organization-service-client.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import {
  RT_URL,
  SKIP_REASON,
  connect,
  countRows,
  queryOne,
  type DbClient,
} from "./db.ts";
import { createPrisma, createUnitOfWork } from "./harness.ts";

// PL-007 task 7.1 integration tests against the real PostGIS container: AC-001, AC-003, AC-004 (key
// reuse), AC-005, AC-006, AC-007 (reservability half), FR-002, FR-012. reservation_rt cannot delete audit,
// outbox or history rows, so every test uses its own random donation and user and leaves rows in place.

describe("reserve use case (real database)", { skip: SKIP_REASON }, () => {
  let prisma: PrismaClient;
  let pg: DbClient;

  before(async () => {
    prisma = createPrisma();
    pg = await connect(RT_URL as string);
  });
  after(async () => {
    await pg?.end();
    await prisma?.$disconnect();
  });

  function setup() {
    const donationId = randomUUID();
    const ngoOrg = randomUUID();
    const donorOrg = randomUUID();
    const userId = `user-${randomUUID()}`;
    const donation = new StubDonationServiceClient([
      {
        donationId,
        donorOrganizationId: donorOrg,
        status: "PUBLISHED",
        collectionDeadline: new Date(Date.now() + 86_400_000).toISOString(),
        quantity: 10,
        unit: "kg",
        aggregateVersion: 4,
      },
    ]);
    const organization = new StubOrganizationServiceClient([
      {
        organizationId: ngoOrg,
        organizationType: "NGO",
        verificationStatus: "VERIFIED",
        callerMembership: { active: true, role: "NGO_ADMIN" },
        capabilityVersion: 1,
        serviceAreas: [],
        aggregateVersion: 1,
      },
    ]);
    const matching = new StubMatchingServiceClient();
    const reserve = createReserve({
      unitOfWork: createUnitOfWork(prisma),
      donation,
      organization,
      matching,
    });
    const input = (key: string, overrides: Partial<ReserveInput> = {}) =>
      ({
        donationId,
        organizationId: ngoOrg,
        fulfillmentMode: "DELIVERY_PARTNER",
        idempotencyKey: key,
        callerUserId: userId,
        ...overrides,
      }) satisfies ReserveInput;
    return {
      donationId,
      ngoOrg,
      donorOrg,
      userId,
      donation,
      organization,
      matching,
      reserve,
      input,
    };
  }

  const reservationRows = (donationId: string) =>
    countRows(
      pg,
      "SELECT count(*) AS n FROM reservation.reservation WHERE donation_id = $1",
      donationId,
    );
  const idempotencyRows = (userId: string) =>
    countRows(
      pg,
      "SELECT count(*) AS n FROM reservation.idempotency_record WHERE user_id = $1",
      userId,
    );
  const rowsFor = async (reservationId: string) => ({
    history: await countRows(
      pg,
      "SELECT count(*) AS n FROM reservation.status_history WHERE reservation_id = $1 AND to_status = 'RESERVED' AND from_status IS NULL",
      reservationId,
    ),
    audit: await countRows(
      pg,
      "SELECT count(*) AS n FROM reservation.audit_event WHERE resource = $1 AND action = 'reservation.create'",
      `reservation:${reservationId}`,
    ),
    outbox: await countRows(
      pg,
      "SELECT count(*) AS n FROM reservation.outbox WHERE event_type = 'DonationReserved' AND payload->>'aggregateId' = $1",
      reservationId,
    ),
  });

  async function rejection(promise: Promise<unknown>): Promise<AppError> {
    try {
      await promise;
    } catch (error) {
      assert.ok(error instanceof AppError, String(error));
      return error;
    }
    assert.fail("expected the call to be rejected");
  }

  test("AC-001/FR-012: one transaction writes reservation, history, audit, outbox and idempotency record", async () => {
    const s = setup();
    const result = await s.reserve(s.input("k1"));
    assert.equal(result.status, 201);
    const view = result.body as { id: string; status: string };
    assert.equal(view.status, "RESERVED");

    const row = await queryOne<{
      status: string;
      version: number;
      donor_organization_id: string;
      ngo_organization_id: string;
      fulfillment_mode: string;
      donation_aggregate_version: number;
      created_by: string;
    }>(pg, "SELECT * FROM reservation.reservation WHERE id = $1", [view.id]);
    assert.ok(row);
    assert.equal(row.status, "RESERVED");
    assert.equal(row.version, 1);
    assert.equal(row.donor_organization_id, s.donorOrg);
    assert.equal(row.ngo_organization_id, s.ngoOrg);
    assert.equal(row.fulfillment_mode, "DELIVERY_PARTNER");
    assert.equal(row.donation_aggregate_version, 4);
    assert.equal(row.created_by, s.userId);

    assert.deepEqual(await rowsFor(view.id), {
      history: 1,
      audit: 1,
      outbox: 1,
    });
    assert.equal(await idempotencyRows(s.userId), 1);

    const event = await queryOne<{ payload: { payload: object } }>(
      pg,
      "SELECT payload FROM reservation.outbox WHERE event_type = 'DonationReserved' AND payload->>'aggregateId' = $1",
      [view.id],
    );
    assert.deepEqual(findPrivateData(event?.payload.payload), []);
  });

  test("AC-003: a replayed key returns the stored response and adds no row", async () => {
    const s = setup();
    const first = await s.reserve(s.input("k1"));
    const second = await s.reserve(s.input("k1"));
    assert.equal(second.status, 201);
    assert.deepEqual(second.body, first.body);
    assert.equal(await reservationRows(s.donationId), 1);
    assert.equal(await idempotencyRows(s.userId), 1);
    const id = (first.body as { id: string }).id;
    assert.deepEqual(await rowsFor(id), { history: 1, audit: 1, outbox: 1 });
  });

  test("FR-010: the same key with a different payload is IDEMPOTENCY_KEY_REUSED", async () => {
    const s = setup();
    await s.reserve(s.input("k1"));
    const error = await rejection(
      s.reserve(s.input("k1", { fulfillmentMode: "NGO_SELF_PICKUP" })),
    );
    assert.equal(error.code, "IDEMPOTENCY_KEY_REUSED");
    assert.equal(await reservationRows(s.donationId), 1);
  });

  test("FR-002/FR-003: a second key for the same donation is DONATION_ALREADY_RESERVED and writes nothing", async () => {
    const s = setup();
    const winner = await s.reserve(s.input("k1"));
    const error = await rejection(
      s.reserve(s.input("k2", { callerUserId: `user-${randomUUID()}` })),
    );
    assert.equal(error.code, "DONATION_ALREADY_RESERVED");
    assert.equal(error.status, 409);
    assert.equal(await reservationRows(s.donationId), 1);
    const id = (winner.body as { id: string }).id;
    assert.deepEqual(await rowsFor(id), { history: 1, audit: 1, outbox: 1 });
  });

  test("AC-005/FR-005: an outage writes nothing, and a retry with the same key then succeeds", async () => {
    const s = setup();
    s.donation.setUnavailable(true);
    const error = await rejection(s.reserve(s.input("k1")));
    assert.equal(error.code, "UPSTREAM_UNAVAILABLE");
    assert.deepEqual(error.details, { dependency: "donation" });
    assert.equal(await reservationRows(s.donationId), 0);
    assert.equal(await idempotencyRows(s.userId), 0);

    s.donation.setUnavailable(false);
    const retry = await s.reserve(s.input("k1"));
    assert.equal(retry.status, 201);
    assert.equal(await reservationRows(s.donationId), 1);
  });

  test("AC-006: a failed mandatory check is NOT_ELIGIBLE and writes nothing", async () => {
    const s = setup();
    s.matching.failFor(s.ngoOrg, "HANDLING_STORAGE");
    const error = await rejection(s.reserve(s.input("k1")));
    assert.equal(error.code, "NOT_ELIGIBLE");
    assert.equal(
      (error.details as { reasonCode: string }).reasonCode,
      "HANDLING_STORAGE_INELIGIBLE",
    );
    assert.equal(await reservationRows(s.donationId), 0);
    assert.equal(await idempotencyRows(s.userId), 0);
  });

  test("AC-007 (reservability half): a PAUSED donation is DONATION_NOT_RESERVABLE and writes nothing", async () => {
    const s = setup();
    s.donation.set({
      donationId: s.donationId,
      donorOrganizationId: s.donorOrg,
      status: "PAUSED",
      collectionDeadline: new Date(Date.now() + 86_400_000).toISOString(),
      quantity: 10,
      unit: "kg",
      aggregateVersion: 5,
    });
    const error = await rejection(s.reserve(s.input("k1")));
    assert.equal(error.code, "DONATION_NOT_RESERVABLE");
    assert.equal(await reservationRows(s.donationId), 0);
  });

  test("FR-013: a suspended organization is NOT_ELIGIBLE with ORGANIZATION_NOT_ELIGIBLE and Matching is not called", async () => {
    const s = setup();
    s.organization.set({
      organizationId: s.ngoOrg,
      organizationType: "NGO",
      verificationStatus: "SUSPENDED",
      callerMembership: { active: true, role: "NGO_ADMIN" },
      capabilityVersion: 1,
      serviceAreas: [],
      aggregateVersion: 2,
    });
    const error = await rejection(s.reserve(s.input("k1")));
    assert.equal(error.code, "NOT_ELIGIBLE");
    assert.equal(
      (error.details as { reasonCode: string }).reasonCode,
      "ORGANIZATION_NOT_ELIGIBLE",
    );
    assert.equal(s.matching.evaluations.length, 0);
    assert.equal(await reservationRows(s.donationId), 0);
  });
});
