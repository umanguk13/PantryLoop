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
  "template selection and delivery attempts respect transaction boundaries",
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
    const notificationType = `test-${randomUUID()}`;
    const rolledBackId = randomUUID();
    let attemptId: string | undefined;
    try {
      for (const [version, isActive] of [
        [1, true],
        [2, true],
        [3, false],
      ] as const) {
        await prisma.template.create({
          data: {
            notificationType,
            locale: "en",
            version,
            isActive,
            titlePattern: "Title",
            bodyPattern: "Body",
          },
        });
      }
      await uow.run(async ({ templates, deliveryAttempts }) => {
        assert.equal(
          (await templates.findActive(notificationType, "en"))?.version,
          2,
        );
        assert.equal(await templates.findActive(notificationType, "fr"), null);
        const attempt = await deliveryAttempts.create({
          channel: "IN_APP",
          status: "TEMPLATE_MISSING",
        });
        attemptId = attempt.id;
      });
      assert.ok(attemptId);
      await assert.rejects(
        uow.run(async ({ deliveryAttempts }) => {
          await deliveryAttempts.create({
            id: rolledBackId,
            channel: "EMAIL",
            status: "NOT_IMPLEMENTED",
          });
          throw new Error("rollback");
        }),
        { message: "rollback" },
      );
      assert.equal(
        await prisma.deliveryAttempt.count({ where: { id: rolledBackId } }),
        0,
      );
      assert.ok(
        await prisma.deliveryAttempt.findUnique({ where: { id: attemptId } }),
      );
    } finally {
      if (attemptId)
        await prisma.deliveryAttempt.delete({ where: { id: attemptId } });
      await prisma.template.deleteMany({ where: { notificationType } });
      await prisma.$disconnect();
    }
  },
);
