// PL-006 task 7.4: event consumption through the real local RabbitMQ and PostgreSQL containers.
// Validates: FR-003 to FR-006, EVT-005, EVT-006, AC-011, AC-012, AC-013, testing.md "Messaging tests".
//
// Uses the real MatchingMessagingRuntime (PL-000 AmqpConsumer + the matching handlers) and the real unit of
// work as matching_rt. Broker objects are isolated: one exchange, one dead-letter exchange and four queues with
// a per-run random suffix, all deleted at the end. Nothing is published to the shared `pantryloop.events`
// exchange. The suite skips, with a reason, when the local broker or database is not reachable.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  AmqpPublisher,
  CORRELATION_ID_AMQP_HEADER,
  connectAmqp,
  createLogger,
} from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import { MatchingMessagingRuntime } from "../../src/messaging/runtime.ts";
import type { MatchingUnitOfWork } from "../../src/modules/matching/infrastructure/prisma/repositories.ts";
import "../helpers/db.ts"; // loads the git-ignored root .env (local passwords and RABBITMQ_URL)
import { createHarness, type Harness } from "../helpers/runtime.ts";
import {
  cleanupConsumerRows,
  donationRecord,
  DONATION_TYPES,
  envelope,
  malformedPayload,
  ngoRecord,
  ORGANIZATION_TYPES,
  validPayload,
} from "./support.ts";

const rabbitUser = process.env["RABBITMQ_DEFAULT_USER"] ?? "pantryloop";
const rabbitPassword =
  process.env["RABBITMQ_DEFAULT_PASS"] ?? "local-dev-only-change-me";
const rabbitPort = process.env["RABBITMQ_PORT"] ?? "5672";
const RABBITMQ_URL =
  process.env["RABBITMQ_URL"] ??
  `amqp://${encodeURIComponent(rabbitUser)}:${encodeURIComponent(rabbitPassword)}@127.0.0.1:${rabbitPort}`;
assert.ok(
  /@(127\.0\.0\.1|localhost)[:/]/.test(RABBITMQ_URL),
  "task 7.4 runs against the local Compose RabbitMQ only",
);

// amqplib is a dependency of backend-common only, so its types are derived from the exported adapter.
type ChannelModel = Awaited<ReturnType<typeof connectAmqp>>;
type ConfirmChannel = Awaited<ReturnType<ChannelModel["createConfirmChannel"]>>;
type GetMessage = Exclude<Awaited<ReturnType<ConfirmChannel["get"]>>, false>;

/** Connects once up front so an unreachable broker skips the suite instead of failing it. */
async function probeBroker(): Promise<ChannelModel | string> {
  try {
    return await Promise.race([
      connectAmqp(RABBITMQ_URL),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("timeout")), 3000),
      ),
    ]);
  } catch {
    return "local RabbitMQ is not reachable (start the Compose project pantryloop-n1)";
  }
}
const probe = await probeBroker();
const SKIP = typeof probe === "string" ? probe : false;

const RUN = randomUUID().slice(0, 8);
const CORR_PREFIX = `it74-${RUN}-`;
const corr = (name: string): string => `${CORR_PREFIX}${name}`;
const EXCHANGE = `it74.${RUN}.events`;
const EXCHANGE_FAULTY = `it74.${RUN}.events.faulty`;
const DLX = `it74.${RUN}.dlx`;
const QUEUE = `it74.${RUN}.matching.events`;
const DLQ = `${QUEUE}.dlq`;
const POISON_QUEUE = `it74.${RUN}.poison`;
const POISON_DLQ = `${POISON_QUEUE}.dlq`;
const FLAKY_QUEUE = `it74.${RUN}.flaky`;
const FLAKY_DLQ = `${FLAKY_QUEUE}.dlq`;
const ALL_TYPES = [...ORGANIZATION_TYPES, ...DONATION_TYPES];

