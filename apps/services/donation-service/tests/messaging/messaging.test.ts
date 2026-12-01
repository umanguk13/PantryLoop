// PL-004 task 17.2: messaging suite against the real local Compose RabbitMQ and PostgreSQL.
// Validates: AC-028, EVT-001, EVT-006, EVT-008, testing.md "Messaging tests".
//
// Uses the real MessagingRuntime (PL-000 OutboxRelay + AmqpPublisher + AmqpConsumer) and the real donation
// handlers and UnitOfWork as donation_rt. Broker objects are isolated: one exchange, one dead-letter exchange
// and three queues with a per-run random suffix, all deleted at the end. Nothing is published to the shared
// `pantryloop.events` exchange. The relay only sees outbox rows whose correlation ID carries this run's
// prefix, so other rows of the local database are never marked as sent. Local broker only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  AmqpPublisher,
  CORRELATION_ID_AMQP_HEADER,
  TestAuthProvider,
  connectAmqp,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import type { OutboxStore } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import express from "express";
import { MessagingRuntime } from "../../src/messaging/runtime.ts";
import { PrismaOutboxStore } from "../../src/modules/donation/infrastructure/outbox/prisma-outbox-store.ts";
import type { MembershipCheckResult } from "../../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import { CONSUMED_EVENT_FIXTURES } from "../fixtures/consumed-events.ts";
import "../integration/db.ts"; // loads the git-ignored root .env (local passwords)
import { createHarness, type Harness } from "../integration/runtime.ts";

const rabbitUser = process.env["RABBITMQ_DEFAULT_USER"] ?? "pantryloop";
const rabbitPassword =
  process.env["RABBITMQ_DEFAULT_PASS"] ?? "local-dev-only-change-me";
const rabbitPort = process.env["RABBITMQ_PORT"] ?? "5672";
const RABBITMQ_URL =
  process.env["RABBITMQ_URL"] ??
  `amqp://${encodeURIComponent(rabbitUser)}:${encodeURIComponent(rabbitPassword)}@127.0.0.1:${rabbitPort}`;
assert.ok(
  /@(127\.0\.0\.1|localhost)[:/]/.test(RABBITMQ_URL),
  "task 17.2 runs against the local Compose RabbitMQ only",
);

// amqplib is a dependency of backend-common only, so its types are derived from the exported adapter.
type ChannelModel = Awaited<ReturnType<typeof connectAmqp>>;
type ConfirmChannel = Awaited<ReturnType<ChannelModel["createConfirmChannel"]>>;
type GetMessage = Exclude<Awaited<ReturnType<ConfirmChannel["get"]>>, false>;

const RUN = randomUUID().slice(0, 8);
const CORR_PREFIX = `it172-${RUN}-`;
const EXCHANGE = `it172.${RUN}.events`;
const DLX = `it172.${RUN}.dlx`;
const QUEUE = `it172.${RUN}.donation.events`;
const DLQ = `it172.${RUN}.donation.events.dlq`;
const ALL = `it172.${RUN}.all`;

const USER = "00000000-0000-4000-8000-0000000000d7";
const corr = (name: string): string => `${CORR_PREFIX}${name}`;

let h: Harness;
let connection: ChannelModel;
let admin: ConfirmChannel;
let publisher: AmqpPublisher;
let runtime: MessagingRuntime;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
const logLines: Record<string, unknown>[] = [];
const donationIds: string[] = [];
const eventIds: string[] = [];
const orgs = new StubOrganizationContextClient();
const donorOrgIds: string[] = [];

const logger = createLogger({
  service: "donation-service",
  level: "debug",
  write: (line) => {
    logLines.push(JSON.parse(line) as Record<string, unknown>);
  },
});

/** The relay may only publish rows of this run. */
function scopedOutbox(inner: OutboxStore): OutboxStore {
  return {
    fetchUnsent: async (limit) =>
      (await inner.fetchUnsent(1000))
        .filter((row) =>
          (row.headers[CORRELATION_ID_AMQP_HEADER] ?? "").startsWith(
            CORR_PREFIX,
          ),
        )
        .slice(0, limit),
    markSent: (eventId, sentAt) => inner.markSent(eventId, sentAt),
  };
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function eventually<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== undefined) return value;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Everything that reached the catch-all queue, kept so that tests can look at it more than once. */
const seen: GetMessage[] = [];
async function drainAll(): Promise<void> {
  for (;;) {
    const msg = await admin.get(ALL, { noAck: true });
    if (msg === false) return;
    seen.push(msg);
  }
}
const bodyOf = (m: GetMessage): EventEnvelope =>
  JSON.parse(m.content.toString("utf8")) as EventEnvelope;
