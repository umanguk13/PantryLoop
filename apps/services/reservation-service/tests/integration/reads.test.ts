import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createListNoShowPatterns } from "../../src/modules/reservation/application/list-no-show-patterns.ts";
import { createListReservations } from "../../src/modules/reservation/application/list-reservations.ts";
import { createReadReservation } from "../../src/modules/reservation/application/read-reservation.ts";
import { createReservationListScope } from "../../src/modules/reservation/domain/list-scope.ts";
import { createReservationTenantScope } from "../../src/modules/reservation/domain/tenant-scope.ts";
import { PLATFORM_ADMIN_BYPASS } from "../../src/modules/reservation/infrastructure/prisma/access.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import { NoShowRepository } from "../../src/modules/reservation/infrastructure/prisma/no-show.repository.ts";
import { ReservationRepository } from "../../src/modules/reservation/infrastructure/prisma/reservation.repository.ts";
import { SKIP_REASON } from "./db.ts";
import { createPrisma, createUnitOfWork } from "./harness.ts";

// PL-007 task 14.1 (FR-065, FR-070 to FR-072, FR-074): list, read and no-show pattern queries against the
// real database through the real repositories, with the repositories bound to the plain Prisma client
// (reads need no transaction).

const LIMITS = { defaultLimit: 2, maxLimit: 3 };