let h: Harness;
let connection: ChannelModel;
let admin: ConfirmChannel;
let publisher: AmqpPublisher;
/** Publishes to the exchange of the two queues whose handlers are made to fail, so the other tests never reach them. */
let faultyPublisher: AmqpPublisher;
const runtimes: MatchingMessagingRuntime[] = [];
const logLines: Record<string, unknown>[] = [];
const usedIds: string[] = [];
let poisonAttempts = 0;
let flakyFailuresLeft = 2;
let flakyAttempts = 0;

const logger = createLogger({
  service: "matching-service",
  level: "debug",
  write: (line) => {
    logLines.push(JSON.parse(line) as Record<string, unknown>);
  },
});

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function eventually<T>(
  what: string,
  probeFn: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probeFn();
    if (value !== undefined) return value;
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const linesFor = (eventId: string) =>
  logLines.filter((l) => l["eventId"] === eventId);
const consumedLine = (eventId: string) =>
  linesFor(eventId).find(
    (l) =>
      l["msg"] === "donation event consumed" ||
      l["msg"] === "organization event consumed",
  );
const waitConsumed = (eventId: string) =>
  eventually(`event ${eventId} consumed`, () => consumedLine(eventId));

async function drainDlq(
  queue: string,
  expected: number,
): Promise<GetMessage[]> {
  const dead: GetMessage[] = [];
  await eventually(`${String(expected)} message(s) in ${queue}`, async () => {
    const msg = await admin.get(queue, { noAck: true });
    if (msg !== false) dead.push(msg);
    return dead.length >= expected ? true : undefined;
  });
  return dead;
}

const bodyOf = (m: GetMessage): EventEnvelope =>
  JSON.parse(m.content.toString("utf8")) as EventEnvelope;
const headerOf = (m: GetMessage): unknown =>
  (m.properties.headers as Record<string, unknown>)[CORRELATION_ID_AMQP_HEADER];
const donationRow = (id: string) =>
  h.uow.run((ctx) => ctx.repositories.donationProjections.findById(id));
const ngoRow = (id: string) =>
  h.uow.run((ctx) => ctx.repositories.ngoProjections.findById(id));

function newDonation(): string {
  const id = h.newDonationId();
  usedIds.push(id);
  return id;
}
function newOrganization(): string {
  const id = h.newOrganizationId();
  usedIds.push(id);
  return id;
}
async function seedDonation(version = 1): Promise<string> {
  const id = newDonation();
  await h.uow.run((ctx) =>
    ctx.repositories.donationProjections.upsertIfNewer(
      donationRecord(id, { aggregateVersion: version }),
    ),
  );
  return id;
}
async function seedNgo(version = 1): Promise<string> {
  const id = newOrganization();
  await h.uow.run((ctx) =>
    ctx.repositories.ngoProjections.upsertIfNewer(
      ngoRecord(id, { aggregateVersion: version }),
    ),
  );
  return id;
}
const inboxCount = async (eventId: string): Promise<number> =>
  Number(
    (
      await h.mig.query(
        `SELECT count(*)::int AS n FROM matching.inbox WHERE event_id = $1::uuid`,
        [eventId],
      )
    ).rows[0]?.["n"],
  );

/** Unit of work whose `run` fails: always for the poison queue, a set number of times for the flaky one. */
function failingUow(
  real: MatchingUnitOfWork,
  shouldFail: () => boolean,
): MatchingUnitOfWork {
  return {
    run: (work: Parameters<MatchingUnitOfWork["run"]>[0]) =>
      shouldFail()
        ? Promise.reject(new Error("simulated database outage"))
        : real.run(work),
  } as unknown as MatchingUnitOfWork;
}

async function declareQueue(queue: string, dlq: string): Promise<void> {
  await admin.assertQueue(dlq, { durable: true });
  await admin.bindQueue(dlq, DLX, queue);
  await admin.assertQueue(queue, {
    durable: true,
    arguments: {
      "x-dead-letter-exchange": DLX,
      "x-dead-letter-routing-key": queue,
    },
  });
}

before(async () => {
  if (SKIP !== false) return;
  connection = probe as ChannelModel;
  h = await createHarness();
  admin = await connection.createConfirmChannel();
  await admin.assertExchange(EXCHANGE, "topic", { durable: true });
  await admin.assertExchange(EXCHANGE_FAULTY, "topic", { durable: true });
  await admin.assertExchange(DLX, "direct", { durable: true });
  for (const [queue, dlq] of [
    [QUEUE, DLQ],
    [POISON_QUEUE, POISON_DLQ],
    [FLAKY_QUEUE, FLAKY_DLQ],
  ] as const) {
    await declareQueue(queue, dlq);
  }
  // Same bindings as infrastructure/rabbitmq/definitions.json for matching.events.
  for (const type of ALL_TYPES) await admin.bindQueue(QUEUE, EXCHANGE, type);
  await admin.bindQueue(POISON_QUEUE, EXCHANGE_FAULTY, "DonationExpired");
  await admin.bindQueue(FLAKY_QUEUE, EXCHANGE_FAULTY, "DonationCompleted");
  publisher = await AmqpPublisher.create(connection, EXCHANGE);
  faultyPublisher = await AmqpPublisher.create(connection, EXCHANGE_FAULTY);

  const retry = { maxAttempts: 3, baseDelayMs: 10 } as const;
  for (const [queue, uow] of [
    [QUEUE, h.uow],
    [
      POISON_QUEUE,
      failingUow(h.uow, () => {
        poisonAttempts += 1;
        return true;
      }),
    ],
    [
      FLAKY_QUEUE,
      failingUow(h.uow, () => {
        flakyAttempts += 1;
        if (flakyFailuresLeft === 0) return false;
        flakyFailuresLeft -= 1;
        return true;
      }),
    ],
  ] as const) {
    const runtime = new MatchingMessagingRuntime({
      rabbitmqUrl: RABBITMQ_URL,
      uow,
      logger: logger.child({ queue }),
      queue,
      retry,
      reconnectDelayMs: 200,
    });
    runtime.start();
    runtimes.push(runtime);
  }
  await eventually("three consumers started", () =>
    logLines.filter((l) => l["msg"] === "messaging started").length >= 3
      ? true
      : undefined,
  );
});

after(async () => {
  if (SKIP !== false) {
    return;
  }
  const steps: (() => Promise<unknown>)[] = [
    () => Promise.all(runtimes.map((runtime) => runtime.stop())),
    async () => {
      for (const q of [
        QUEUE,
        DLQ,
        POISON_QUEUE,
        POISON_DLQ,
        FLAKY_QUEUE,
        FLAKY_DLQ,
      ]) {
        await admin.deleteQueue(q);
      }
      await admin.deleteExchange(EXCHANGE);
      await admin.deleteExchange(EXCHANGE_FAULTY);
      await admin.deleteExchange(DLX);
    },
    () => publisher.close(),
    () => faultyPublisher.close(),
    () => admin.close(),
    () => connection.close(),
    () => cleanupConsumerRows(h, usedIds),
    () => h.cleanup(),
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      process.stderr.write(
        `cleanup step failed: ${error instanceof Error ? error.message : "unknown"}\n`,
      );
    }
  }
});

