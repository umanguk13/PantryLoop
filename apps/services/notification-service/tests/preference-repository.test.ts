import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createPrismaClient } from "../src/modules/notification/infrastructure/prisma/client.ts";
import { UnitOfWork } from "../src/modules/notification/infrastructure/prisma/unit-of-work.ts";

const databaseUrl = process.env["PL009_TEST_DATABASE_URL"];
const skip = !databaseUrl
  ? "requires an explicitly configured disposable notification database"
  : false;

test(
  "preferences are scoped, atomically upserted, and rolled back with the unit of work",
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
    const uow = new UnitOfWork(prisma);
    const scope = {
      userId: `user-${randomUUID()}`,
      organizationId: `org-${randomUUID()}`,
    };
    const other = {
      userId: `user-${randomUUID()}`,
      organizationId: `org-${randomUUID()}`,
    };
    try {
      await uow.run(async ({ preferences }) => {
        await preferences.setUser(scope, "SYSTEM", "IN_APP", true);
        await preferences.setOrganization(scope, "SYSTEM", "IN_APP", false);
        assert.equal(
          await preferences.findUser(other, "SYSTEM", "IN_APP"),
          null,
        );
        assert.equal(
          await preferences.findOrganization(other, "SYSTEM", "IN_APP"),
          null,
        );
      });
      await Promise.all(
        [true, false].map((enabled) =>
          uow.run(({ preferences }) =>
            preferences.setUser(scope, "SYSTEM", "IN_APP", enabled),
          ),
        ),
      );
      assert.equal(
        await prisma.preference.count({
          where: {
            userId: scope.userId,
            category: "SYSTEM",
            channel: "IN_APP",
          },
        }),
        1,
      );
      await assert.rejects(
        uow.run(async ({ preferences }) => {
          await preferences.setUser(scope, "VERIFICATION", "IN_APP", true);
          throw new Error("rollback");
        }),
        { message: "rollback" },
      );
      assert.equal(
        await prisma.preference.count({
          where: { userId: scope.userId, category: "VERIFICATION" },
        }),
        0,
      );
      await assert.rejects(
        uow.run(({ preferences }) =>
          preferences.setOrganization(
            { ...scope, organizationId: null },
            "SYSTEM",
            "IN_APP",
            true,
          ),
        ),
      );
    } finally {
      await prisma.preference.deleteMany({
        where: {
          OR: [
            { userId: scope.userId },
            { organizationId: scope.organizationId },
          ],
        },
      });
      await prisma.$disconnect();
    }
  },
);