async function publishedWith(
  correlationId: string,
  eventType: string,
): Promise<GetMessage[]> {
  await drainAll();
  return seen.filter(
    (m) =>
      bodyOf(m).correlationId === correlationId &&
      bodyOf(m).eventType === eventType,
  );
}
async function firstPublishedWith(
  correlationId: string,
  eventType: string,
): Promise<GetMessage> {
  return eventually(
    `${eventType} for ${correlationId} on the broker`,
    async () => (await publishedWith(correlationId, eventType))[0],
  );
}

function reservedEvent(
  donationId: string,
  correlationId: string,
  overrides: Partial<EventEnvelope> = {},
  payloadOverrides: Record<string, unknown> = {},
): EventEnvelope {
  const eventId = randomUUID();
  eventIds.push(eventId);
  const reservationId = randomUUID();
  return {
    ...CONSUMED_EVENT_FIXTURES.DonationReserved,
    eventId,
    aggregateId: reservationId,
    correlationId,
    payload: {
      donationId,
      reservationId,
      validatedDonationVersion: 3,
      ...payloadOverrides,
    },
    ...overrides,
  };
}

async function seedDonation(listing: "PUBLISHED" | "PAUSED"): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  const org = h.newOrganization();
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version,
        food_name, description, category_code, current_quantity, current_unit_code, original_quantity,
        original_unit_code, collection_deadline_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, 'AVAILABLE', 3, 'Dal', 'Cooked lentils', 'COOKED', 10, 'kg', 10, 'kg',
             '2099-01-01T00:00:00Z', 'it-user', now())`,
    [id, org, listing],
  );
  return id;
}

before(async () => {
  h = await createHarness();
  connection = await connectAmqp(RABBITMQ_URL);
  admin = await connection.createConfirmChannel();

  await admin.assertExchange(EXCHANGE, "topic", { durable: true });
  await admin.assertExchange(DLX, "direct", { durable: true });
  await admin.assertQueue(DLQ, { durable: true });
  await admin.bindQueue(DLQ, DLX, QUEUE);
  await admin.assertQueue(QUEUE, {
    durable: true,
    arguments: {
      "x-dead-letter-exchange": DLX,
      "x-dead-letter-routing-key": QUEUE,
    },
  });
  await admin.bindQueue(QUEUE, EXCHANGE, "DonationReserved");
  await admin.assertQueue(ALL, { durable: true });
  await admin.bindQueue(ALL, EXCHANGE, "#");

  publisher = await AmqpPublisher.create(connection, EXCHANGE);

  runtime = new MessagingRuntime({
    rabbitmqUrl: RABBITMQ_URL,
    outboxStore: scopedOutbox(new PrismaOutboxStore(h.prisma)),
    consumerDeps: { uow: h.uow, logger },
    logger,
    queue: QUEUE,
    exchange: EXCHANGE,
    relayPollIntervalMs: 50,
    reconnectDelayMs: 200,
  });
  runtime.start();
  await eventually("messaging started", () =>
    logLines.find((l) => l["msg"] === "messaging started"),
  );

  auth = await TestAuthProvider.create();
  const app = express();
  app.use(correlationIdMiddleware());
  app.use((req, _res, next) => {
    logger.info("request received", { method: req.method });
    next();
  });
  app.use(
    "/api/v1/donations",
    createDonationsRouter({
      uow: h.uow,
      policy: {},
      authChain: [
        userTokenMiddleware(auth),
        accountStatusMiddleware({
          getAccountContext: () =>
            Promise.resolve({ accountStatus: "ACTIVE", platformRoles: [] }),
        }),
        tenantScopeMiddleware({
          organizationContext: orgs,
          audit: { recordDenied: () => Promise.resolve() },
        }),
      ],
    }),
  );
  app.use(errorHandler(logger));
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

after(async () => {
  const steps: (() => Promise<unknown>)[] = [
    () => new Promise<void>((resolve) => server?.close(() => resolve())),
    () => runtime?.stop(),
    async () => {
      for (const q of [QUEUE, DLQ, ALL]) await admin.deleteQueue(q);
      await admin.deleteExchange(EXCHANGE);
      await admin.deleteExchange(DLX);
    },
    () => publisher?.close(),
    () => admin?.close(),
    () => connection?.close(),
    async () => {
      if (h === undefined) return;
      // The runtime role cannot delete outbox, audit or inbox rows, so the migration role removes this run's.
      await h.mig.query(
        `DELETE FROM donation.outbox WHERE headers->>'correlationId' LIKE $1
            OR payload->>'correlationId' LIKE $1
            OR payload->>'aggregateId' = ANY($2::text[])
            OR payload->>'aggregateId' IN
               (SELECT id::text FROM donation.audit_event WHERE resource = ANY($3::text[]))`,
        [
          `${CORR_PREFIX}%`,
          donationIds,
          donationIds.map((id) => `donation:${id}`),
        ],
      );
      await h.mig.query(
        `DELETE FROM donation.audit_event WHERE resource = ANY($1::text[])`,
        [donationIds.map((id) => `donation:${id}`)],
      );
      await h.mig.query(
        `DELETE FROM donation.inbox WHERE event_id = ANY($1::uuid[])`,
        [eventIds],
      );
      for (const table of [
        "donation_status_history",
        "donation_quantity_history",
        "donation_revision",
        "donor_declaration",
        "field_provenance",
      ]) {
        await h.mig.query(
          `DELETE FROM donation.${table} WHERE donation_id = ANY($1::uuid[])`,
          [donationIds],
        );
      }
      await h.mig.query(
        `DELETE FROM donation.donation WHERE id = ANY($1::uuid[])`,
        [donationIds],
      );
    },
    () => h?.cleanup(),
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

const linesFor = (eventId: string) =>
  logLines.filter((l) => l["eventId"] === eventId);

describe("correlation ID from the HTTP request (AC-028, EVT-001, EVT-006)", () => {
  test("appears in service logs, the outbox row, the AMQP header and the event envelope", async () => {
    const correlationId = corr("http");
    const org = h.newOrganization();
    donorOrgIds.push(org);
    const membership: MembershipCheckResult = {
      active: true,
      role: "DONOR_ADMIN",
      organizationStatus: "VERIFIED",
    };
    orgs.setMembership(USER, org, membership);

    const response = await fetch(`${baseUrl}/api/v1/donations`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await auth.issueToken({ sub: USER })}`,
        "x-active-organization-id": org,
        "content-type": "application/json",
        "idempotency-key": `k-${RUN}`,
        "x-correlation-id": correlationId,
      },
      body: JSON.stringify({ foodName: "Dal", quantity: 3, unitCode: "kg" }),
    });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("x-correlation-id"), correlationId);
    const donationId = ((await response.json()) as { id: string }).id;
    donationIds.push(donationId);

    // 1. Service log.
    const requestLog = logLines.find(
      (l) =>
        l["msg"] === "request received" && l["correlationId"] === correlationId,
    );
    assert.ok(requestLog, "request log line carries the id");

    // 2. Outbox row: header column and envelope inside the payload.
    const rows = (
      await h.mig.query(
        `SELECT event_id::text AS event_id, event_type, headers, payload
           FROM donation.outbox
          WHERE payload->>'aggregateId' IN
                (SELECT id::text FROM donation.audit_event WHERE resource = $1)`,
        [`donation:${donationId}`],
      )
    ).rows;
    assert.ok(rows.length >= 1, "the request wrote at least one outbox row");
    for (const row of rows) {
      assert.deepEqual(row["headers"], {
        [CORRELATION_ID_AMQP_HEADER]: correlationId,
      });
      assert.equal(
        (row["payload"] as EventEnvelope).correlationId,
        correlationId,
      );
    }

    // 3. The relay publishes them: AMQP header and envelope on the wire.
    const wanted = rows[0] as { event_id: string; event_type: string };
    const message = await eventually("relayed message", async () => {
      await drainAll();
      return seen.find((m) => bodyOf(m).eventId === wanted.event_id);
    });
    assert.equal(
      (message.properties.headers as Record<string, unknown>)[
        CORRELATION_ID_AMQP_HEADER
      ],
      correlationId,
    );
    assert.equal(bodyOf(message).correlationId, correlationId);
    assert.equal(message.properties.messageId, wanted.event_id);
    assert.equal(message.fields.routingKey, wanted.event_type);

    // 4. The relay marked the row sent.
    await eventually("row marked sent", async () => {
      const r = await h.mig.query(
        `SELECT published_at FROM donation.outbox WHERE event_id = $1::uuid`,
        [wanted.event_id],
      );
      return r.rows[0]?.["published_at"] === null ? undefined : true;
    });
  });
});