describe("event consumption over RabbitMQ", { skip: SKIP }, () => {
  test("AC-011: out-of-order versions end at the higher version", async () => {
    const donationId = await seedDonation(1);
    const orgId = await seedNgo(1);
    const header = { [CORRELATION_ID_AMQP_HEADER]: corr("order") };
    const events = [
      envelope(
        h,
        "DonationCancelled",
        donationId,
        validPayload("DonationCancelled", donationId, 3),
      ),
      envelope(
        h,
        "DonationPaused",
        donationId,
        validPayload("DonationPaused", donationId, 2),
      ),
      envelope(
        h,
        "OrganizationSuspended",
        orgId,
        validPayload("OrganizationSuspended", orgId, 3),
      ),
      envelope(
        h,
        "OrganizationVerified",
        orgId,
        validPayload("OrganizationVerified", orgId, 2),
      ),
    ];
    for (const event of events) await publisher.publish(event, header);
    for (const event of events) await waitConsumed(event.eventId);
    const donation = await donationRow(donationId);
    assert.equal(donation?.aggregateVersion, 3);
    assert.equal(donation?.listingStatus, "CANCELLED");
    const org = await ngoRow(orgId);
    assert.equal(org?.aggregateVersion, 3);
    assert.equal(org?.verificationStatus, "SUSPENDED");
    // At least one of each pair was discarded or applied, never both ending lower.
    const outcomes = events.map((e) => consumedLine(e.eventId)?.["outcome"]);
    assert.ok(outcomes.every((o) => o === "APPLIED" || o === "STALE"));
  });

  test("AC-012: the same eventId delivered three times has one effect", async () => {
    const donationId = await seedDonation(1);
    const header = { [CORRELATION_ID_AMQP_HEADER]: corr("replay") };
    const event = envelope(
      h,
      "DonationPaused",
      donationId,
      validPayload("DonationPaused", donationId, 2),
    );
    await publisher.publish(event, header);
    await publisher.publish(event, header);
    await publisher.publish(event, header);
    await eventually("three deliveries consumed", () =>
      linesFor(event.eventId).filter((l) => l["msg"] === "event processed")
        .length === 3
        ? true
        : undefined,
    );
    const outcomes = linesFor(event.eventId)
      .filter((l) => l["msg"] === "donation event consumed")
      .map((l) => l["outcome"])
      .sort();
    assert.deepEqual(outcomes, ["APPLIED", "DUPLICATE", "DUPLICATE"]);
    assert.equal(await inboxCount(event.eventId), 1);
    const audits = await h.mig.query(
      `SELECT count(*)::int AS n FROM matching.audit_event WHERE resource = $1`,
      [`donation_projection:${donationId}`],
    );
    assert.equal(audits.rows[0]?.["n"], 1);
    assert.equal((await donationRow(donationId))?.aggregateVersion, 2);
  });

  test("AC-013: a malformed payload of each of the 11 event types is dead-lettered and no projection changes", async () => {
    const donationId = await seedDonation(1);
    const orgId = await seedNgo(1);
    const header = { [CORRELATION_ID_AMQP_HEADER]: corr("malformed") };
    const retriesBefore = logLines.filter(
      (l) => l["msg"] === "event handler failed, retrying",
    ).length;
    const sent: EventEnvelope[] = [];
    for (const type of ALL_TYPES) {
      const isOrg = (ORGANIZATION_TYPES as readonly string[]).includes(type);
      const id = isOrg ? orgId : donationId;
      const event = envelope(h, type, id, malformedPayload(type, id));
      sent.push(event);
      await publisher.publish(event, header);
    }
    const dead = await drainDlq(DLQ, ALL_TYPES.length);
    assert.deepEqual(
      dead.map((m) => bodyOf(m).eventId).sort(),
      sent.map((e) => e.eventId).sort(),
    );
    for (const message of dead) {
      assert.equal(
        headerOf(message),
        corr("malformed"),
        "correlation header survives dead-lettering",
      );
    }
    assert.equal(
      logLines.filter((l) => l["msg"] === "event handler failed, retrying")
        .length,
      retriesBefore,
      "schema-invalid events are not retried",
    );
    for (const event of sent) {
      assert.equal(await inboxCount(event.eventId), 0);
    }
    const donation = await donationRow(donationId);
    assert.equal(donation?.aggregateVersion, 1);
    assert.equal(donation?.listingStatus, "PUBLISHED");
    const org = await ngoRow(orgId);
    assert.equal(org?.aggregateVersion, 1);
    assert.equal(org?.verificationStatus, "PENDING");
  });

  test("a message that is not JSON is dead-lettered by the consumer", async () => {
    admin.publish(
      EXCHANGE,
      "DonationPaused",
      Buffer.from("not json {", "utf8"),
      {
        persistent: true,
        headers: { [CORRELATION_ID_AMQP_HEADER]: corr("notjson") },
      },
    );
    await admin.waitForConfirms();
    const [dead] = await drainDlq(DLQ, 1);
    assert.equal(dead?.content.toString("utf8"), "not json {");
    assert.equal(headerOf(dead as GetMessage), corr("notjson"));
  });

  test("EVT-006: the AMQP correlationId header reaches the consumer logs, the audit row and the emitted event", async () => {
    const donationId = await seedDonation(1);
    const headerId = corr("propagate");
    const event = envelope(
      h,
      "DonationPaused",
      donationId,
      validPayload("DonationPaused", donationId, 2),
      { correlationId: corr("envelope-differs") },
    );
    await publisher.publish(event, { [CORRELATION_ID_AMQP_HEADER]: headerId });
    await waitConsumed(event.eventId);
    // Consumer logs: the PL-000 consumer line and the matching handler line.
    for (const msg of [
      "event received",
      "donation event consumed",
      "event processed",
    ]) {
      const line = linesFor(event.eventId).find((l) => l["msg"] === msg);
      assert.equal(line?.["correlationId"], headerId, msg);
    }
    // Audit row written while processing.
    const audit = (
      await h.mig.query(
        `SELECT id::text AS id, correlation_id FROM matching.audit_event WHERE resource = $1`,
        [`donation_projection:${donationId}`],
      )
    ).rows[0];
    assert.equal(audit?.["correlation_id"], headerId);
    // The event the audit record emits (outbox row, header column and envelope).
    const outbox = (
      await h.mig.query(
        `SELECT event_type, headers, payload FROM matching.outbox WHERE payload->>'aggregateId' = $1`,
        [audit?.["id"]],
      )
    ).rows[0];
    assert.equal(outbox?.["event_type"], "AuditEventRecorded");
    assert.deepEqual(outbox?.["headers"], {
      [CORRELATION_ID_AMQP_HEADER]: headerId,
    });
    assert.equal(
      (outbox?.["payload"] as EventEnvelope).correlationId,
      headerId,
    );
  });

  test("EVT-005, FS-014: a handler that always fails is retried 3 times, then the message reaches the dead-letter queue", async () => {
    const donationId = newDonation();
    const event = envelope(
      h,
      "DonationExpired",
      donationId,
      validPayload("DonationExpired", donationId, 2),
    );
    const attemptsBefore = poisonAttempts;
    await faultyPublisher.publish(event, {
      [CORRELATION_ID_AMQP_HEADER]: corr("poison"),
    });
    const [dead] = await drainDlq(POISON_DLQ, 1);
    assert.equal(bodyOf(dead as GetMessage).eventId, event.eventId);
    assert.equal(headerOf(dead as GetMessage), corr("poison"));
    assert.equal(
      poisonAttempts - attemptsBefore,
      3,
      "exactly maxAttempts handler calls",
    );
    const exhausted = logLines.filter(
      (l) =>
        l["msg"] === "event handler retries exhausted" &&
        l["correlationId"] === corr("poison"),
    );
    assert.equal(exhausted.length, 1);
    assert.equal(
      logLines.filter(
        (l) =>
          l["msg"] === "event handler failed, retrying" &&
          l["correlationId"] === corr("poison"),
      ).length,
      2,
    );
    assert.equal(await inboxCount(event.eventId), 0);
    assert.equal((await admin.checkQueue(POISON_QUEUE)).messageCount, 0);
  });

  test("a failure that clears within the limit is applied, not dead-lettered", async () => {
    const donationId = await seedDonation(1);
    const event = envelope(
      h,
      "DonationCompleted",
      donationId,
      validPayload("DonationCompleted", donationId, 2),
    );
    const attemptsBefore = flakyAttempts;
    await faultyPublisher.publish(event, {
      [CORRELATION_ID_AMQP_HEADER]: corr("flaky"),
    });
    await eventually("flaky event applied", async () =>
      (await donationRow(donationId))?.listingStatus === "COMPLETED"
        ? true
        : undefined,
    );
    assert.equal(
      flakyAttempts - attemptsBefore,
      3,
      "two failures and one success",
    );
    assert.equal((await admin.checkQueue(FLAKY_DLQ)).messageCount, 0);
    assert.equal(await inboxCount(event.eventId), 1);
  });
});
