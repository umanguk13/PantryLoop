import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import { createApp } from "../src/app.ts";
import { serviceConfigSchema } from "../src/config/config.ts";
import { createPrismaClient } from "../src/modules/notification/infrastructure/prisma/client.ts";
import { UnitOfWork } from "../src/modules/notification/infrastructure/prisma/unit-of-work.ts";
import { createObservability } from "../src/observability/observability.ts";

const databaseUrl = process.env["PL009_TEST_DATABASE_URL"];
const skip = !databaseUrl
  ? "requires an explicitly configured disposable notification database"
  : false;

test(
  "notification APIs enforce recipient scope, pagination and persistent read state",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    assert.ok(
      ["localhost", "127.0.0.1", "[::1]", "::1"].includes(
        new URL(databaseUrl).hostname,
      ),
    );

    const prisma = createPrismaClient(databaseUrl);
    const userA = `test-a-${randomUUID()}`;
    const userB = `test-b-${randomUUID()}`;
    const org = `test-org-${randomUUID()}`;
    const auth: AuthProvider = {
      verifyAccessToken: async (token) =>
        token === "a" || token === "b"
          ? {
              userId: token === "a" ? userA : userB,
              provider: "supabase",
              claims: {},
              expiresAt: 9999999999,
            }
          : { reason: "invalid" },
    };
    const config = loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "notification-service",
      PORT: "3006",
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      RATE_LIMIT_SENSITIVE_MAX: "100",
      RATE_LIMIT_SENSITIVE_WINDOW_SECONDS: "60",
    });
    const { logger, metrics } = createObservability(config);
    const app = createApp({
      config,
      logger,
      metrics,
      checks: [],
      isShuttingDown: () => false,
      notification: {
        auth,
        uow: new UnitOfWork(prisma),
        memberships: {
          getMembershipSnapshot: async () => ({
            accountStatus: "ACTIVE",
            memberships: [{ organizationId: org, role: "NGO_ADMIN" }],
          }),
        },
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const headers = {
      authorization: "Bearer a",
      "x-active-organization-id": org,
    };
    const ids = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ] as const;
    try {
      const toolsPath =
        "../../../../tools/scripts/openapi/openapi-validation.mjs";
      const tools: {
        readSpec(path: string): unknown;
        createResponseValidator(spec: unknown): {
          validate(
            path: string,
            method: string,
            response: {
              status: number;
              headers: Headers;
              body: string;
            },
          ): string[];
        };
      } = await import(toolsPath);
      const contract = tools.createResponseValidator(
        tools.readSpec("apps/services/notification-service/openapi.yaml"),
      );
      const checkContract = async (
        path: string,
        method: string,
        response: Response,
      ) => {
        assert.deepEqual(
          contract.validate(path, method, {
            status: response.status,
            headers: response.headers,
            body: await response.clone().text(),
          }),
          [],
        );
      };
      await prisma.notification.createMany({
        data: ids.slice(0, 5).map((id, i) => ({
          id,
          userId: i === 4 ? userB : userA,
          organizationId: i === 3 ? null : org,
          notificationType: "TEST",
          category: i === 2 ? "SYSTEM" : "RESERVATIONS",
          title: "Test notification",
          body: "Synthetic API test",
          deepLink: `/donations/${id}`,
          sourceEventId: randomUUID(),
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        })),
      });
      assert.equal((await fetch(`${base}/notifications`)).status, 401);
      const first = await fetch(`${base}/notifications?limit=1`, { headers });
      assert.equal(first.status, 200);
      await checkContract("/api/v1/notifications", "get", first);
      assert.equal(first.headers.get("cache-control"), "no-store");
      const firstPage = (await first.json()) as {
        items: { id: string }[];
        nextCursor: string;
      };
      assert.equal(firstPage.items.length, 1);
      const activity = await fetch(
        `${base}/activity?limit=2&cursor=${firstPage.nextCursor}`,
        { headers },
      );
      await checkContract("/api/v1/activity", "get", activity);
      const secondPage = (await activity.json()) as {
        items: { id: string }[];
        nextCursor: string | null;
      };
      assert.equal(secondPage.items.length, 2);
      assert.equal(secondPage.nextCursor, null);
      assert.equal(
        new Set([
          firstPage.items[0]?.id,
          ...secondPage.items.map((item) => item.id),
        ]).size,
        3,
      );
      assert.equal(
        (await fetch(`${base}/notifications?cursor=invalid`, { headers }))
          .status,
        400,
      );
      const foreign = await fetch(`${base}/notifications/${ids[4]}`, {
        headers,
      });
      assert.equal(foreign.status, 404);
      await checkContract("/api/v1/notifications/{id}", "get", foreign);
      assert.equal(
        (
          await fetch(`${base}/notifications/${ids[3]}/read`, {
            method: "POST",
            headers,
          })
        ).status,
        404,
      );
      assert.equal(
        await prisma.auditEvent.count({
          where: { actor: userA, outcome: "DENIED" },
        }),
        2,
      );
      assert.equal(
        await prisma.outbox.count({
          where: {
            eventType: "AuditEventRecorded",
            payload: { path: ["payload", "actor"], equals: userA },
          },
        }),
        2,
      );
      const countResponse = await fetch(`${base}/notifications/unread-count`, {
        headers,
      });
      await checkContract(
        "/api/v1/notifications/unread-count",
        "get",
        countResponse,
      );
      const count = (await countResponse.json()) as {
        total: number;
        byCategory: Record<string, number>;
      };
      assert.equal(count.total, 3);
      assert.deepEqual(count.byCategory, {
        RESERVATIONS: 2,
        VERIFICATION: 0,
        FULFILLMENT: 0,
        SYSTEM: 1,
      });
      const detail = await fetch(`${base}/notifications/${ids[0]}`, {
        headers,
      });
      await checkContract("/api/v1/notifications/{id}", "get", detail);
      const firstReadResponse = await fetch(
        `${base}/notifications/${ids[0]}/read`,
        {
          method: "POST",
          headers,
        },
      );

      await checkContract(
        "/api/v1/notifications/{id}/read",
        "post",
        firstReadResponse,
      );
      const firstRead = (await firstReadResponse.json()) as { readAt: string };
      const secondRead = (await (
        await fetch(`${base}/notifications/${ids[0]}/read`, {
          method: "POST",
          headers,
        })
      ).json()) as { readAt: string };
      assert.ok(firstRead.readAt);
      assert.equal(firstRead.readAt, secondRead.readAt);
      const readList = (await (
        await fetch(`${base}/notifications?readState=READ`, { headers })
      ).json()) as { items: { id: string }[] };
      assert.deepEqual(
        readList.items.map((item) => item.id),
        [ids[0]],
      );
      const requests = Array.from({ length: 2 }, () =>
        fetch(`${base}/notifications/read-all`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ category: "RESERVATIONS" }),
        }),
      );
      const results = await Promise.all(requests);
      assert.ok(results[0]);
      await checkContract("/api/v1/notifications/read-all", "post", results[0]);
      assert.deepEqual(
        results.map((response) => response.status),
        [200, 200],
      );
      const updated = await Promise.all(
        results.map(
          async (response) =>
            response.json() as Promise<{ updatedCount: number }>,
        ),
      );
      assert.equal(
        updated.reduce((sum, item) => sum + item.updatedCount, 0),
        1,
      );
      assert.equal(
        (await prisma.notification.findUniqueOrThrow({ where: { id: ids[2] } }))
          .readState,
        "UNREAD",
      );
      assert.equal(
        (await prisma.notification.findUniqueOrThrow({ where: { id: ids[4] } }))
          .readState,
        "UNREAD",
      );
      const refreshed = (await (
        await fetch(`${base}/notifications/unread-count`, { headers })
      ).json()) as { total: number };
      assert.equal(refreshed.total, 1);
      await prisma.notification.create({
        data: {
          id: ids[5],
          userId: userA,
          organizationId: org,
          notificationType: "TEST",
          category: "SYSTEM",
          title: "Test",
          body: "Synthetic API test",
          deepLink: "/donations/123?address=private",
          sourceEventId: randomUUID(),
        },
      });
      const unsafe = await fetch(`${base}/notifications/${ids[5]}`, {
        headers,
      });
      assert.equal(unsafe.status, 500);
      assert.doesNotMatch(await unsafe.text(), /address|private/i);
      await prisma.notification.update({
        where: { id: ids[5] },
        data: { deepLink: "/donations/123-main-street" },
      });
      const unsafePath = await fetch(`${base}/notifications/${ids[5]}`, {
        headers,
      });
      assert.equal(unsafePath.status, 500);
      assert.doesNotMatch(await unsafePath.text(), /main-street/i);
      const noPolicyConfig = loadConfig(serviceConfigSchema, {
        SERVICE_NAME: "notification-service",
        PORT: "3006",
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
      });
      const noPolicyApp = createApp({
        config: noPolicyConfig,
        logger,
        metrics,
        checks: [],
        isShuttingDown: () => false,
        notification: {
          auth,
          uow: new UnitOfWork(prisma),
          memberships: {
            getMembershipSnapshot: async () => ({
              accountStatus: "ACTIVE",
              memberships: [{ organizationId: org, role: "NGO_ADMIN" }],
            }),
          },
        },
      });
      const noPolicyServer = noPolicyApp.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) =>
        noPolicyServer.once("listening", resolve),
      );
      try {
        const address = noPolicyServer.address() as AddressInfo;
        const response = await fetch(
          `http://127.0.0.1:${address.port}/api/v1/notifications/read-all`,
          {
            method: "POST",
            headers,
          },
        );
        assert.equal(response.status, 503);
        assert.equal(
          ((await response.json()) as { error: { code: string } }).error.code,
          "POLICY_NOT_CONFIGURED",
        );
      } finally {
        noPolicyServer.closeAllConnections();
        await new Promise<void>((resolve) =>
          noPolicyServer.close(() => resolve()),
        );
      }
      const limitedConfig = loadConfig(serviceConfigSchema, {
        SERVICE_NAME: "notification-service",
        PORT: "3006",
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        RATE_LIMIT_SENSITIVE_MAX: "1",
        RATE_LIMIT_SENSITIVE_WINDOW_SECONDS: "60",
      });
      const limitedApp = createApp({
        config: limitedConfig,
        logger,
        metrics,
        checks: [],
        isShuttingDown: () => false,
        notification: {
          auth,
          uow: new UnitOfWork(prisma),
          memberships: {
            getMembershipSnapshot: async () => ({
              accountStatus: "ACTIVE",
              memberships: [{ organizationId: org, role: "NGO_ADMIN" }],
            }),
          },
        },
      });
      const limitedServer = limitedApp.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) =>
        limitedServer.once("listening", resolve),
      );
      try {
        const address = limitedServer.address() as AddressInfo;
        const url = `http://127.0.0.1:${address.port}/api/v1/notifications/read-all`;
        assert.equal(
          (await fetch(url, { method: "POST", headers })).status,
          200,
        );
        const response = await fetch(url, { method: "POST", headers });
        assert.equal(response.status, 429);
        assert.ok(response.headers.get("retry-after"));
      } finally {
        limitedServer.closeAllConnections();
        await new Promise<void>((resolve) =>
          limitedServer.close(() => resolve()),
        );
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await prisma.notification.deleteMany({ where: { id: { in: [...ids] } } });
      await prisma.$disconnect();
    }
  },
);
