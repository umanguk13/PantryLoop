import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import fc from "fast-check";
import { createPrismaClient } from "../src/modules/notification/infrastructure/prisma/client.ts";
import { NotificationRepository } from "../src/modules/notification/infrastructure/prisma/notification.repository.ts";

const databaseUrl = process.env["PL009_TEST_DATABASE_URL"];
const skip = !databaseUrl
  ? "requires an explicitly configured disposable notification database"
  : false;

test(
  "generated recipient scopes and read operations preserve isolation",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    assert.ok(
      ["localhost", "127.0.0.1", "[::1]", "::1"].includes(
        new URL(databaseUrl).hostname,
      ),
    );
    const prisma = createPrismaClient(databaseUrl);
    const category = fc.constantFrom(
      "SYSTEM" as const,
      "VERIFICATION" as const,
    );
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.record({
              ownUser: fc.boolean(),
              ownOrganization: fc.boolean(),
              category,
              initiallyRead: fc.boolean(),
            }),
            { minLength: 1, maxLength: 8 },
          ),
          category,
          async (generated, selectedCategory) => {
            const scope = {
              userId: `user-${randomUUID()}`,
              organizationId: `org-${randomUUID()}`,
            };
            const otherUser = `user-${randomUUID()}`;
            const otherOrganization = `org-${randomUUID()}`;
            const initialReadAt = new Date("2026-01-01T00:00:00.000Z");
            const firstReadAt = new Date("2027-01-01T00:00:00.000Z");
            const allReadAt = new Date("2028-01-01T00:00:00.000Z");
            const guaranteedUnread = {
              ownUser: true,
              ownOrganization: true,
              category: selectedCategory,
              initiallyRead: false,
            };
            const rows = [guaranteedUnread, guaranteedUnread, ...generated].map(
              (item) => ({
                id: randomUUID(),
                userId: item.ownUser ? scope.userId : otherUser,
                organizationId: item.ownOrganization
                  ? scope.organizationId
                  : otherOrganization,
                notificationType: "TEST",
                category: item.category,
                title: "Test",
                body: "Synthetic property test",
                deepLink: "/notifications",
                sourceEventId: randomUUID(),
                readState: item.initiallyRead ? "READ" : "UNREAD",
                readAt: item.initiallyRead ? initialReadAt : null,
              }),
            );
            const ids = rows.map((row) => row.id);
            try {
              await prisma.notification.createMany({ data: rows });
              await prisma.$transaction(async (tx) => {
                const repo = new NotificationRepository(tx);
                const ownRows = rows.filter(
                  (row) =>
                    row.userId === scope.userId &&
                    row.organizationId === scope.organizationId,
                );
                const listed = await repo.list(scope, { limit: 20 });
                assert.deepEqual(
                  listed.map((row) => row.id).sort(),
                  ownRows.map((row) => row.id).sort(),
                );
                for (const row of rows) {
                  assert.equal(
                    (await repo.find(scope, row.id))?.id ?? null,
                    ownRows.includes(row) ? row.id : null,
                  );
                }
                const counts = await repo.unreadCounts(scope);
                assert.equal(
                  counts.reduce((total, count) => total + count._count._all, 0),
                  ownRows.filter((row) => row.readState === "UNREAD").length,
                );
                const first = ownRows[0];
                if (first) {
                  const read = await repo.markRead(
                    scope,
                    first.id,
                    firstReadAt,
                  );
                  const again = await repo.markRead(scope, first.id, allReadAt);
                  assert.equal(
                    again?.readAt?.toISOString(),
                    read?.readAt?.toISOString(),
                  );
                }
                const before = await tx.notification.findMany({
                  where: { id: { in: ids } },
                });
                const expected = before.filter(
                  (row) =>
                    row.userId === scope.userId &&
                    row.organizationId === scope.organizationId &&
                    row.category === selectedCategory &&
                    row.readState === "UNREAD",
                );
                const result = await repo.markAllRead(
                  scope,
                  allReadAt,
                  selectedCategory,
                );
                assert.equal(result.count, expected.length);
                const after = await tx.notification.findMany({
                  where: { id: { in: ids } },
                });
                for (const row of after) {
                  const previous = before.find((item) => item.id === row.id);
                  assert.ok(previous);
                  const changed = expected.some((item) => item.id === row.id);
                  assert.equal(
                    row.readState,
                    changed ? "READ" : previous.readState,
                  );
                  assert.equal(
                    row.readAt?.toISOString() ?? null,
                    changed
                      ? allReadAt.toISOString()
                      : (previous.readAt?.toISOString() ?? null),
                  );
                }
              });
            } finally {
              await prisma.notification.deleteMany({
                where: { id: { in: ids } },
              });
            }
          },
        ),
        { numRuns: 30 },
      );
    } finally {
      await prisma.$disconnect();
    }
  },
);
test(
  "recipient isolation and idempotent read state persist across transactions",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    const parsed = new URL(databaseUrl);
    assert.ok(
      ["localhost", "127.0.0.1", "[::1]", "::1"].includes(parsed.hostname),
    );
    const prisma = createPrismaClient(databaseUrl);
    const scope = {
      userId: `user-${randomUUID()}`,
      organizationId: `org-${randomUUID()}`,
    };
    const other = {
      userId: `user-${randomUUID()}`,
      organizationId: scope.organizationId,
    };
    const wrongOrganization = { userId: scope.userId, organizationId: null };
    const firstReadAt = new Date("2026-01-01T00:00:00.000Z");
    let ids: string[] = [];
    try {
      const rows = await Promise.all(
        ["SYSTEM", "VERIFICATION"].map((category) =>
          prisma.notification.create({
            data: {
              ...scope,
              notificationType: "TEST",
              category,
              title: "Test",
              body: "Test",
              deepLink: "/notifications",
              sourceEventId: randomUUID(),
            },
          }),
        ),
      );
      ids = rows.map((row) => row.id);
      const first = rows[0];
      assert.ok(first);
      await prisma.$transaction(async (tx) => {
        const repo = new NotificationRepository(tx);
        assert.equal(await repo.find(other, first.id), null);
        assert.equal(await repo.find(wrongOrganization, first.id), null);
        assert.equal(await repo.markRead(other, first.id, firstReadAt), null);
        assert.equal((await repo.list(other, { limit: 10 })).length, 0);
        assert.equal((await repo.unreadCounts(other)).length, 0);
        const read = await repo.markRead(scope, first.id, firstReadAt);
        assert.equal(read?.readAt?.toISOString(), firstReadAt.toISOString());
        const again = await repo.markRead(
          scope,
          first.id,
          new Date("2027-01-01T00:00:00.000Z"),
        );
        assert.equal(again?.readAt?.toISOString(), firstReadAt.toISOString());
        assert.equal((await repo.unreadCounts(scope))[0]?._count._all, 1);
      });
      const updates = await Promise.all(
        [1, 2].map(() =>
          prisma.$transaction((tx) =>
            new NotificationRepository(tx).markAllRead(
              scope,
              firstReadAt,
              "VERIFICATION",
            ),
          ),
        ),
      );
      assert.equal(
        updates.reduce((sum, value) => sum + value.count, 0),
        1,
      );
      const afterRefresh = await prisma.$transaction((tx) =>
        new NotificationRepository(tx).list(scope, { limit: 10 }),
      );
      assert.equal(afterRefresh.length, 2);
      assert.ok(afterRefresh.every((row) => row.readState === "READ"));
    } finally {
      if (ids.length > 0) {
        await prisma.notification.deleteMany({
          where: { id: { in: ids }, ...scope },
        });
      }
      await prisma.$disconnect();
    }
  },
);
