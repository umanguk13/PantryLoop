// Source-event handler integration tests (task 7.1; properties 1, 3, 10 and 11).
// Synthetic recipients and envelopes against a disposable PostgreSQL database only.
// This is not evidence of real event consumption: the per-producer consumers remain
// blocked on approved recipient-resolution contracts (tasks 7.2-7.4).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { EventEnvelope } from "@pantryloop/contracts";
import { handleSourceEvent } from "../../src/modules/notification/application/handle-source-event.ts";
import type { SourceEventBinding } from "../../src/modules/notification/application/handle-source-event.ts";
import { upsertTemplate } from "../../src/modules/notification/application/manage-templates.ts";
import { findNotificationTypeDefinition } from "../../src/modules/notification/domain/notification-type-catalog.ts";
import type { Recipient } from "../../src/modules/notification/domain/notification-types.ts";
import { createChannelSenderRegistry } from "../../src/modules/notification/infrastructure/channels/registry.ts";
import { createPrismaClient } from "../../src/modules/notification/infrastructure/prisma/client.ts";
import { UnitOfWork } from "../../src/modules/notification/infrastructure/prisma/unit-of-work.ts";
import type { NotificationPolicyConfig } from "../../src/modules/notification/infrastructure/policy/policy-config.ts";

const databaseUrl = process.env["PL009_TEST_DATABASE_URL"];
const skip = !databaseUrl
  ? "requires an explicitly configured disposable notification database"
  : false;

const policy: NotificationPolicyConfig = {
  defaultChannelEnabled: {
    RESERVATIONS: true,
    VERIFICATION: true,
    FULFILLMENT: true,
    SYSTEM: true,
  },
  fallbackLocale: "en",
  listDefaultLimit: 20,
  listMaxLimit: 100,
};

const accepted = findNotificationTypeDefinition("RESERVATION_ACCEPTED");
const membership = findNotificationTypeDefinition("MEMBERSHIP_CHANGED");

const envelope = (
  eventId: string,
  payload: Record<string, unknown>,
): EventEnvelope => ({
  eventId,
  eventType: "ReservationAccepted",
  schemaVersion: 1,
  occurredAt: new Date().toISOString(),
  correlationId: "pl009-test",
  causationId: null,
  producer: "reservation-service",
  aggregateId: String(payload["reservationId"] ?? "unknown"),
  payload,
});

/** Synthetic test binding: recipients come from the test payload itself. */
const binding = (
  def: NonNullable<typeof accepted>,
  recipients: readonly Recipient[],
  placeholders: Readonly<Record<string, string | number>>,
): SourceEventBinding => ({
  definition: def,
  resolveRecipients: () => recipients,
  extractPlaceholders: () => placeholders,
});