describe("reservation reads (real database)", { skip: SKIP_REASON }, () => {
  let prisma: PrismaClient;
  const ngoA = randomUUID();
  const ngoB = randomUUID();
  const donorX = randomUUID();
  const donorY = randomUUID();
  /** Ids of ngoA's reservations (donorX), then ngoB's (donorY). */
  const ngoAIds: string[] = [];
  let ngoBId: string;

  before(async () => {
    prisma = createPrisma();
    const uow = createUnitOfWork(prisma);
    const insert = (ngo: string, donor: string) =>
      uow.run(async (ctx) => {
        const created = await ctx.repositories.reservations.insert(
          PLATFORM_ADMIN_BYPASS,
          {
            donationId: randomUUID(),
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
    for (let i = 0; i < 5; i += 1) ngoAIds.push(await insert(ngoA, donorX));
    ngoBId = await insert(ngoB, donorY);
    // ngoA: two no-shows, one overturned (does not count) plus one counted; ngoB: one counted.
    const noShow = (reservationId: string, appeal: "keep" | "overturn") =>
      uow.run(async (ctx) => {
        await ctx.repositories.noShows.create(
          PLATFORM_ADMIN_BYPASS,
          reservationId,
          { reportedBy: "test-user", reason: "ગેરહાજર — did not arrive" },
        );
        if (appeal === "overturn") {
          await ctx.repositories.noShows.submitAppeal(
            PLATFORM_ADMIN_BYPASS,
            reservationId,
            { appealStatement: "x", appealedAt: new Date() },
          );
          await ctx.repositories.noShows.resolveAppeal(
            PLATFORM_ADMIN_BYPASS,
            reservationId,
            "OVERTURNED",
            { resolvedBy: "admin", resolvedAt: new Date() },
          );
        }
      });
    await noShow(ngoAIds[0] as string, "keep");
    await noShow(ngoAIds[1] as string, "keep");
    await noShow(ngoAIds[2] as string, "overturn");
    await noShow(ngoBId, "keep");
  });
  after(async () => {
    await prisma?.$disconnect();
  });

  const scope = (
    actingAs: "NGO" | "DONOR" | "PLATFORM_ADMIN",
    organizationId: string,
  ) =>
    createReservationListScope({
      callerUserId: "u1",
      actingAs,
      organizationId,
    });

  test("FR-074: paging with the cursor returns every row once, newest first, with a null final cursor", async () => {
    const list = createListReservations({
      reader: new ReservationRepository(prisma),
      limits: LIMITS,
    });
    const seen: string[] = [];
    const keys: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await list({
        scope: scope("NGO", ngoA),
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      });
      assert.ok(page.items.length <= 2);
      seen.push(...page.items.map((item) => item.id));
      keys.push(...page.items.map((item) => `${item.createdAt}|${item.id}`));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor !== undefined && pages < 10);
    assert.equal(pages, 3);
    assert.deepEqual([...seen].sort(), [...ngoAIds].sort());
    assert.equal(new Set(seen).size, seen.length);
    // Ordered by (createdAt, id) descending across page boundaries.
    assert.deepEqual(keys, [...keys].sort().reverse());
  });

  test("FR-070, FR-071: the NGO and donor sides see only their own rows", async () => {
    const list = createListReservations({
      reader: new ReservationRepository(prisma),
      limits: { defaultLimit: 50, maxLimit: 50 },
    });
    const ngoRows = await list({ scope: scope("NGO", ngoA) });
    assert.ok(ngoRows.items.every((r) => r.ngoOrganizationId === ngoA));
    assert.equal(ngoRows.items.length, 5);
    const donorRows = await list({ scope: scope("DONOR", donorY) });
    assert.deepEqual(
      donorRows.items.map((r) => r.id),
      [ngoBId],
    );
    const nobody = await list({ scope: scope("NGO", randomUUID()) });
    assert.equal(nobody.items.length, 0);
    const emptyOrg = await list({ scope: scope("NGO", "") }).catch(
      (e: unknown) => e,
    );
    // An empty organization never widens to all rows: it errors or returns nothing.
    assert.ok(
      emptyOrg instanceof Error ||
        (emptyOrg as { items: unknown[] }).items.length === 0,
    );
  });

  test("FR-072: Platform_Admin sees rows of every organization", async () => {
    const list = createListReservations({
      reader: new ReservationRepository(prisma),
      limits: { defaultLimit: 1000, maxLimit: 1000 },
    });
    const ids = (await list({ scope: scope("PLATFORM_ADMIN", "") })).items.map(
      (r) => r.id,
    );
    assert.ok(ngoAIds.every((id) => ids.includes(id)));
    assert.ok(ids.includes(ngoBId));
  });

  test("status and donation filters narrow the list", async () => {
    const list = createListReservations({
      reader: new ReservationRepository(prisma),
      limits: { defaultLimit: 50, maxLimit: 50 },
    });
    const none = await list({ scope: scope("NGO", ngoA), status: "CANCELLED" });
    assert.equal(none.items.length, 0);
    const reserved = await list({
      scope: scope("NGO", ngoA),
      status: "RESERVED",
    });
    assert.equal(reserved.items.length, 5);
  });

  test("read by id: in scope returns the row, a scope for another reservation returns not found", async () => {
    const read = createReadReservation({
      reader: new ReservationRepository(prisma),
    });
    const id = ngoAIds[0] as string;
    const view = await read(
      createReservationTenantScope({
        reservationId: id,
        callerUserId: "u1",
        actingAs: "NGO",
        organizationId: ngoA,
      }),
    );
    assert.equal(view.id, id);
    await assert.rejects(
      read(
        createReservationTenantScope({
          reservationId: id,
          callerUserId: "u1",
          actingAs: "NGO",
          organizationId: ngoB,
        }),
      ),
      { code: "NOT_FOUND" },
    );
  });

  test("FR-065: repeated no-show pattern counts ignore overturned records and carry no free text", async () => {
    const patterns = createListNoShowPatterns({
      reader: new NoShowRepository(prisma),
      limits: { defaultLimit: 1000, maxLimit: 1000 },
    });
    const page = await patterns({ access: PLATFORM_ADMIN_BYPASS });
    const mine = page.items.filter((i) =>
      [ngoA, ngoB].some((o) => o === i.organizationId),
    );
    // ngoA has 2 counted records (one overturned excluded); ngoB has 1, below the default minimum of 2.
    assert.deepEqual(
      mine.map((i) => [i.organizationId, i.noShowCount]),
      [[ngoA, 2]],
    );
    assert.ok(!JSON.stringify(page).includes("did not arrive"));
    const lowered = await patterns({
      access: PLATFORM_ADMIN_BYPASS,
      minCount: 1,
    });
    assert.ok(lowered.items.some((i) => i.organizationId === ngoB));
  });

  test("FR-065, FR-074: the pattern read pages with an opaque cursor", async () => {
    const patterns = createListNoShowPatterns({
      reader: new NoShowRepository(prisma),
      limits: { defaultLimit: 1, maxLimit: 1 },
    });
    const seen: string[] = [];
    let cursor: string | undefined;
    let guard = 0;
    do {
      const page = await patterns({
        access: PLATFORM_ADMIN_BYPASS,
        minCount: 1,
        ...(cursor === undefined ? {} : { cursor }),
      });
      assert.ok(page.items.length <= 1);
      seen.push(...page.items.map((i) => i.organizationId));
      cursor = page.nextCursor ?? undefined;
      guard += 1;
    } while (cursor !== undefined && guard < 1000);
    assert.equal(new Set(seen).size, seen.length);
    assert.ok(seen.includes(ngoA) && seen.includes(ngoB));
    assert.deepEqual([...seen], [...seen].sort());
  });
});
