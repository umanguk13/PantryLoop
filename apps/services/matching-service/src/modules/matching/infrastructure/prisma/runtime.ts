import { AuditWriter } from "../audit/audit-writer.ts";
import { InboxChecker } from "../inbox/inbox-checker.ts";
import { OutboxWriter } from "../outbox/outbox-writer.ts";
import type { PayloadSchemaRegistry } from "../outbox/outbox-writer.ts";
import type { PrismaClient } from "./generated/client.ts";
import {
  asTransactionalClient,
  createPrismaClient,
  type MatchingTx,
} from "./client.ts";
import {
  createRepositories,
  type MatchingRepositories,
} from "./repositories.ts";
import { UnitOfWork, type RetryPolicy } from "./unit-of-work.ts";

export interface MatchingRuntime {
  readonly prisma: PrismaClient;
  readonly unitOfWork: UnitOfWork<MatchingRepositories, MatchingTx>;
}

export interface MatchingRuntimeOptions {
  /** `MATCHING_DATABASE_URL` (runtime role only). */
  readonly databaseUrl: string;
  readonly retry?: RetryPolicy;
  /** Validates outbox payloads against `libs/contracts/events` schemas. Absent: envelope and private-data checks only. */
  readonly schemas?: PayloadSchemaRegistry;
}

/**
 * Wires the Prisma client (runtime role), the real repositories, inbox, audit writer and outbox writer into
 * one unit of work. `src/app.ts` and the event consumers build their use cases on `runtime.unitOfWork`.
 */
export function createMatchingRuntime(
  options: MatchingRuntimeOptions,
): MatchingRuntime {
  const prisma = createPrismaClient({ databaseUrl: options.databaseUrl });
  const writerOptions =
    options.schemas === undefined ? {} : { schemas: options.schemas };
  const unitOfWork = new UnitOfWork<MatchingRepositories, MatchingTx>({
    client: asTransactionalClient(prisma),
    factories: {
      repositories: createRepositories,
      audit: (tx) => new AuditWriter(tx, new OutboxWriter(tx, writerOptions)),
      outbox: (tx) => new OutboxWriter(tx, writerOptions),
      inbox: (tx) => new InboxChecker(tx),
    },
    ...(options.retry === undefined ? {} : { retry: options.retry }),
  });
  return { prisma, unitOfWork };
}
