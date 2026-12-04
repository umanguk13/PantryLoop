import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import pg from "pg";
import { connectAmqp, createLogger } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import { createMessagingRuntime } from "../../src/messaging/runtime.ts";
import type { Fixture } from "../support/fixture.ts";

const docker = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
  stdio: "ignore",
  timeout: 60_000,
});
const skip = docker.status === 0 ? false : "Docker daemon unavailable.";
const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function eventually<T>(
  probe: () => Promise<T | undefined>,
  label: string,
  timeout = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== undefined) return value;
    await wait(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test(
  "real RabbitMQ runtime commits inbox/outbox, relays, retries, dead-letters and reconnects",
  { skip, timeout: 600_000 },
  async () => {
    const container = `pl008-messaging-${randomUUID()}`;
    const database = `pl008-postgis-${randomUUID()}`;
    const password = randomBytes(24).toString("hex");
    const dbPassword = randomBytes(24).toString("hex");
    const runtimePassword = randomBytes(24).toString("hex");
    const migrationPassword = randomBytes(24).toString("hex");
    let attempted = false;
    let databaseAttempted = false;
    let f: Fixture | undefined;
    let connection: Awaited<ReturnType<typeof connectAmqp>> | undefined;
    let runtime: ReturnType<typeof createMessagingRuntime> | undefined;
    let stage = "database setup";
    let brokerError = "";

    try {
      databaseAttempted = true;
      execFileSync(
        "docker",
        [
          "run",
          "--detach",
          "--name",
          database,
          "--publish",
          "127.0.0.1::5432",
          "--env",
          "POSTGRES_USER",
          "--env",
          "POSTGRES_PASSWORD",
          "--env",
          "POSTGRES_DB",
          "postgis/postgis:17-3.5",
        ],
        {
          env: {
            ...process.env,
            POSTGRES_USER: "pltest",
            POSTGRES_PASSWORD: dbPassword,
            POSTGRES_DB: "pltest",
          },
          stdio: "ignore",
          timeout: 180_000,
        },
      );
      const dbPortText = execFileSync(
        "docker",
        ["port", database, "5432/tcp"],
        { encoding: "utf8", timeout: 120_000 },
      ).trim();
      const dbPort = Number(dbPortText.match(/:(\d+)$/)?.[1]);
      assert.ok(Number.isInteger(dbPort) && dbPort > 0);
      const adminUrl = `postgresql://pltest:${dbPassword}@127.0.0.1:${dbPort}/pltest?connect_timeout=2`;
      const db = await eventually(
        async () => {
          const client = new pg.Client({ connectionString: adminUrl });
          try {
            await client.connect();
            return client;
          } catch {
            await client.end().catch(() => undefined);
            return undefined;
          }
        },
        "isolated PostgreSQL readiness",
        90_000,
      );
      try {
        await db.query(
          `CREATE ROLE fulfillment_rt LOGIN PASSWORD '${runtimePassword}'`,
        );
        await db.query(
          `CREATE ROLE fulfillment_mig LOGIN PASSWORD '${migrationPassword}'`,
        );
        await db.query(
          "CREATE SCHEMA fulfillment AUTHORIZATION fulfillment_mig",
        );
        await db.query("GRANT USAGE ON SCHEMA fulfillment TO fulfillment_rt");
        await db.query("SET ROLE fulfillment_mig");
        await db.query("SET search_path TO fulfillment");
        const migrations = fileURLToPath(
          new URL("../../prisma/migrations/", import.meta.url),
        );
        for (const dir of readdirSync(migrations, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .sort()) {
          await db.query(
            readFileSync(join(migrations, dir, "migration.sql"), "utf8"),
          );
        }
        await db.query(
          "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA fulfillment TO fulfillment_rt",
        );
        await db.query("RESET ROLE");
      } finally {
        await db.end();
      }
      process.env["FULFILLMENT_DATABASE_URL"] =
        `postgresql://fulfillment_rt:${runtimePassword}@127.0.0.1:${dbPort}/pltest?schema=fulfillment`;
      process.env["FULFILLMENT_MIGRATION_DATABASE_URL"] =
        `postgresql://fulfillment_mig:${migrationPassword}@127.0.0.1:${dbPort}/pltest?schema=fulfillment`;
      const { fixture } = await import("../support/fixture.ts");
      const { consumeFulfillmentEvent } =
        await import("../../src/modules/fulfillment/application/consume-events.ts");
      f = await fixture("DELIVERY_PARTNER");
      const currentFixture = f;
      stage = "broker setup";
      const env = {
        ...process.env,
        RABBITMQ_DEFAULT_USER: "pltest",
        RABBITMQ_DEFAULT_PASS: password,
        RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS: "+S 2:2",
      };
      attempted = true;
      execFileSync(
        "docker",
        [
          "run",
          "--detach",
          "--name",
          container,
          "--publish",
          "127.0.0.1::5672",
          "--env",
          "RABBITMQ_DEFAULT_USER",
          "--env",
          "RABBITMQ_DEFAULT_PASS",
          "--env",
          "RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS",
          "rabbitmq:4-management",
        ],
        { env, stdio: "ignore", timeout: 180_000 },
      );
      const portText = execFileSync("docker", ["port", container, "5672/tcp"], {
        encoding: "utf8",
        timeout: 120_000,
      }).trim();
      const port = Number(portText.match(/:(\d+)$/)?.[1]);
      assert.ok(Number.isInteger(port) && port > 0);
      const url = `amqp://pltest:${password}@127.0.0.1:${port}`;
      connection = await eventually(
        async () => {
          try {
            return await connectAmqp(url);
          } catch {
            return undefined;
          }
        },
        "RabbitMQ readiness",
        60_000,
      );
      connection.on("error", (error) => {
        brokerError = error.message;
      });
      stage = "opening broker channel";
      let admin = await connection.createConfirmChannel();
      admin.on("error", (error) => {
        brokerError = error.message;
      });
      stage = "declaring exchanges";
      await admin.assertExchange("pantryloop.events", "topic", {
        durable: true,
      });
      await admin.assertExchange("pantryloop.events.dlx", "direct", {
        durable: true,
      });
      stage = "declaring dead-letter queue";
      await admin.assertQueue("fulfillment.events.dlq", { durable: true });
      await admin.bindQueue(
        "fulfillment.events.dlq",
        "pantryloop.events.dlx",
        "fulfillment.events",
      );
      stage = "declaring input queue";
      await admin.assertQueue("fulfillment.events", {
        durable: true,
        deadLetterExchange: "pantryloop.events.dlx",
        deadLetterRoutingKey: "fulfillment.events",
      });
      stage = "declaring observation queue";
      const output = `observed-${randomUUID()}`;
      await admin.assertQueue(output, { durable: true, autoDelete: false });
      await admin.bindQueue(output, "pantryloop.events", "DeliveryTaskCreated");
      await admin.bindQueue(output, "pantryloop.events", "AuditEventRecorded");

      const accepted = currentFixture.accepted();
      const calls = new Map<string, number>();
      runtime = createMessagingRuntime({
        config: { ...currentFixture.config, RABBITMQ_URL: url },
        logger: createLogger({
          service: "messaging-integration",
          level: "silent",
        }),
        prisma: currentFixture.prisma,
        consume: async (event) => {
          calls.set(event.eventId, (calls.get(event.eventId) ?? 0) + 1);
          await consumeFulfillmentEvent(currentFixture.service, event);
        },
      });
      const send = async (event: EventEnvelope) => {
        await new Promise<void>((resolve, reject) => {
          admin.sendToQueue(
            "fulfillment.events",
            Buffer.from(JSON.stringify(event)),
            {
              persistent: true,
              contentType: "application/json",
              headers: { correlationId: event.correlationId },
            },
            (error) => (error ? reject(error) : resolve()),
          );
        });
      };
      const receive = (queue: string) =>
        eventually(async () => {
          const message = await admin.get(queue, { noAck: true });
          return message || undefined;
        }, `message on ${queue}`);

      stage = "creation and relay";
      await runtime.start();
      await send(accepted);
      const relayed = await receive(output);
      const published = JSON.parse(
        relayed.content.toString("utf8"),
      ) as EventEnvelope;
      const second = await receive(output);
      const publishedSecond = JSON.parse(
        second.content.toString("utf8"),
      ) as EventEnvelope;
      const taskEvent = [published, publishedSecond].find(
        (item) => item.eventType === "DeliveryTaskCreated",
      );
      assert.ok(taskEvent);
      assert.equal(taskEvent.correlationId, accepted.correlationId);
      assert.equal(taskEvent.causationId, accepted.eventId);
      assert.equal(
        (relayed.properties.headers as Record<string, unknown>)[
          "correlationId"
        ],
        accepted.correlationId,
      );
      assert.equal(
        (second.properties.headers as Record<string, unknown>)["correlationId"],
        accepted.correlationId,
      );
      const row = await currentFixture.prisma.fulfillment.findUniqueOrThrow({
        where: { reservationId: currentFixture.ids.reservation },
        include: { deliveryTask: true, statusHistory: true },
      });
      assert.ok(row.deliveryTask);
      assert.equal(row.statusHistory.length, 1);
      assert.equal(
        await currentFixture.prisma.inbox.count({
          where: { eventId: accepted.eventId },
        }),
        1,
      );
      await eventually(
        async () =>
          (await currentFixture.prisma.outbox.count({
            where: { eventId: taskEvent.eventId, publishedAt: { not: null } },
          })) === 1
            ? true
            : undefined,
        "outbox confirmation",
      );

      stage = "duplicate delivery";
      await send(accepted);
      await eventually(
        async () =>
          (calls.get(accepted.eventId) ?? 0) === 2 ? true : undefined,
        "duplicate delivery",
      );
      assert.equal(
        await currentFixture.prisma.fulfillment.count({
          where: { reservationId: currentFixture.ids.reservation },
        }),
        1,
      );
      assert.equal(
        await currentFixture.prisma.inbox.count({
          where: { eventId: accepted.eventId },
        }),
        1,
      );
      assert.equal(
        await currentFixture.prisma.outbox.count({
          where: { eventId: taskEvent.eventId },
        }),
        1,
      );
      assert.equal(
        await currentFixture.prisma.fulfillmentStatusHistory.count({
          where: { fulfillmentId: row.id },
        }),
        1,
      );

      stage = "malformed delivery";
      const malformed = currentFixture.event("ReservationAccepted", {});
      await send(malformed);
      const malformedDead = JSON.parse(
        (await receive("fulfillment.events.dlq")).content.toString("utf8"),
      ) as EventEnvelope;
      assert.equal(malformedDead.eventId, malformed.eventId);
      assert.equal(calls.has(malformed.eventId), false);
      assert.equal(
        await currentFixture.prisma.inbox.count({
          where: { eventId: malformed.eventId },
        }),
        0,
      );

      stage = "failed delivery";
      const failing = currentFixture.event("ReservationAccepted", {
        ...accepted.payload,
        donationId: randomUUID(),
      });
      await send(failing);
      const failureDead = JSON.parse(
        (await receive("fulfillment.events.dlq")).content.toString("utf8"),
      ) as EventEnvelope;
      assert.equal(failureDead.eventId, failing.eventId);
      assert.equal(calls.get(failing.eventId), 3);
      assert.equal(
        await currentFixture.prisma.inbox.count({
          where: { eventId: failing.eventId },
        }),
        0,
      );

      stage = "stop and restart";
      await runtime.stop();
      const consentId = randomUUID();
      const authorization = currentFixture.event(
        "PickupDetailsAuthorized",
        {
          reservationId: currentFixture.ids.reservation,
          donationId: currentFixture.ids.donation,
          ngoOrganizationId: currentFixture.ids.ngo,
          consentPolicyVersion: "v1",
          consentRecordId: consentId,
        },
        2,
      );
      await send(authorization);
      assert.equal(
        (await admin.checkQueue("fulfillment.events")).messageCount,
        1,
      );
      await runtime.start();
      await eventually(
        async () =>
          (
            await currentFixture.prisma.pickupAuthorization.findUnique({
              where: { reservationId: currentFixture.ids.reservation },
            })
          )?.consentReferenceId === consentId
            ? true
            : undefined,
        "authorization after restart",
      );
      assert.equal(
        await currentFixture.prisma.inbox.count({
          where: { eventId: authorization.eventId },
        }),
        1,
      );

      stage = "connection recovery";
      execFileSync(
        "docker",
        [
          "exec",
          container,
          "rabbitmqctl",
          "close_all_connections",
          "integration-reconnect",
        ],
        { stdio: "ignore", timeout: 120_000 },
      );
      await connection.close().catch(() => undefined);
      connection = await eventually(
        async () => {
          try {
            return await connectAmqp(url);
          } catch {
            return undefined;
          }
        },
        "broker reconnection",
        20_000,
      );
      connection.on("error", () => undefined);
      admin = await connection.createConfirmChannel();
      admin.on("error", () => undefined);
      await eventually(
        async () =>
          (await admin.checkQueue("fulfillment.events")).consumerCount > 0
            ? true
            : undefined,
        "runtime reconnection",
        20_000,
      );
      await send(authorization);
      await eventually(
        async () =>
          (calls.get(authorization.eventId) ?? 0) === 2 ? true : undefined,
        "delivery after reconnect",
      );
      assert.equal(
        await currentFixture.prisma.inbox.count({
          where: { eventId: authorization.eventId },
        }),
        1,
      );
    } catch (error) {
      throw new Error(
        `Messaging integration failed during ${stage}; broker: ${brokerError}`,
        { cause: error },
      );
    } finally {
      try {
        await runtime?.stop();
        await connection?.close().catch(() => undefined);
      } finally {
        try {
          if (attempted)
            execFileSync("docker", ["rm", "--force", container], {
              stdio: "ignore",
              timeout: 120_000,
            });
        } finally {
          try {
            await f?.cleanup();
          } finally {
            if (databaseAttempted)
              execFileSync("docker", ["rm", "--force", database], {
                stdio: "ignore",
                timeout: 120_000,
              });
          }
        }
      }
    }
  },
);