describe("correlation ID from a consumed event (EVT-006)", () => {
  test("propagates to the compensating ReservationRejectedByDonation, its outbox row, AMQP header and logs", async () => {
    const correlationId = corr("saga");
    const donationId = await seedDonation("PAUSED");
    const event = reservedEvent(donationId, correlationId);

    await publisher.publish(event, {
      [CORRELATION_ID_AMQP_HEADER]: correlationId,
    });

    const out = await firstPublishedWith(
      correlationId,
      "ReservationRejectedByDonation",
    );
    const emitted = bodyOf(out);
    assert.equal(emitted.correlationId, correlationId);
    assert.equal(emitted.causationId, event.eventId);
    assert.equal(emitted.producer, "donation-service");
    assert.equal(emitted.aggregateId, donationId);
    assert.equal(
      (emitted.payload as Record<string, unknown>)["reasonCode"],
      "LISTING_NOT_PUBLISHED",
    );
    assert.equal(
      (out.properties.headers as Record<string, unknown>)[
        CORRELATION_ID_AMQP_HEADER
      ],
      correlationId,
    );

    const row = (
      await h.mig.query(
        `SELECT headers, payload FROM donation.outbox WHERE event_id = $1::uuid`,
        [emitted.eventId],
      )
    ).rows[0];
    assert.deepEqual(row?.["headers"], {
      [CORRELATION_ID_AMQP_HEADER]: correlationId,
    });
    assert.equal(
      (row?.["payload"] as EventEnvelope).correlationId,
      correlationId,
    );

    // Consumer logs: the PL-000 consumer reads the header into the log context, the handler logs the outcome.
    await eventually("event processed log", () =>
      linesFor(event.eventId).find((l) => l["msg"] === "event processed"),
    );
    const mine = linesFor(event.eventId);
    for (const msg of [
      "event received",
      "donation event consumed",
      "event processed",
    ]) {
      const line = mine.find((l) => l["msg"] === msg);
      assert.equal(line?.["correlationId"], correlationId, msg);
    }
    assert.equal(
      mine.find((l) => l["msg"] === "donation event consumed")?.["outcome"],
      "REJECTED",
    );
  });
});

