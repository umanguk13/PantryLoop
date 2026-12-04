// Privacy suite (task 11.1, PRV-001, PRV-002, PRV-004, PRV-005, AC-011, AC-012).
// Runs findPrivateData over every Notification, Template, Delivery_Attempt and
// Deep_Link produced through template management and the shared source-event handler
// for every catalog type, and proves recipient isolation for read, mark-read and
// unread-count. Synthetic fixtures against a disposable database only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import type { EventEnvelope } from "@pantryloop/contracts";
import { handleSourceEvent } from "../../src/modules/notification/application/handle-source-event.ts";
import { upsertTemplate } from "../../src/modules/notification/application/manage-templates.ts";
import { NOTIFICATION_TYPE_CATALOG } from "../../src/modules/notification/domain/notification-type-catalog.ts";
import { dummyPlaceholders } from "../../src/modules/notification/domain/validate-template.ts";
import type { Recipient } from "../../src/modules/notification/domain/notification-types.ts";
import { createChannelSenderRegistry } from "../../src/modules/notification/infrastructure/channels/registry.ts";
import { createPrismaClient } from "../../src/modules/notification/infrastructure/prisma/client.ts";
import { NotificationRepository } from "../../src/modules/notification/infrastructure/prisma/notification.repository.ts";
import { UnitOfWork } from "../../src/modules/notification/infrastructure/prisma/unit-of-work.ts";

const databaseUrl = process.env["PL009_TEST_DATABASE_URL"];
const skip = !databaseUrl
  ? "requires an explicitly configured disposable notification database"
  : false;

test(
  "every produced notification artifact is private-data free and recipient-isolated",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    const prisma = createPrismaClient(databaseUrl);
    const uow = new UnitOfWork(prisma);
    const deps = {
      uow,
      channels: createChannelSenderRegistry(),
      policy: {
        defaultChannelEnabled: {
          RESERVATIONS: true,
          VERIFICATION: true,
          FULFILLMENT: true,
          SYSTEM: true,
        },
        fallbackLocale: `pv-${randomUUID().slice(0, 8)}`,
        listDefaultLimit: 20,
        listMaxLimit: 100,
      },
    };
    const locale = deps.policy.fallbackLocale;
    const organizationId = `org-${randomUUID()}`;
    const userA = `priv-a-${randomUUID()}`;
    const userB = `priv-b-${randomUUID()}`;
    const eventIds: string[] = [];
    try {
      // One template and one synthetic event per catalog type.
      for (const def of NOTIFICATION_TYPE_CATALOG) {
        const fields = [...def.allowedPlaceholderFields];
        await upsertTemplate({ uow }, "privacy-suite", {
          notificationType: def.notificationType,
          locale,
          titlePattern: `${def.notificationType.replaceAll("_", " ")} update`,
          bodyPattern: fields.map((name) => `{${name}}`).join(" "),
        });
        const eventId = randomUUID();
        eventIds.push(eventId);
        const envelope: EventEnvelope = {
          eventId,
          eventType: "PrivacySuiteFixture",
          schemaVersion: 1,
          occurredAt: new Date().toISOString(),
          correlationId: "pl009-privacy",
          causationId: null,
          producer: "notification-service",
          aggregateId: def.notificationType,
          payload: {},
        };
        const role = [...def.roleTarget][0];
        assert.ok(role);
        const recipient: Recipient = { userId: userA, organizationId, role };
        assert.equal(
          await handleSourceEvent(deps, envelope, {
            definition: def,
            resolveRecipients: () => [recipient],
            extractPlaceholders: () => dummyPlaceholders(def),
          }),
          "created",
        );
      }

      // Zero findings over every stored artifact produced above (AC-011).
      const notifications = await prisma.notification.findMany({
        where: { userId: userA },
      });
      assert.equal(notifications.length, NOTIFICATION_TYPE_CATALOG.length);
      for (const row of notifications) {
        assert.deepEqual(
          findPrivateData({
            title: row.title,
            body: row.body,
            deepLink: row.deepLink,
          }),
          [],
          row.notificationType,
        );
      }
      const templates = await prisma.template.findMany({ where: { locale } });
      assert.equal(templates.length, NOTIFICATION_TYPE_CATALOG.length);
      for (const row of templates) {
        assert.deepEqual(
          findPrivateData({
            titlePattern: row.titlePattern,
            bodyPattern: row.bodyPattern,
          }),
          [],
          row.notificationType,
        );
      }
      const attempts = await prisma.deliveryAttempt.findMany({
        where: { notificationId: { in: notifications.map((row) => row.id) } },
      });
      assert.equal(attempts.length, notifications.length);
      for (const row of attempts) {
        assert.deepEqual(
          findPrivateData({ channel: row.channel, status: row.status }),
          [],
        );
      }

      // AC-012 / PRV-004: user B sees nothing addressed to user A.
      const first = notifications[0];
      assert.ok(first);
      await prisma.$transaction(async (tx) => {
        const repo = new NotificationRepository(tx);
        const scopeB = { userId: userB, organizationId };
        assert.equal(await repo.find(scopeB, first.id), null);
        assert.equal(await repo.markRead(scopeB, first.id, new Date()), null);
        assert.equal((await repo.list(scopeB, { limit: 50 })).length, 0);
        assert.deepEqual(await repo.unreadCounts(scopeB), []);
      });
      const untouched = await prisma.notification.findUnique({
        where: { id: first.id },
      });
      assert.equal(untouched?.readState, "UNREAD");
    } finally {
      await prisma.$disconnect();
    }
  },
);
