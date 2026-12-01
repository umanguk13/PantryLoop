import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  AmqpConsumer,
  AmqpPublisher,
  CORRELATION_ID_AMQP_HEADER,
  CORRELATION_ID_HTTP_HEADER,
  EVENTS_EXCHANGE,
  OutboxRelay,
  TestAuthProvider,
  connectAmqp,
  createLogger,
  loadConfig,
  type InboxStore,
  type OutboxRow,
  type OutboxStore,
} from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
type ChannelModel = Awaited<ReturnType<typeof connectAmqp>>;
type ConfirmChannel = Awaited<ReturnType<ChannelModel["createConfirmChannel"]>>;
type GetMessage = Exclude<Awaited<ReturnType<ConfirmChannel["get"]>>, false>;
import express from "express";
import { createApp } from "../../src/app.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { createManageMembers } from "../../src/modules/organization/application/manage-members.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createMembersRouter } from "../../src/modules/organization/presentation/routes/members.router.ts";
import { MIG_URL, RT_URL, connect, type DbClient } from "../integration/db.ts";
import { createHarness, type Harness } from "../integration/harness.ts";

// PL-003 task 15.2 (AC-031, EVT-006). Real PostGIS container, real PL-000 outbox relay and inbox,
// real RabbitMQ from docker-compose.yml with infrastructure/rabbitmq/definitions.json imported
// (pnpm rabbitmq:bootstrap). Gate: ORGANIZATION_DATABASE_URL, ORGANIZATION_MIGRATION_DATABASE_URL
// and RABBITMQ_URL (for example amqp://pantryloop:<password>@localhost:5672). Local hosts only.

const AMQP_URL = process.env["RABBITMQ_URL"];
const SKIP: string | false = !(RT_URL && MIG_URL)
  ? "set ORGANIZATION_DATABASE_URL and ORGANIZATION_MIGRATION_DATABASE_URL to run the messaging tests"
  : !AMQP_URL
    ? "RABBITMQ_URL is not set. Start RabbitMQ (docker compose up -d rabbitmq, pnpm rabbitmq:bootstrap) and set it to run the messaging tests"
    : false;

// MembershipChanged is bound to all of these queues by definitions.json.
const QUEUE = "reservation.events";
const DLQ = "reservation.events.dlq";
const OTHER_QUEUES = ["notification.events", "fulfillment.events"];
const CONSUMER = "reservation-service";

const BASE_ENV = {
  SERVICE_NAME: "organization-service",
  PORT: "3001",
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
};

/** OutboxStore over organization.outbox, restricted to this run's events so no other rows reach the broker. */
function pgOutboxStore(db: DbClient, eventIds: () => string[]): OutboxStore {
  return {
    async fetchUnsent(limit) {
      const r = await db.query(
        `SELECT payload, headers, created_at, published_at FROM organization.outbox
          WHERE published_at IS NULL AND event_id = ANY($1::uuid[]) ORDER BY created_at, event_id LIMIT $2`,
        [eventIds(), limit],
      );
      return r.rows.map((row): OutboxRow => ({
        event: row["payload"] as EventEnvelope,
        headers: row["headers"] as Record<string, string>,
        createdAt: row["created_at"] as Date,
        sentAt: row["published_at"] as Date | null,
      }));
    },
    async markSent(eventId, sentAt) {
      await db.query(
        "UPDATE organization.outbox SET published_at = $2 WHERE event_id = $1",
        [eventId, sentAt],
      );
    },
  };
}

/** InboxStore over organization.inbox, keyed by (event_id, consumer). */
function pgInboxStore(db: DbClient): InboxStore {
  return {
    async tryRecord(eventId, consumer, at) {
      const r = await db.query(
        "INSERT INTO organization.inbox (event_id, consumer, processed_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [eventId, consumer, at],
      );
      return r.rowCount === 1;
    },
    async forget(eventId, consumer) {
      await db.query(
        "DELETE FROM organization.inbox WHERE event_id = $1 AND consumer = $2",
        [eventId, consumer],
      );
    },
  };
}

