import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createReservationTenantScope } from "../../src/modules/reservation/domain/tenant-scope.ts";
import { PLATFORM_ADMIN_BYPASS } from "../../src/modules/reservation/infrastructure/prisma/access.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import { RT_URL, SKIP_REASON, connect, queryOne, type DbClient } from "./db.ts";
import { createPrisma, createUnitOfWork } from "./harness.ts";

// PL-007 task 4.8. Tenant-scoped repositories against the real PostGIS container (SEC-003, SEC-004):
// a call outside the caller's tenant scope returns nothing and changes nothing.

describe(
  "reservation repositories (real database)",
  { skip: SKIP_REASON },
  () => {
    let prisma: PrismaClient;
    let pg: DbClient;
    const ngoOrg = randomUUID();
    const donorOrg = randomUUID();
    const donationId = randomUUID();
    let reservationId: string;

    const uow = () => createUnitOfWork(prisma);

    before(async () => {
      prisma = createPrisma();
      pg = await connect(RT_URL as string);
      reservationId = await uow().run(async (ctx) => {
        const row = await ctx.repositories.reservations.insert(
          PLATFORM_ADMIN_BYPASS,
          {
            donationId,
            donorOrganizationId: donorOrg,
            ngoOrganizationId: ngoOrg,
            fulfillmentMode: "DELIVERY_PARTNER",
            collectionDeadline: new Date(Date.now() + 86_400_000),
            donationAggregateVersion: 1,
            createdBy: "test-user",
          },
        );
        await ctx.repositories.statusHistory.append(
          PLATFORM_ADMIN_BYPASS,
          row.id,
          { fromStatus: null, toStatus: "RESERVED", actor: "test-user" },
        );
        return row.id;
      });
    });

    after(async () => {
      // status_history is append-only, so only the reservation row (no history) can be removed; this
      // one has history and stays, keyed by a random donation id.
      await pg?.end();
      await prisma?.$disconnect();
    });

    const scope = (
      actingAs: "NGO" | "DONOR" | "PLATFORM_ADMIN",
      organizationId: string,
      id: string = reservationId,
    ) =>
      createReservationTenantScope({
        reservationId: id,
        callerUserId: "u1",
        actingAs,
        organizationId,
      });

    test("in-scope NGO and donor callers read the reservation", async () => {
      const ngo = await uow().run((ctx) =>
        ctx.repositories.reservations.findById(
          scope("NGO", ngoOrg),
          reservationId,
        ),
      );
      const donor = await uow().run((ctx) =>
        ctx.repositories.reservations.findById(
          scope("DONOR", donorOrg),
          reservationId,
        ),
      );
      assert.equal(ngo?.id, reservationId);
      assert.equal(ngo?.status, "RESERVED");
      assert.equal(donor?.id, reservationId);
    });

    test("a caller from another organization gets nothing (NGO and donor side)", async () => {
      const otherNgo = await uow().run((ctx) =>
        ctx.repositories.reservations.findById(
          scope("NGO", randomUUID()),
          reservationId,
        ),
      );
      const otherDonor = await uow().run((ctx) =>
        ctx.repositories.reservations.findById(
          scope("DONOR", randomUUID()),
          reservationId,
        ),
      );
      // The NGO's organization id presented as a donor does not match either.
      const crossSide = await uow().run((ctx) =>
        ctx.repositories.reservations.findById(
          scope("DONOR", ngoOrg),
          reservationId,
        ),
      );
      assert.equal(otherNgo, null);
      assert.equal(otherDonor, null);
      assert.equal(crossSide, null);
    });

    test("a scope resolved for a different reservation reaches nothing", async () => {
      const found = await uow().run((ctx) =>
        ctx.repositories.reservations.findById(
          scope("NGO", ngoOrg, randomUUID()),
          reservationId,
        ),
      );
      assert.equal(found, null);
    });

    test("status history is empty outside the scope and present inside it", async () => {
      const outside = await uow().run((ctx) =>
        ctx.repositories.statusHistory.listForReservation(
          scope("NGO", randomUUID()),
          reservationId,
        ),
      );
      const inside = await uow().run((ctx) =>
        ctx.repositories.statusHistory.listForReservation(
          scope("NGO", ngoOrg),
          reservationId,
        ),
      );
      assert.deepEqual(outside, []);
      assert.equal(inside.length, 1);
    });

    test("mutations outside the scope affect no row and leave the status unchanged", async () => {
      const foreign = scope("NGO", randomUUID());
      const counts = await uow().run(async (ctx) => {
        const r = ctx.repositories.reservations;
        return [
          await r.accept(foreign, reservationId),
          await r.cancel(foreign, reservationId),
          await r.expire(foreign, reservationId),
          await r.markNoShow(foreign, reservationId),
          await r.reject(foreign, reservationId),
        ];
      });
      assert.deepEqual(counts, [0, 0, 0, 0, 0]);
      const row = await queryOne<{ status: string; version: number }>(
        pg,
        "SELECT status, version FROM reservation.reservation WHERE id = $1",
        [reservationId],
      );
      assert.equal(row?.status, "RESERVED");
      assert.equal(row?.version, 1);
    });

    test("an in-scope guarded transition applies once and a repeat affects no row", async () => {
      const own = scope("NGO", ngoOrg);
      const [first, second] = await uow().run(async (ctx) => [
        await ctx.repositories.reservations.cancel(own, reservationId),
        await ctx.repositories.reservations.cancel(own, reservationId),
      ]);
      assert.equal(first, 1);
      assert.equal(second, 0);
    });
  },
);
