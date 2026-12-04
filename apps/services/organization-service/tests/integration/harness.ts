import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createPrismaClient,
  type PrismaClient,
} from "../../src/modules/organization/infrastructure/prisma/client.ts";
import { createAuditWriter } from "../../src/modules/organization/infrastructure/audit/audit-writer.ts";
import { createOutboxWriter } from "../../src/modules/organization/infrastructure/outbox/outbox-writer.ts";
import {
  createRepositories,
  type OrganizationRepositories,
} from "../../src/modules/organization/infrastructure/prisma/repositories.ts";
import {
  createUnitOfWork,
  type OrganizationUnitOfWork,
} from "../../src/modules/organization/infrastructure/prisma/unit-of-work.ts";
import { buildMembershipChanged } from "../../src/messaging/events.ts";
import {
  createTenantScope,
  type TenantScope,
} from "../../src/modules/organization/domain/tenant-scope.ts";
import { MIG_URL, RT_URL, connect, type DbClient } from "./db.ts";

// Shared setup for the PL-003 task 4.7 integration tests. The service runs as organization_rt
// (real Prisma client, real unit of work and writers). Cleanup runs as organization_mig because the
// runtime role cannot DELETE from append-only tables such as audit_event.

export interface Harness {
  readonly prisma: PrismaClient;
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  readonly admin: DbClient;
  /** Unique marker for this run, used in actors, user ids and idempotency keys. */
  readonly tag: string;
  readonly orgIds: string[];
  readonly eventIds: string[];
  newOrganization(userId: string, type?: "DONOR" | "NGO"): Promise<string>;
  scopeFor(organizationId: string, userId: string): TenantScope;
  membershipEvent(
    organizationId: string,
    userId?: string,
  ): ReturnType<typeof buildMembershipChanged>;
  outboxCount(eventId: string): Promise<number>;
  close(): Promise<void>;
}

export async function createHarness(): Promise<Harness> {
  assert.ok(RT_URL && MIG_URL);
  const prisma = createPrismaClient({ databaseUrl: stripSchema(RT_URL) });
  const admin = await connect(MIG_URL);
  // Integration files run in parallel against the same tables under SERIALIZABLE, so the default
  // 3 attempts is not enough and made tests flaky (UnitOfWorkUnavailableError). Production keeps 3.
  const uow = createUnitOfWork(
    prisma,
    {
      createRepositories,
      createAuditWriter: (tx, outbox) => createAuditWriter(tx, outbox),
      createOutboxWriter: (tx) => createOutboxWriter(tx),
    },
    { maxAttempts: 10 },
  );
  const tag = `it47-${randomUUID()}`;
  const orgIds: string[] = [];
  const eventIds: string[] = [];

  const h: Harness = {
    prisma,
    uow,
    admin,
    tag,
    orgIds,
    eventIds,
    async newOrganization(userId, type = "DONOR") {
      const org = await uow.run(({ repositories }) =>
        repositories.organizations.createWithFirstAdmin({
          organizationType: type,
          displayName: `Display ${tag}`,
          legalName: `Legal ${tag}`,
          creatorUserId: userId,
          creatorRole: type === "DONOR" ? "DONOR_ADMIN" : "NGO_ADMIN",
        }),
      );
      orgIds.push(org.id);
      return org.id;
    },
    scopeFor: (organizationId, userId) =>
      createTenantScope({
        organizationId,
        callerUserId: userId,
        callerRole: "DONOR_ADMIN",
      }),
    membershipEvent(organizationId, userId = randomUUID()) {
      const eventId = randomUUID();
      eventIds.push(eventId);
      return buildMembershipChanged(
        {
          eventId,
          occurredAt: new Date().toISOString(),
          correlationId: randomUUID(),
          causationId: null,
        },
        { organizationId, userId, role: "DONOR_STAFF", action: "ADDED" },
      );
    },
    async outboxCount(eventId) {
      const r = await admin.query(
        "SELECT count(*)::int AS n FROM organization.outbox WHERE event_id = $1",
        [eventId],
      );
      return r.rows[0]?.["n"] as number;
    },
    async close() {
      try {
        await cleanup(h);
      } finally {
        await prisma.$disconnect();
        await admin.end();
      }
    },
  };
  return h;
}

function stripSchema(url: string): string {
  const u = new URL(url);
  u.searchParams.delete("schema");
  return u.toString();
}

async function cleanup(h: Harness): Promise<void> {
  const { admin, tag } = h;
  // Outbox rows: explicit event ids plus AuditEventRecorded rows written for this run's actors.
  await admin.query(
    "DELETE FROM organization.outbox WHERE event_id = ANY($1::uuid[])",
    [h.eventIds],
  );
  await admin.query(
    "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' LIKE $1",
    [`${tag}%`],
  );
  await admin.query(
    "DELETE FROM organization.audit_event WHERE actor LIKE $1",
    [`${tag}%`],
  );
  await admin.query(
    "DELETE FROM organization.idempotency_record WHERE user_id LIKE $1",
    [`${tag}%`],
  );
  for (const id of h.orgIds) {
    for (const table of [
      "membership_history",
      "status_history",
      "membership",
      "public_profile",
      "private_profile",
    ]) {
      await admin.query(
        `DELETE FROM organization.${table} WHERE organization_id = $1`,
        [id],
      );
    }
    await admin.query("DELETE FROM organization.organization WHERE id = $1", [
      id,
    ]);
  }
}