test(
  "the shared source-event handler is idempotent, suppressing and fail-closed",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    assert.ok(accepted && membership);
    const prisma = createPrismaClient(databaseUrl);
    const uow = new UnitOfWork(prisma);
    const channels = createChannelSenderRegistry();
    const deps = { uow, channels, policy };
    const organizationId = `org-${randomUUID()}`;
    const recipient = (role: Recipient["role"] = "NGO_ADMIN"): Recipient => ({
      userId: `user-${randomUUID()}`,
      organizationId,
      role,
    });
    const reservationId = randomUUID();
    const placeholders = { reservationId };
    try {
      // Property 10: no template in the fallback locale -> no partial notification.
      const noTemplateUser = recipient();
      const before = await prisma.deliveryAttempt.count({
        where: { status: "TEMPLATE_MISSING" },
      });
      assert.equal(
        await handleSourceEvent(
          deps,
          envelope(randomUUID(), {}),
          binding(accepted, [noTemplateUser], placeholders),
        ),
        "templateMissing",
      );
      assert.equal(
        await prisma.notification.count({
          where: { userId: noTemplateUser.userId },
        }),
        0,
      );
      assert.equal(
        await prisma.deliveryAttempt.count({
          where: { status: "TEMPLATE_MISSING" },
        }),
        before + 1,
      );

      // Template management (task 9.8) activates a validated version and audits it.
      await upsertTemplate({ uow }, "test-admin", {
        notificationType: "RESERVATION_ACCEPTED",
        locale: "en",
        titlePattern: "Reservation accepted",
        bodyPattern: "Reservation {reservationId} was accepted.",
      });
      assert.equal(
        await prisma.auditEvent.count({
          where: { action: "TEMPLATE_CHANGED", actor: "test-admin" },
        }),
        1,
      );

      // Creation persists the Notification and its DELIVERED IN_APP attempt.
      const creationUser = recipient();
      const firstEventId = randomUUID();
      assert.equal(
        await handleSourceEvent(
          deps,
          envelope(firstEventId, {}),
          binding(accepted, [creationUser], placeholders),
        ),
        "created",
      );
      const created = await prisma.notification.findMany({
        where: { userId: creationUser.userId },
      });
      assert.equal(created.length, 1);
      assert.equal(created[0]?.title, "Reservation accepted");
      assert.equal(created[0]?.deepLink, `/reservations/${reservationId}`);
      assert.equal(created[0]?.sourceEventId, firstEventId);
      assert.deepEqual(
        (
          await prisma.deliveryAttempt.findMany({
            where: { notificationId: created[0]?.id ?? "" },
          })
        ).map((row) => [row.channel, row.status]),
        [["IN_APP", "DELIVERED"]],
      );

      // Property 1: duplicate delivery has no additional effect.
      assert.equal(
        await handleSourceEvent(
          deps,
          envelope(firstEventId, {}),
          binding(accepted, [creationUser], placeholders),
        ),
        "duplicate",
      );
      assert.equal(
        await prisma.notification.count({
          where: { userId: creationUser.userId },
        }),
        1,
      );

      // Two concurrent deliveries of one new event create exactly one effect.
      const concurrentUser = recipient();
      const concurrentId = randomUUID();
      const results = await Promise.all(
        [1, 2].map(() =>
          handleSourceEvent(
            deps,
            envelope(concurrentId, {}),
            binding(accepted, [concurrentUser], placeholders),
          ),
        ),
      );
      assert.deepEqual(results.sort(), ["created", "duplicate"]);
      assert.equal(
        await prisma.notification.count({
          where: { userId: concurrentUser.userId },
        }),
        1,
      );

      // Property 3: a disabling Preference suppresses without a Notification.
      const suppressedUser = recipient();
      await uow.run(({ preferences }) =>
        preferences.setUser(
          { userId: suppressedUser.userId, organizationId: null },
          "RESERVATIONS",
          "IN_APP",
          false,
        ),
      );
      const suppressedBefore = await prisma.deliveryAttempt.count({
        where: { status: "SUPPRESSED_BY_PREFERENCE" },
      });
      assert.equal(
        await handleSourceEvent(
          deps,
          envelope(randomUUID(), {}),
          binding(accepted, [suppressedUser], placeholders),
        ),
        "suppressed",
      );
      assert.equal(
        await prisma.notification.count({
          where: { userId: suppressedUser.userId },
        }),
        0,
      );
      assert.equal(
        await prisma.deliveryAttempt.count({
          where: { status: "SUPPRESSED_BY_PREFERENCE" },
        }),
        suppressedBefore + 1,
      );

      // FR-051 / property 11: an enabled stored-but-inactive channel records
      // exactly one NOT_IMPLEMENTED attempt alongside the DELIVERED IN_APP one.
      const emailUser = recipient();
      await uow.run(({ preferences }) =>
        preferences.setUser(
          { userId: emailUser.userId, organizationId: null },
          "RESERVATIONS",
          "EMAIL",
          true,
        ),
      );
      assert.equal(
        await handleSourceEvent(
          deps,
          envelope(randomUUID(), {}),
          binding(accepted, [emailUser], placeholders),
        ),
        "created",
      );
      const emailNotification = await prisma.notification.findFirst({
        where: { userId: emailUser.userId },
      });
      assert.deepEqual(
        (
          await prisma.deliveryAttempt.findMany({
            where: { notificationId: emailNotification?.id ?? "" },
            orderBy: { channel: "asc" },
          })
        ).map((row) => [row.channel, row.status]),
        [
          ["EMAIL", "NOT_IMPLEMENTED"],
          ["IN_APP", "DELIVERED"],
        ],
      );

      // FR-007: an admin-only type never reaches a staff recipient.
      assert.equal(
        await handleSourceEvent(
          deps,
          envelope(randomUUID(), {}),
          binding(membership, [recipient("NGO_STAFF")], {
            organizationId,
            role: "NGO_STAFF",
          }),
        ),
        "noRecipients",
      );

      // FR-042: an unset configured default fails closed and persists nothing,
      // so a later redelivery after configuration succeeds.
      const failClosedUser = recipient();
      const failClosedId = randomUUID();
      const unset = {
        uow,
        channels,
        policy: { listDefaultLimit: 20, listMaxLimit: 100 },
      };
      await assert.rejects(
        handleSourceEvent(
          unset,
          envelope(failClosedId, {}),
          binding(accepted, [failClosedUser], placeholders),
        ),
        (error: unknown) =>
          (error as { code?: string }).code === "POLICY_NOT_CONFIGURED",
      );
      assert.equal(
        await prisma.inbox.count({ where: { eventId: failClosedId } }),
        0,
      );
      assert.equal(
        await handleSourceEvent(
          deps,
          envelope(failClosedId, {}),
          binding(accepted, [failClosedUser], placeholders),
        ),
        "created",
      );

      // FS-014: a free-text placeholder cannot reach a stored deep link.
      const freeTextUser = recipient();
      const freeTextId = randomUUID();
      await assert.rejects(
        handleSourceEvent(
          deps,
          envelope(freeTextId, {}),
          binding(accepted, [freeTextUser], {
            reservationId: "free text value",
          }),
        ),
      );
      assert.equal(
        await prisma.notification.count({
          where: { userId: freeTextUser.userId },
        }),
        0,
      );
    } finally {
      await prisma.$disconnect();
    }
  },
);
