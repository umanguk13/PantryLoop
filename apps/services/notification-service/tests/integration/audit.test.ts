// Audit integration tests (task 11.2, FR-060, FR-061, SEC-007): Preference and
// Template writes are audited atomically with an AuditEventRecorded outbox row that
// carries no private data, and the runtime role cannot rewrite audit history.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import { putUserPreference } from "../../src/modules/notification/application/manage-preferences.ts";
import { upsertTemplate } from "../../src/modules/notification/application/manage-templates.ts";
import { createPrismaClient } from "../../src/modules/notification/infrastructure/prisma/client.ts";
import { UnitOfWork } from "../../src/modules/notification/infrastructure/prisma/unit-of-work.ts";

const databaseUrl = process.env["PL009_TEST_DATABASE_URL"];
const skip = !databaseUrl
  ? "requires an explicitly configured disposable notification database"
  : false;

test(
  "preference and template writes audit atomically without private data",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    const prisma = createPrismaClient(databaseUrl);
    const uow = new UnitOfWork(prisma);
    const user = `audit-user-${randomUUID()}`;
    const policy = {
      defaultChannelEnabled: { SYSTEM: true as const },
      listDefaultLimit: 20,
      listMaxLimit: 100,
    };
    try {
      // A write and its audit roll back together: nothing persists on failure.
      await assert.rejects(
        uow.run(async (ctx) => {
          await ctx.preferences.setUser(
            { userId: user, organizationId: null },
            "SYSTEM",
            "IN_APP",
            true,
          );
          await ctx.audit.record({
            actor: user,
            outcome: "SUCCESS",
            entry: {
              action: "PREFERENCE_CHANGED",
              resource: "preference",
              metadata: {
                scope: "USER",
                category: "SYSTEM",
                channel: "IN_APP",
                enabled: true,
              },
            },
          });
          throw new Error("deliberate rollback");
        }),
      );
      assert.equal(
        await prisma.preference.count({ where: { userId: user } }),
        0,
      );
      assert.equal(
        await prisma.auditEvent.count({ where: { actor: user } }),
        0,
      );

      // A successful Preference write persists the row, the audit row and the
      // outbox event together, with zero private-data findings.
      await putUserPreference(
        { uow, policy },
        { userId: user, organizationId: null },
        { category: "SYSTEM", channel: "IN_APP", enabled: false },
      );
      const preferenceAudit = await prisma.auditEvent.findMany({
        where: { actor: user, action: "PREFERENCE_CHANGED" },
      });
      assert.equal(preferenceAudit.length, 1);
      assert.deepEqual(findPrivateData(preferenceAudit[0]?.metadata), []);
      const correlationId = preferenceAudit[0]?.correlationId;
      assert.ok(correlationId);
      const outboxRows = await prisma.outbox.findMany({
        where: { eventType: "AuditEventRecorded" },
        orderBy: { createdAt: "desc" },
        take: 10,
      });
      const emitted = outboxRows.find(
        (row) =>
          (row.payload as { payload?: { actor?: string } }).payload?.actor ===
          user,
      );
      assert.ok(emitted, "the outbox row of the preference write exists");
      assert.deepEqual(findPrivateData(emitted.payload), []);

      // A Template write audits the activated version (task 9.8, AC-010).
      const templateActor = `audit-admin-${randomUUID()}`;
      const row = await upsertTemplate({ uow }, templateActor, {
        notificationType: "ORGANIZATION_SUSPENDED",
        locale: `xx-${randomUUID().slice(0, 8)}`,
        titlePattern: "Organization suspended",
        bodyPattern: "Organization {organizationId} was suspended.",
      });
      assert.equal(row.isActive, true);
      assert.equal(row.version, 1);
      const templateAudit = await prisma.auditEvent.findMany({
        where: { actor: templateActor, action: "TEMPLATE_CHANGED" },
      });
      assert.equal(templateAudit.length, 1);
      assert.deepEqual(findPrivateData(templateAudit[0]?.metadata), []);

      // A second version deactivates the first and audits again.
      const second = await upsertTemplate({ uow }, templateActor, {
        notificationType: "ORGANIZATION_SUSPENDED",
        locale: row.locale,
        titlePattern: "Organization suspended",
        bodyPattern: "Organization {organizationId} remains suspended.",
      });
      assert.equal(second.version, 2);
      assert.equal(
        await prisma.template.count({
          where: {
            notificationType: "ORGANIZATION_SUSPENDED",
            locale: row.locale,
            isActive: true,
          },
        }),
        1,
      );

      // FR-021: an invalid template is rejected, never activated, never audited.
      await assert.rejects(
        upsertTemplate({ uow }, templateActor, {
          notificationType: "ORGANIZATION_SUSPENDED",
          locale: row.locale,
          titlePattern: "Call {contactPhone}",
          bodyPattern: "x",
        }),
        (error: unknown) =>
          (error as { code?: string }).code === "VALIDATION_FAILED",
      );
      assert.equal(
        await prisma.auditEvent.count({ where: { actor: templateActor } }),
        2,
      );

      // SEC-007: the runtime role cannot UPDATE or DELETE audit rows.
      await assert.rejects(
        prisma.$executeRaw`UPDATE "notification"."audit_event" SET "outcome" = 'X' WHERE "actor" = ${user}`,
      );
      await assert.rejects(
        prisma.$executeRaw`DELETE FROM "notification"."audit_event" WHERE "actor" = ${user}`,
      );
    } finally {
      await prisma.$disconnect();
    }
  },
);
