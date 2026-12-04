// Shared harness for the PL-006 database integration tests. Builds the real Prisma client as matching_rt
// (local Compose container only), the real UnitOfWork with the real repositories, inbox, AuditWriter and
// OutboxWriter, and cleans up as matching_mig (the runtime role cannot delete audit rows).
import { randomUUID } from "node:crypto";
import { AuditWriter } from "../../src/modules/matching/infrastructure/audit/audit-writer.ts";
import { InboxChecker } from "../../src/modules/matching/infrastructure/inbox/inbox-checker.ts";
import { OutboxWriter } from "../../src/modules/matching/infrastructure/outbox/outbox-writer.ts";
import {
  asTransactionalClient,
  createPrismaClient,
  type MatchingTx,
} from "../../src/modules/matching/infrastructure/prisma/client.ts";
import type { PrismaClient } from "../../src/modules/matching/infrastructure/prisma/generated/client.ts";
import {
  createRepositories,
  type MatchingRepositories,
} from "../../src/modules/matching/infrastructure/prisma/repositories.ts";
import {
  UnitOfWork,
  type RetryPolicy,
} from "../../src/modules/matching/infrastructure/prisma/unit-of-work.ts";
import { connectAs, database, host, port, type PgClient } from "./db.ts";

export type TestUnitOfWork = UnitOfWork<MatchingRepositories, MatchingTx>;

/** Marker in every audit `resource` and every policy `created_by_user_id` this suite writes. */
export const TEST_RESOURCE_PREFIX = "it-matching:";

export interface Harness {
  readonly prisma: PrismaClient;
  readonly uow: TestUnitOfWork;
  readonly mig: PgClient;
  /** Donation ids whose projection rows are removed by `cleanup`. */
  newDonationId(): string;
  /** Organization ids whose projection rows are removed by `cleanup`. */
  newOrganizationId(): string;
  /** Event ids whose inbox and outbox rows are removed by `cleanup`. */
  newEventId(): string;
  cleanup(): Promise<void>;
}

export async function createHarness(retry?: RetryPolicy): Promise<Harness> {
  const password =
    process.env["MATCHING_RT_PASSWORD"] ?? "local-dev-only-rt-change-me";
  const prisma = createPrismaClient({
    databaseUrl: `postgresql://matching_rt:${encodeURIComponent(password)}@${host}:${String(port)}/${database}?schema=matching`,
  });
  const uow: TestUnitOfWork = new UnitOfWork<MatchingRepositories, MatchingTx>({
    client: asTransactionalClient(prisma),
    factories: {
      repositories: createRepositories,
      audit: (tx) => new AuditWriter(tx, new OutboxWriter(tx)),
      outbox: (tx) => new OutboxWriter(tx),
      inbox: (tx) => new InboxChecker(tx),
    },
    ...(retry === undefined ? {} : { retry }),
  });
  const mig = await connectAs("matching_mig");
  const donations: string[] = [];
  const organizations: string[] = [];
  const eventIds: string[] = [];
  return {
    prisma,
    uow,
    mig,
    newDonationId: () => {
      const id = randomUUID();
      donations.push(id);
      return id;
    },
    newOrganizationId: () => {
      const id = randomUUID();
      organizations.push(id);
      return id;
    },
    newEventId: () => {
      const id = randomUUID();
      eventIds.push(id);
      return id;
    },
    cleanup: async () => {
      try {
        await deleteTestRows(mig, eventIds, donations, organizations);
      } finally {
        await Promise.allSettled([prisma.$disconnect(), mig.end()]);
      }
    },
  };
}

async function deleteTestRows(
  mig: PgClient,
  eventIds: readonly string[],
  donations: readonly string[],
  organizations: readonly string[],
): Promise<void> {
  // Audit events emit an AuditEventRecorded outbox row whose event id is random, so match by payload.
  await mig.query(
    `DELETE FROM matching.outbox WHERE event_id = ANY($1::uuid[])
        OR payload->>'aggregateId' IN (SELECT id::text FROM matching.audit_event WHERE resource LIKE $2)`,
    [eventIds, `${TEST_RESOURCE_PREFIX}%`],
  );
  await mig.query(`DELETE FROM matching.audit_event WHERE resource LIKE $1`, [
    `${TEST_RESOURCE_PREFIX}%`,
  ]);
  await mig.query(
    `DELETE FROM matching.inbox WHERE event_id = ANY($1::uuid[])`,
    [eventIds],
  );
  await mig.query(
    `DELETE FROM matching.donation_projection WHERE donation_id = ANY($1::uuid[])`,
    [donations],
  );
  // Service areas cascade from ngo_projection.
  await mig.query(
    `DELETE FROM matching.ngo_projection WHERE organization_id = ANY($1::uuid[])`,
    [organizations],
  );
}

/**
 * Removes the policy versions this suite created. policy_version rows are immutable and undeletable by
 * trigger (FR-050), so the owner disables the trigger inside one transaction, deletes only rows marked
 * with TEST_RESOURCE_PREFIX, and re-enables it before commit.
 */
export async function deleteTestPolicyVersions(mig: PgClient): Promise<void> {
  await mig.query("BEGIN");
  try {
    await mig.query(
      "ALTER TABLE matching.policy_version DISABLE TRIGGER policy_version_immutable",
    );
    await mig.query(
      "DELETE FROM matching.policy_version WHERE created_by_user_id LIKE $1",
      [`${TEST_RESOURCE_PREFIX}%`],
    );
    await mig.query(
      "ALTER TABLE matching.policy_version ENABLE TRIGGER policy_version_immutable",
    );
    await mig.query("COMMIT");
  } catch (error) {
    await mig.query("ROLLBACK");
    throw error;
  }
}