describe("replay and poison messages (testing.md Messaging tests)", () => {
  test("a replayed publish of one event has exactly one effect (inbox)", async () => {
    const correlationId = corr("replay");
    const donationId = await seedDonation("PUBLISHED");
    const event = reservedEvent(donationId, correlationId);
    const headers = { [CORRELATION_ID_AMQP_HEADER]: correlationId };

    await publisher.publish(event, headers);
    await publisher.publish(event, headers);
    await publisher.publish(event, headers);

    await eventually("three deliveries processed", () =>
      linesFor(event.eventId).filter((l) => l["msg"] === "event processed")
        .length === 3
        ? true
        : undefined,
    );
    const outcomes = linesFor(event.eventId)
      .filter((l) => l["msg"] === "donation event consumed")
      .map((l) => [l["outcome"], l["reason"]]);
    assert.deepEqual(outcomes.sort(), [
      ["APPLIED", undefined],
      ["IGNORED", "DUPLICATE"],
      ["IGNORED", "DUPLICATE"],
    ]);

    const donation = (
      await h.mig.query(
        `SELECT availability_status, aggregate_version FROM donation.donation WHERE id = $1::uuid`,
        [donationId],
      )
    ).rows[0];
    assert.deepEqual(donation, {
      availability_status: "RESERVED",
      aggregate_version: 4,
    });
    const history = await h.mig.query(
      `SELECT count(*)::int AS n FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
      [donationId],
    );
    assert.equal(history.rows[0]?.["n"], 1);
    const inbox = await h.mig.query(
      `SELECT count(*)::int AS n FROM donation.inbox WHERE event_id = $1::uuid AND consumer = 'donation-service'`,
      [event.eventId],
    );
    assert.equal(inbox.rows[0]?.["n"], 1);
    assert.equal(
      (await publishedWith(correlationId, "ReservationRejectedByDonation"))
        .length,
      0,
      "no compensating event for an applied reservation",
    );
  });

  test("a replayed relay publish of an outbox row creates no second effect for the consumer", async () => {
    const correlationId = corr("relay-replay");
    const donationId = await seedDonation("PAUSED");
    const event = reservedEvent(donationId, correlationId);
    await publisher.publish(event, {
      [CORRELATION_ID_AMQP_HEADER]: correlationId,
    });
    const first = await firstPublishedWith(
      correlationId,
      "ReservationRejectedByDonation",
    );
    const rejectionId = bodyOf(first).eventId;

    // Make the relay publish the same row again (at-least-once delivery after a crash before markSent).
    await eventually("row marked sent", async () => {
      const r = await h.mig.query(
        `SELECT published_at FROM donation.outbox WHERE event_id = $1::uuid`,
        [rejectionId],
      );
      return r.rows[0]?.["published_at"] === null ? undefined : true;
    });
    await h.mig.query(
      `UPDATE donation.outbox SET published_at = NULL WHERE event_id = $1::uuid`,
      [rejectionId],
    );
    await eventually("second publish of the same event", async () =>
      (await publishedWith(correlationId, "ReservationRejectedByDonation"))
        .length >= 2
        ? true
        : undefined,
    );
    const copies = await publishedWith(
      correlationId,
      "ReservationRejectedByDonation",
    );
    assert.ok(copies.every((m) => bodyOf(m).eventId === rejectionId));

    // The consumed DonationReserved produced exactly one outbox row for this correlation ID.
    const rows = await h.mig.query(
      `SELECT count(*)::int AS n FROM donation.outbox
        WHERE event_type = 'ReservationRejectedByDonation' AND payload->>'correlationId' = $1`,
      [correlationId],
    );
    assert.equal(rows.rows[0]?.["n"], 1);
  });

  test("malformed bodies and handlers that always fail reach the dead-letter queue", async () => {
    const correlationId = corr("poison");
    const donationId = await seedDonation("PUBLISHED");

    // 1. Not JSON, published straight to the exchange.
    admin.publish(
      EXCHANGE,
      "DonationReserved",
      Buffer.from("not json {", "utf8"),
      {
        persistent: true,
        headers: { [CORRELATION_ID_AMQP_HEADER]: correlationId },
      },
    );
    await admin.waitForConfirms();

    // 2. Valid envelope with an invalid payload: the handler throws on every attempt.
    const bad = reservedEvent(
      donationId,
      correlationId,
      {},
      {
        donationId: "not-a-uuid",
      },
    );
    await publisher.publish(bad, {
      [CORRELATION_ID_AMQP_HEADER]: correlationId,
    });

    const dead: GetMessage[] = [];
    await eventually("two dead-lettered messages", async () => {
      const msg = await admin.get(DLQ, { noAck: true });
      if (msg !== false) dead.push(msg);
      return dead.length === 2 ? true : undefined;
    });
    const raws = dead.map((m) => m.content.toString("utf8"));
    assert.ok(raws.includes("not json {"));
    const deadEvent = dead
      .map((m) => m.content.toString("utf8"))
      .find((r) => r.startsWith("{"));
    assert.equal(
      (JSON.parse(deadEvent ?? "{}") as EventEnvelope).eventId,
      bad.eventId,
    );
    for (const m of dead) {
      assert.equal(
        (m.properties.headers as Record<string, unknown>)[
          CORRELATION_ID_AMQP_HEADER
        ],
        correlationId,
        "correlation header survives dead-lettering",
      );
    }

    const exhausted = linesFor(bad.eventId).filter(
      (l) => l["msg"] === "retries exhausted, dead-lettering",
    );
    assert.equal(exhausted.length, 1);
    assert.equal(exhausted[0]?.["correlationId"], correlationId);
    assert.ok(
      logLines.some(
        (l) =>
          l["msg"] === "invalid message dead-lettered" &&
          l["correlationId"] === correlationId,
      ),
    );
    // Nothing was applied and the failed delivery left no inbox row.
    assert.equal(
      (
        await h.mig.query(
          `SELECT count(*)::int AS n FROM donation.inbox WHERE event_id = $1::uuid`,
          [bad.eventId],
        )
      ).rows[0]?.["n"],
      0,
    );
    assert.equal(
      (
        await h.mig.query(
          `SELECT aggregate_version FROM donation.donation WHERE id = $1::uuid`,
          [donationId],
        )
      ).rows[0]?.["aggregate_version"],
      3,
    );
    assert.equal((await admin.checkQueue(QUEUE)).messageCount, 0);
  });
});