describe(
  "messaging: correlation, inbox idempotency, dead-lettering",
  { skip: SKIP },
  () => {
    let h: Harness;
    let db: DbClient;
    let connection: ChannelModel;
    let admin: ConfirmChannel;
    let publisher: AmqpPublisher;
    let server: Server;
    let base = "";
    let provider: TestAuthProvider;
    const appLogs: Record<string, unknown>[] = [];
    const users = new Map<string, string>();
    const user = (name: string): string => {
      let id = users.get(name);
      if (id === undefined) {
        id = randomUUID();
        users.set(name, id);
      }
      return id;
    };
    const trackedEventIds: string[] = [];

    before(async () => {
      h = await createHarness();
      db = await connect(MIG_URL as string);
      connection = await connectAmqp(AMQP_URL as string);
      admin = await connection.createConfirmChannel();
      publisher = await AmqpPublisher.create(connection);
      provider = await TestAuthProvider.create();

      const config = loadConfig(serviceConfigSchema, BASE_ENV);
      const { metrics } = createObservability(config);
      const logger = createLogger({
        service: "organization-service",
        level: "debug",
        write: (line) =>
          appLogs.push(JSON.parse(line) as Record<string, unknown>),
      });
      const members = createMembersRouter({
        auth: {
          authProvider: provider,
          accounts: { findForInternal: () => Promise.resolve(null) },
        },
        memberships: {
          findActiveMembership: (organizationId, userId) =>
            h.uow.run(async ({ repositories }) => {
              const m = await repositories.memberships.findActiveForInternal(
                organizationId,
                userId,
              );
              const o =
                await repositories.organizations.findByIdForInternal(
                  organizationId,
                );
              return m === null || o === null
                ? null
                : { role: m.role, organizationStatus: o.status };
            }),
        },
        denialAudit: createDenialAuditRecorder(h.uow),
        manageMembers: createManageMembers({ uow: h.uow }),
      });
      // Probe router: logs one line through the service logger inside the request's correlation context.
      const probe = express.Router();
      probe.use((req, _res, next) => {
        logger.info("request received", { path: req.path });
        next();
      });
      const app = createApp({
        config,
        logger,
        metrics,
        checks: [],
        isShuttingDown: () => false,
        organization: {
          routers: [probe, members],
          databaseConfigured: true,
          close: () => Promise.resolve(),
        },
      });
      server = await new Promise<Server>((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
      });
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      await purgeAll();
    });

    after(async () => {
      if (!db) return;
      try {
        await purgeAll();
        await db.query("DELETE FROM organization.inbox WHERE consumer = $1", [
          CONSUMER,
        ]);
        await db.query(
          "DELETE FROM organization.outbox WHERE event_id = ANY($1::uuid[])",
          [trackedEventIds],
        );
        await db.query(
          "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
          [h.orgIds],
        );
        await db.query(
          "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
          [[...users.values()]],
        );
      } finally {
        server?.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
        await publisher.close();
        await admin.close();
        await connection.close();
        await db.end();
        await h.close();
      }
    });

    async function purgeAll(): Promise<void> {
      for (const q of [QUEUE, DLQ, ...OTHER_QUEUES]) await admin.purgeQueue(q);
    }

    async function waitFor<T>(
      what: string,
      probe: () => T | undefined | Promise<T | undefined>,
      timeoutMs = 10_000,
    ): Promise<T> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const v = await probe();
        if (v !== undefined) return v;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`timed out waiting for ${what}`);
    }

    const getMessage = (queue: string): Promise<GetMessage> =>
      waitFor(`message on ${queue}`, async () => {
        const m = await admin.get(queue, { noAck: true });
        return m === false ? undefined : m;
      });

    function newMembershipEvent(correlationId: string): EventEnvelope {
      const e = h.membershipEvent(randomUUID());
      trackedEventIds.push(e.eventId);
      return { ...e, correlationId };
    }

    test("AC-031: the request correlation ID reaches logs, the Outbox row, the AMQP header and the event envelope", async () => {
      const admUser = user("corr-a");
      const staff = user("corr-s");
      const orgId = await h.newOrganization(admUser);
      const m = await h.uow.run(({ repositories }) =>
        repositories.memberships.add(
          h.scopeFor(orgId, admUser),
          staff,
          "DONOR_STAFF",
        ),
      );
      const corr = `corr-it152-${randomUUID()}`;
      const token = await provider.issueToken({ sub: admUser });
      const response = await fetch(
        `${base}/api/v1/organizations/${orgId}/members/${m.id}`,
        {
          method: "DELETE",
          headers: {
            authorization: `Bearer ${token}`,
            [CORRELATION_ID_HTTP_HEADER]: corr,
          },
        },
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get(CORRELATION_ID_HTTP_HEADER), corr);
      // A real service log line (PL-000 ping route) under the same header.
      const ping = await fetch(`${base}/api/v1/organizations/ping`, {
        headers: { [CORRELATION_ID_HTTP_HEADER]: corr },
      });
      assert.equal(ping.status, 200);

      // 1. Service logs.
      const logs = appLogs.filter((l) => l["correlationId"] === corr);
      assert.ok(logs.some((l) => l["msg"] === "request received"));
      assert.ok(logs.some((l) => l["msg"] === "Ping handled"));
      assert.ok(
        appLogs
          .filter((l) => l["msg"] === "request received")
          .every((l) => l["correlationId"] !== undefined),
      );

      // 2. Outbox row: envelope and stored headers.
      const rows = await db.query(
        `SELECT event_id, payload, headers FROM organization.outbox
        WHERE event_type = 'MembershipChanged' AND payload->>'aggregateId' = $1`,
        [orgId],
      );
      assert.equal(rows.rowCount, 1);
      const row = rows.rows[0] as {
        event_id: string;
        payload: EventEnvelope;
        headers: Record<string, string>;
      };
      trackedEventIds.push(row.event_id);
      assert.equal(row.payload.correlationId, corr);
      assert.equal(row.headers[CORRELATION_ID_AMQP_HEADER], corr);

      // 3. Relay to the broker, then read the AMQP header and envelope from a bound queue.
      const relay = new OutboxRelay({
        store: pgOutboxStore(db, () => [row.event_id]),
        publisher,
      });
      assert.deepEqual(await relay.relayOnce(), {
        published: 1,
        failed: false,
      });
      const raw = await getMessage("notification.events");
      assert.equal(
        (raw.properties.headers as Record<string, unknown>)[
          CORRELATION_ID_AMQP_HEADER
        ],
        corr,
      );
      assert.equal(
        (JSON.parse(raw.content.toString("utf8")) as EventEnvelope)
          .correlationId,
        corr,
      );
      const sent = await db.query(
        "SELECT published_at FROM organization.outbox WHERE event_id = $1",
        [row.event_id],
      );
      assert.notEqual(sent.rows[0]?.["published_at"], null);
      // A second relay pass finds nothing to publish.
      assert.deepEqual(await relay.relayOnce(), {
        published: 0,
        failed: false,
      });

      // 4. A consumer reads the header into its logs and the events it emits.
      const consumerLog: Record<string, unknown>[] = [];
      let emitted: EventEnvelope | undefined;
      const consumer = new AmqpConsumer({
        connection,
        consumer: CONSUMER,
        queue: QUEUE,
        inboxStore: pgInboxStore(db),
        publisher,
        logger: createLogger({
          service: "reservation-service",
          level: "debug",
          write: (line) =>
            consumerLog.push(JSON.parse(line) as Record<string, unknown>),
        }),
        handler: async (event, ctx) => {
          emitted = await ctx.emit({
            eventType: "DeliveryTaskAssigned",
            aggregateId: event.aggregateId,
            payload: { taskRef: "t-1" },
          });
        },
      });
      await consumer.start();
      try {
        await waitFor("consumer to process", () =>
          consumerLog.find((l) => l["msg"] === "event processed"),
        );
      } finally {
        await consumer.stop();
      }
      for (const msg of ["event received", "event processed"]) {
        const line = consumerLog.find((l) => l["msg"] === msg);
        assert.equal(line?.["correlationId"], corr, msg);
      }
      const out = emitted as EventEnvelope | undefined;
      assert.ok(out, "the consumer emitted a follow-up event");
      assert.equal(out.correlationId, corr);
      assert.equal(out.causationId, row.event_id);
    });

    test("a replayed publish creates no duplicate effect for a consumer using the inbox", async () => {
      await purgeAll();
      const event = newMembershipEvent(`corr-replay-${randomUUID()}`);
      await db.query("DELETE FROM organization.inbox WHERE consumer = $1", [
        CONSUMER,
      ]);
      const lines: Record<string, unknown>[] = [];
      let effects = 0;
      const consumer = new AmqpConsumer({
        connection,
        consumer: CONSUMER,
        queue: QUEUE,
        inboxStore: pgInboxStore(db),
        publisher,
        logger: createLogger({
          service: "reservation-service",
          level: "debug",
          write: (line) =>
            lines.push(JSON.parse(line) as Record<string, unknown>),
        }),
        handler: () => {
          effects += 1;
          return Promise.resolve();
        },
      });
      await consumer.start();
      try {
        const headers = { [CORRELATION_ID_AMQP_HEADER]: event.correlationId };
        await publisher.publish(event, headers);
        await publisher.publish(event, headers); // replay: same eventId
        await publisher.publish(event, headers);
        await waitFor("duplicates to be skipped", () =>
          lines.filter((l) => l["msg"] === "duplicate event skipped").length >=
          2
            ? true
            : undefined,
        );
        assert.equal(effects, 1);
        const inbox = await db.query(
          "SELECT count(*)::int AS n FROM organization.inbox WHERE event_id = $1 AND consumer = $2",
          [event.eventId, CONSUMER],
        );
        assert.equal(inbox.rows[0]?.["n"], 1);
      } finally {
        await consumer.stop();
      }
    });

    test("a poison message and an always-failing handler reach the dead-letter queue", async () => {
      await purgeAll();
      const lines: Record<string, unknown>[] = [];
      let attempts = 0;
      const consumer = new AmqpConsumer({
        connection,
        consumer: CONSUMER,
        queue: QUEUE,
        inboxStore: pgInboxStore(db),
        publisher,
        logger: createLogger({
          service: "reservation-service",
          level: "debug",
          write: (line) =>
            lines.push(JSON.parse(line) as Record<string, unknown>),
        }),
        maxAttempts: 3,
        backoffMs: 5,
        handler: () => {
          attempts += 1;
          return Promise.reject(new Error("boom"));
        },
      });
      await consumer.start();
      try {
        // Malformed body routed by MembershipChanged to the consumer's queue.
        admin.publish(
          EVENTS_EXCHANGE,
          "MembershipChanged",
          Buffer.from("not json {", "utf8"),
          {
            persistent: true,
            headers: { [CORRELATION_ID_AMQP_HEADER]: "c-bad" },
          },
        );
        await admin.waitForConfirms();
        const bad = await getMessage(DLQ);
        assert.equal(bad.content.toString("utf8"), "not json {");
        assert.ok(
          lines.some((l) => l["msg"] === "invalid message dead-lettered"),
        );
        assert.equal(attempts, 0);

        // Valid MembershipChanged whose handler always fails: bounded retries, then the DLQ.
        const event = newMembershipEvent(`corr-poison-${randomUUID()}`);
        await publisher.publish(event, {
          [CORRELATION_ID_AMQP_HEADER]: event.correlationId,
        });
        const dead = await getMessage(DLQ);
        assert.equal(
          (JSON.parse(dead.content.toString("utf8")) as EventEnvelope).eventId,
          event.eventId,
        );
        assert.equal(attempts, 3);
        // The failed attempts left no inbox record, so a fix-and-replay could succeed.
        const inbox = await db.query(
          "SELECT count(*)::int AS n FROM organization.inbox WHERE event_id = $1 AND consumer = $2",
          [event.eventId, CONSUMER],
        );
        assert.equal(inbox.rows[0]?.["n"], 0);
        assert.equal((await admin.checkQueue(QUEUE)).messageCount, 0);
      } finally {
        await consumer.stop();
      }
    });
  },
);
