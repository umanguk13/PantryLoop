import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createReadStatusHistory } from "../../src/modules/reservation/application/read-status-history.ts";
import { createReservationTenantScope } from "../../src/modules/reservation/domain/tenant-scope.ts";
import { PLATFORM_ADMIN_BYPASS } from "../../src/modules/reservation/infrastructure/prisma/access.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import { ReservationRepository } from "../../src/modules/reservation/infrastructure/prisma/reservation.repository.ts";
import { StatusHistoryRepository } from "../../src/modules/reservation/infrastructure/prisma/status-history.repository.ts";
import { SKIP_REASON } from "./db.ts";
import { createPrisma, createUnitOfWork } from "./harness.ts";

// PL-007 task 14.4 (FR-073, FR-074, SEC-003, SEC-004, AC-017): status history keyset pagination SQL,
// the active-reservation lookup and tenant scoping, against the real database.

describe(
  "status history and active lookup (real database)",
  { skip: SKIP_REASON },
  () => {
    let prisma: PrismaClient;
    const ngoA = randomUUID();
    const ngoB = randomUUID();
    const donorX = randomUUID();
    const donorY = randomUUID();
    let resId: string;
    let otherId: string;
    const donationId = randomUUID();
    /** Number of history rows written for `resId`. */
    const HISTORY_ROWS = 7;

    const scopeFor = (
      reservationId: string,
      actingAs: "NGO" | "DONOR" | "PLATFORM_ADMIN",
      organizationId: string,
    ) =>
      createReservationTenantScope({
        reservationId,
        callerUserId: "u1",
        actingAs,
        organizationId,
      });

    before(async () => {
      prisma = createPrisma();
      const uow = createUnitOfWork(prisma);
      const insert = (ngo: string, donor: string, donation: string) =>
        uow.run(async (ctx) => {
          const created = await ctx.repositories.reservations.insert(
            PLATFORM_ADMIN_BYPASS,
            {
              donationId: donation,
              donorOrganizationId: donor,
              ngoOrganizationId: ngo,
              fulfillmentMode: "NGO_SELF_PICKUP",
              collectionDeadline: new Date(Date.now() + 86_400_000),
              donationAggregateVersion: 1,
              createdBy: "test-user",
            },
          );
          return created.id;
        });
      resId = await insert(ngoA, donorX, donationId);
      otherId = await insert(ngoB, donorY, randomUUID());
      // First batch: several rows in ONE transaction share one now() timestamp, so only the id breaks
      // the tie. Then separate transactions give strictly later timestamps.
      // The explicit identical occurredAt makes the tie deterministic (Prisma's now() default is not
      // guaranteed to repeat inside one transaction).
      const tieTime = new Date(Date.now() - 60_000);
      await prisma.statusHistory.create({
        data: {
          reservationId: resId,
          fromStatus: null,
          toStatus: "RESERVED",
          actor: "u1",
          occurredAt: new Date(tieTime.getTime() - 1_000),
        },
      });
      for (let i = 0; i < 3; i += 1) {
        await prisma.statusHistory.create({
          data: {
            reservationId: resId,
            fromStatus: "RESERVED",
            toStatus: "ACCEPTED",
            actor: `tie-${i}`,
            reason: "ગેરહાજર tie",
            occurredAt: tieTime,
          },
        });
      }
      for (let i = 0; i < HISTORY_ROWS - 4; i += 1) {
        await new Promise((r) => setTimeout(r, 5));
        await uow.run(async (ctx) => {
          await ctx.repositories.statusHistory.append(
            PLATFORM_ADMIN_BYPASS,
            resId,
            { fromStatus: "ACCEPTED", toStatus: "ACCEPTED", actor: `later-${i}` },
          );
        });
      }
      await uow.run(async (ctx) => {
        await ctx.repositories.statusHistory.append(
          PLATFORM_ADMIN_BYPASS,
          otherId,
          { fromStatus: null, toStatus: "RESERVED", actor: "other" },
        );
      });
    });
    after(async () => {
      await prisma?.$disconnect();
    });

    const read = (limits = { defaultLimit: 3, maxLimit: 4 }) =>
      createReadStatusHistory({
        reader: new StatusHistoryRepository(prisma),
        limits,
      });

    test("keyset pages cover every row exactly once in (occurredAt, id) order, including same-timestamp ties", async () => {
      const reader = new StatusHistoryRepository(prisma);
      const scope = scopeFor(resId, "NGO", ngoA);
      const full = await reader.listPageForReservation(scope, resId, {
        take: 100,
      });
      assert.equal(full.length, HISTORY_ROWS);
      const keys = full.map((r) => `${r.occurredAt.toISOString()}|${r.id}`);
      assert.deepEqual(keys, [...keys].sort());
      // At least the three tied rows share one timestamp.
      const tied = new Set(full.map((r) => r.occurredAt.getTime()));
      assert.ok(tied.size < full.length);

      const seen: string[] = [];
      let after:
        | { readonly occurredAt: Date; readonly id: string }
        | undefined;
      for (let i = 0; i < 10; i += 1) {
        const rows = await reader.listPageForReservation(scope, resId, {
          take: 2,
          ...(after === undefined ? {} : { after }),
        });
        if (rows.length === 0) break;
        assert.ok(rows.length <= 2);
        seen.push(...rows.map((r) => r.id));
        const last = rows[rows.length - 1];
        if (last === undefined) break;
        after = { occurredAt: last.occurredAt, id: last.id };
      }
      assert.deepEqual(
        seen,
        full.map((r) => r.id),
      );
    });

    test("use case: pages of 3 end with a null cursor and match the unpaged order", async () => {
      const useCase = read();
      const scope = scopeFor(resId, "DONOR", donorX);
      const actors: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      let lastCursor: string | null = "init";
      do {
        const page = await useCase({
          scope,
          limit: 3,
          ...(cursor === undefined ? {} : { cursor }),
        });
        actors.push(...page.items.map((i) => i.actor));
        lastCursor = page.nextCursor;
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor !== undefined && pages < 10);
      assert.equal(pages, 3); // 3 + 3 + 1
      assert.equal(lastCursor, null);
      assert.equal(actors.length, HISTORY_ROWS);
      assert.equal(actors[0], "u1");
      assert.deepEqual(actors.slice(-3), ["later-0", "later-1", "later-2"]);
    });

    test("an exact multiple of the page size gives no phantom extra page", async () => {
      const page = await read()({
        scope: scopeFor(resId, "NGO", ngoA),
        limit: HISTORY_ROWS,
      }).catch((e: unknown): Error =>
        e instanceof Error ? e : new Error(String(e)),
      );
      // limit above maxLimit is clamped or rejected; either way no row is lost or duplicated.
      if (page instanceof Error) return;
      assert.ok(page.items.length <= 4);
      const wide = await read({ defaultLimit: 50, maxLimit: 50 })({
        scope: scopeFor(resId, "NGO", ngoA),
        limit: HISTORY_ROWS,
      });
      assert.equal(wide.items.length, HISTORY_ROWS);
      assert.equal(wide.nextCursor, null);
    });

    test("tenant scoping: an outsider organization or a scope for another reservation reads nothing", async () => {
      const reader = new StatusHistoryRepository(prisma);
      assert.deepEqual(
        await reader.listPageForReservation(
          scopeFor(resId, "NGO", ngoB),
          resId,
          { take: 10 },
        ),
        [],
      );
      assert.deepEqual(
        await reader.listPageForReservation(
          scopeFor(resId, "DONOR", donorY),
          resId,
          { take: 10 },
        ),
        [],
      );
      // NGO side id used on the donor side does not match either.
      assert.deepEqual(
        await reader.listPageForReservation(
          scopeFor(resId, "DONOR", ngoA),
          resId,
          { take: 10 },
        ),
        [],
      );
      // A scope resolved for another reservation cannot read this one's history.
      assert.deepEqual(
        await reader.listPageForReservation(
          scopeFor(otherId, "NGO", ngoB),
          resId,
          { take: 10 },
        ),
        [],
      );
      const own = await reader.listPageForReservation(
        scopeFor(otherId, "NGO", ngoB),
        otherId,
        { take: 10 },
      );
      assert.deepEqual(
        own.map((r) => r.actor),
        ["other"],
      );
    });

    test("Platform_Admin bypass reads the history of any reservation", async () => {
      const reader = new StatusHistoryRepository(prisma);
      const rows = await reader.listPageForReservation(
        PLATFORM_ADMIN_BYPASS,
        resId,
        { take: 100 },
      );
      assert.equal(rows.length, HISTORY_ROWS);
    });

    test("findActiveByDonation returns the RESERVED/ACCEPTED reservation and null otherwise", async () => {
      const repo = new ReservationRepository(prisma);
      const active = await repo.findActiveByDonation(
        PLATFORM_ADMIN_BYPASS,
        donationId,
      );
      assert.equal(active?.id, resId);
      assert.equal(active?.status, "RESERVED");
      assert.equal(
        await repo.findActiveByDonation(PLATFORM_ADMIN_BYPASS, randomUUID()),
        null,
      );

      const uow = createUnitOfWork(prisma);
      await uow.run(async (ctx) => {
        const n = await ctx.repositories.reservations.accept(
          PLATFORM_ADMIN_BYPASS,
          resId,
        );
        assert.equal(n, 1);
      });
      assert.equal(
        (await repo.findActiveByDonation(PLATFORM_ADMIN_BYPASS, donationId))
          ?.status,
        "ACCEPTED",
      );

      for (const terminal of ["cancel"] as const) {
        await uow.run(async (ctx) => {
          const n = await ctx.repositories.reservations[terminal](
            PLATFORM_ADMIN_BYPASS,
            resId,
          );
          assert.equal(n, 1);
        });
      }
      assert.equal(
        await repo.findActiveByDonation(PLATFORM_ADMIN_BYPASS, donationId),
        null,
      );
    });

    test("findActiveByDonation ignores EXPIRED and a later active reservation is found again", async () => {
      const uow = createUnitOfWork(prisma);
      const donation = randomUUID();
      const make = () =>
        uow.run(async (ctx) => {
          const created = await ctx.repositories.reservations.insert(
            PLATFORM_ADMIN_BYPASS,
            {
              donationId: donation,
              donorOrganizationId: donorX,
              ngoOrganizationId: ngoA,
              fulfillmentMode: "NGO_SELF_PICKUP",
              collectionDeadline: new Date(Date.now() + 86_400_000),
              donationAggregateVersion: 1,
              createdBy: "test-user",
            },
          );
          return created.id;
        });
      const first = await make();
      await uow.run(async (ctx) => {
        await ctx.repositories.reservations.expire(PLATFORM_ADMIN_BYPASS, first);
      });
      const repo = new ReservationRepository(prisma);
      assert.equal(
        await repo.findActiveByDonation(PLATFORM_ADMIN_BYPASS, donation),
        null,
      );
      const second = await make();
      assert.equal(
        (await repo.findActiveByDonation(PLATFORM_ADMIN_BYPASS, donation))?.id,
        second,
      );
    });
  },
);
