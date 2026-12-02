// Shared harness for the PL-004 task 4.8 integration tests. Builds the real Prisma client as donation_rt
// (local Compose container only), the real UnitOfWork with the real repositories, AuditWriter and
// OutboxWriter, and cleans up as donation_mig (the runtime role cannot delete audit rows).
import { randomUUID } from "node:crypto";
import type { EventEnvelope } from "@pantryloop/contracts";
import { AuditWriter } from "../../src/modules/donation/infrastructure/audit/audit-writer.ts";
import { OutboxWriter } from "../../src/modules/donation/infrastructure/outbox/outbox-writer.ts";
import {
  asTransactionalClient,
  createPrismaClient,
} from "../../src/modules/donation/infrastructure/prisma/client.ts";
import type { PrismaClient } from "../../src/modules/donation/infrastructure/prisma/generated/client.ts";
import {
  createRepositories,
  type DonationRepositories,
} from "../../src/modules/donation/infrastructure/prisma/repositories.ts";
import type { DonationTx } from "../../src/modules/donation/infrastructure/prisma/tenant-guard.ts";
import {
  UnitOfWork,
  type RetryPolicy,
} from "../../src/modules/donation/infrastructure/prisma/unit-of-work.ts";
import { connectAs, database, host, port, type PgClient } from "./db.ts";

export type TestUnitOfWork = UnitOfWork<DonationRepositories, DonationTx>;

/** Marker in every audit `resource` this suite writes, so cleanup removes only its own rows. */
export const TEST_RESOURCE_PREFIX = "it48:";

export interface Harness {
  readonly prisma: PrismaClient;
  readonly uow: TestUnitOfWork;
  readonly mig: PgClient;
  /** Organizations whose rows are removed by `cleanup`. */
  newOrganization(): string;
  /** Event ids whose outbox rows are removed by `cleanup`. */
  newEventId(): string;
  /** A unique audit `resource` (prefixed) whose audit and outbox rows are removed by `cleanup`. */
  newResource(): string;
  cleanup(): Promise<void>;
}

export async function createHarness(retry?: RetryPolicy): Promise<Harness> {
  const password =
    process.env["DONATION_RT_PASSWORD"] ?? "local-dev-only-rt-change-me";
  const prisma = createPrismaClient({
    databaseUrl: `postgresql://donation_rt:${encodeURIComponent(password)}@${host}:${String(port)}/${database}?schema=donation`,
  });
  const uow: TestUnitOfWork = new UnitOfWork<DonationRepositories, DonationTx>({
    client: asTransactionalClient(prisma),
    factories: {
      repositories: createRepositories,
      audit: (tx) => new AuditWriter(tx, new OutboxWriter(tx)),
      outbox: (tx) => new OutboxWriter(tx),
    },
    ...(retry === undefined ? {} : { retry }),
  });
  const mig = await connectAs("donation_mig");
  const organizations: string[] = [];
  const eventIds: string[] = [];
  const resources: string[] = [];
  return {
    prisma,
    uow,
    mig,
    newOrganization: () => {
      const id = randomUUID();
      organizations.push(id);
      return id;
    },
    newEventId: () => {
      const id = randomUUID();
      eventIds.push(id);
      return id;
    },
    newResource: () => {
      const resource = `${TEST_RESOURCE_PREFIX}${randomUUID()}`;
      resources.push(resource);
      return resource;
    },
    cleanup: async () => {
      try {
        // Only this harness's rows: test files run in parallel and share the prefix.
        const ownResources = [
          ...resources,
          ...organizations.map((id) => `${TEST_RESOURCE_PREFIX}${id}`),
        ];
        await deleteTestRows(mig, eventIds, organizations, ownResources);
      } finally {
        await Promise.allSettled([prisma.$disconnect(), mig.end()]);
      }
    },
  };
}

/** Child tables reference `donation` with ON DELETE RESTRICT, so they are emptied first. */
const CHILD_TABLES = [
  "donation_location_public",
  "donation_location_private",
  "donation_image",
  "donation_hold",
  "donation_status_history",
  "donation_quantity_history",
  "donation_revision",
  "donor_declaration",
  "field_provenance",
] as const;

async function deleteTestRows(
  mig: PgClient,
  eventIds: readonly string[],
  organizations: readonly string[],
  resources: readonly string[],
): Promise<void> {
  // Audit events emit an AuditEventRecorded outbox row whose event id is random, so match by payload.
  await mig.query(
    `DELETE FROM donation.outbox WHERE event_id = ANY($1::uuid[])
        OR payload->>'aggregateId' IN (SELECT id::text FROM donation.audit_event WHERE resource = ANY($2::text[]))`,
    [eventIds, resources],
  );
  await mig.query(
    `DELETE FROM donation.audit_event WHERE resource = ANY($1::text[])`,
    [resources],
  );
  await mig.query(
    `DELETE FROM donation.donation_idempotency_record WHERE donor_organization_id = ANY($1::uuid[])`,
    [organizations],
  );
  for (const table of CHILD_TABLES) {
    await mig.query(
      `DELETE FROM donation.${table} WHERE donation_id IN
         (SELECT id FROM donation.donation WHERE donor_organization_id = ANY($1::uuid[]))`,
      [organizations],
    );
  }
  await mig.query(
    `DELETE FROM donation.donation WHERE donor_organization_id = ANY($1::uuid[])`,
    [organizations],
  );
}

export function testEvent(
  eventId: string,
  overrides: Partial<EventEnvelope> = {},
): EventEnvelope {
  const aggregateId = randomUUID();
  return {
    eventId,
    eventType: "DonationPaused",
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    correlationId: `it48-${randomUUID()}`,
    causationId: null,
    producer: "donation-service",
    aggregateId,
    payload: { donationId: aggregateId, aggregateVersion: 2 },
    ...overrides,
  };
}
