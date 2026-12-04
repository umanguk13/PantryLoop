import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PLATFORM_ADMIN_BYPASS,
  reservationAccessWhere,
} from "../src/modules/reservation/infrastructure/prisma/access.ts";
import { ReservationRepository } from "../src/modules/reservation/infrastructure/prisma/reservation.repository.ts";
import type { ReservationTx } from "../src/modules/reservation/infrastructure/prisma/client.ts";
import { createReservationTenantScope } from "../src/modules/reservation/domain/tenant-scope.ts";

const RES = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const NIL = "00000000-0000-0000-0000-000000000000";

function scope(actingAs: "NGO" | "DONOR" | "PLATFORM_ADMIN") {
  return createReservationTenantScope({
    reservationId: RES,
    callerUserId: "u1",
    actingAs,
    organizationId: ORG,
  });
}

describe("reservationAccessWhere", () => {
  it("restricts an NGO scope to its NGO organization", () => {
    assert.deepEqual(reservationAccessWhere(scope("NGO"), RES), {
      id: RES,
      ngoOrganizationId: ORG,
    });
  });

  it("restricts a donor scope to its donor organization", () => {
    assert.deepEqual(reservationAccessWhere(scope("DONOR"), RES), {
      id: RES,
      donorOrganizationId: ORG,
    });
  });

  it("matches nothing when the scope was resolved for another reservation", () => {
    const other = "33333333-3333-4333-8333-333333333333";
    assert.deepEqual(reservationAccessWhere(scope("NGO"), other), { id: NIL });
  });

  it("adds no organization filter for the bypass", () => {
    assert.deepEqual(reservationAccessWhere(PLATFORM_ADMIN_BYPASS, RES), {
      id: RES,
    });
  });
});

describe("ReservationRepository status guard", () => {
  function recordingRepo(count: number) {
    const calls: { where: Record<string, unknown>; data: unknown }[] = [];
    const tx = {
      reservation: {
        updateMany: (args: {
          where: Record<string, unknown>;
          data: unknown;
        }) => {
          calls.push(args);
          return Promise.resolve({ count });
        },
      },
    } as unknown as ReservationTx;
    return { repo: new ReservationRepository(tx), calls };
  }

  it("cancel updates only RESERVED or ACCEPTED rows in the caller's scope and returns the count", async () => {
    const { repo, calls } = recordingRepo(1);
    assert.equal(await repo.cancel(scope("NGO"), RES), 1);
    assert.deepEqual(calls[0]?.where, {
      id: RES,
      ngoOrganizationId: ORG,
      status: { in: ["RESERVED", "ACCEPTED"] },
    });
  });

  it("accept is mode-guarded and only from RESERVED", async () => {
    const { repo, calls } = recordingRepo(0);
    assert.equal(
      await repo.accept(scope("DONOR"), RES, {
        fulfillmentMode: "NGO_SELF_PICKUP",
      }),
      0,
    );
    assert.deepEqual(calls[0]?.where, {
      id: RES,
      donorOrganizationId: ORG,
      status: { in: ["RESERVED"] },
      fulfillmentMode: "NGO_SELF_PICKUP",
    });
  });

  it("no-show only moves ACCEPTED rows", async () => {
    const { repo, calls } = recordingRepo(1);
    await repo.markNoShow(PLATFORM_ADMIN_BYPASS, RES);
    assert.deepEqual(calls[0]?.where, {
      id: RES,
      status: { in: ["ACCEPTED"] },
    });
  });

  it("a cancel narrowed to a status outside the lifecycle issues no update", async () => {
    const { repo, calls } = recordingRepo(1);
    assert.equal(
      await repo.cancel(scope("NGO"), RES, { allowedFrom: ["EXPIRED"] }),
      0,
    );
    assert.equal(calls.length, 0);
  });
});
