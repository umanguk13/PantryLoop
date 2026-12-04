// Preference API tests (tasks 9.6, 9.7): fail-closed defaults, user/organization
// precedence, Admin_Role enforcement, audited writes and OpenAPI response conformance.
// Runs against a disposable PostgreSQL database with a test auth double only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { createPrismaClient } from "../../src/modules/notification/infrastructure/prisma/client.ts";
import { UnitOfWork } from "../../src/modules/notification/infrastructure/prisma/unit-of-work.ts";
import { createObservability } from "../../src/observability/observability.ts";

const databaseUrl = process.env["PL009_TEST_DATABASE_URL"];
const skip = !databaseUrl
  ? "requires an explicitly configured disposable notification database"
  : false;

test(
  "preferences fail closed, resolve by precedence and audit every write",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    const prisma = createPrismaClient(databaseUrl);
    const admin = `admin-${randomUUID()}`;
    const staff = `staff-${randomUUID()}`;
    const org = `org-${randomUUID()}`;
    const auth: AuthProvider = {
      verifyAccessToken: async (token) =>
        token === "admin" || token === "staff"
          ? {
              userId: token === "admin" ? admin : staff,
              provider: "supabase",
              claims: {},
              expiresAt: 9999999999,
            }
          : { reason: "invalid" },
    };
    const notification = {
      auth,
      uow: new UnitOfWork(prisma),
      memberships: {
        getMembershipSnapshot: async (userId: string) => ({
          accountStatus: "ACTIVE" as const,
          memberships: [
            {
              organizationId: org,
              role:
                userId === admin
                  ? ("NGO_ADMIN" as const)
                  : ("NGO_STAFF" as const),
            },
          ],
        }),
      },
    };
    const startApp = async (extraEnv: Record<string, string>) => {
      const config = loadConfig(serviceConfigSchema, {
        SERVICE_NAME: "notification-service",
        PORT: "3006",
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        ...extraEnv,
      });
      const { logger, metrics } = createObservability(config);
      const app = createApp({
        config,
        logger,
        metrics,
        checks: [],
        isShuttingDown: () => false,
        notification,
      });
      const server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      return server;
    };
    const stop = (server: Server) => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    };
    const baseOf = (server: Server) =>
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const adminHeaders = {
      authorization: "Bearer admin",
      "x-active-organization-id": org,
      "content-type": "application/json",
    };

    const toolsPath =
      "../../../../../tools/scripts/openapi/openapi-validation.mjs";
    const tools: {
      readSpec(path: string): unknown;
      createResponseValidator(spec: unknown): {
        validate(
          path: string,
          method: string,
          response: { status: number; headers: Headers; body: string },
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

    // FR-042: with no configured default, the dependent read fails closed.
    const unsetServer = await startApp({});
    try {
      const unset = await fetch(`${baseOf(unsetServer)}/preferences/me`, {
        headers: adminHeaders,
      });
      assert.equal(unset.status, 503);
      const body = (await unset.clone().json()) as {
        error: { code: string };
      };
      assert.equal(body.error.code, "POLICY_NOT_CONFIGURED");
      await checkContract("/api/v1/preferences/me", "get", unset);
    } finally {
      await stop(unsetServer);
    }

    const server = await startApp({
      NOTIFICATION_DEFAULT_CHANNEL_ENABLED: JSON.stringify({
        RESERVATIONS: true,
        VERIFICATION: true,
        FULFILLMENT: true,
        SYSTEM: true,
      }),
      NOTIFICATION_FALLBACK_LOCALE: "en",
    });
    const base = baseOf(server);
    try {
      // All four categories resolve from the configured default.
      const defaults = await fetch(`${base}/preferences/me`, {
        headers: adminHeaders,
      });
      assert.equal(defaults.status, 200);
      await checkContract("/api/v1/preferences/me", "get", defaults);
      const defaultItems = (await defaults.json()) as {
        items: { category: string; channel: string; source: string }[];
      };
      assert.equal(defaultItems.items.length, 4);
      assert.ok(
        defaultItems.items.every(
          (item) => item.channel === "IN_APP" && item.source === "DEFAULT",
        ),
      );

      // Organization-level write requires Admin_Role (FR-045).
      const staffWrite = await fetch(
        `${base}/preferences/organizations/${org}`,
        {
          method: "PUT",
          headers: { ...adminHeaders, authorization: "Bearer staff" },
          body: JSON.stringify({
            category: "SYSTEM",
            channel: "IN_APP",
            enabled: false,
          }),
        },
      );
      assert.equal(staffWrite.status, 403);
      const orgWrite = await fetch(`${base}/preferences/organizations/${org}`, {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          category: "SYSTEM",
          channel: "IN_APP",
          enabled: false,
        }),
      });
      assert.equal(orgWrite.status, 200);
      await checkContract(
        "/api/v1/preferences/organizations/{organizationId}",
        "put",
        orgWrite,
      );
      assert.deepEqual(await orgWrite.json(), {
        category: "SYSTEM",
        channel: "IN_APP",
        enabled: false,
        source: "ORGANIZATION",
      });
      const orgRead = await fetch(`${base}/preferences/organizations/${org}`, {
        headers: adminHeaders,
      });
      await checkContract(
        "/api/v1/preferences/organizations/{organizationId}",
        "get",
        orgRead,
      );
      const orgItems = (await orgRead.json()) as {
        items: { category: string; enabled: boolean; source: string }[];
      };
      assert.deepEqual(
        orgItems.items.find((item) => item.category === "SYSTEM"),
        {
          category: "SYSTEM",
          channel: "IN_APP",
          enabled: false,
          source: "ORGANIZATION",
        },
      );

      // The organization row reaches the member view; a user row overrides it.
      const viaOrg = (await (
        await fetch(`${base}/preferences/me`, { headers: adminHeaders })
      ).json()) as {
        items: { category: string; enabled: boolean; source: string }[];
      };
      assert.deepEqual(
        viaOrg.items.find((item) => item.category === "SYSTEM"),
        {
          category: "SYSTEM",
          channel: "IN_APP",
          enabled: false,
          source: "ORGANIZATION",
        },
      );
      const userWrite = await fetch(`${base}/preferences/me`, {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          category: "SYSTEM",
          channel: "IN_APP",
          enabled: true,
        }),
      });
      assert.equal(userWrite.status, 200);
      await checkContract("/api/v1/preferences/me", "put", userWrite);
      const afterUser = (await (
        await fetch(`${base}/preferences/me`, { headers: adminHeaders })
      ).json()) as {
        items: { category: string; enabled: boolean; source: string }[];
      };
      assert.deepEqual(
        afterUser.items.find((item) => item.category === "SYSTEM"),
        {
          category: "SYSTEM",
          channel: "IN_APP",
          enabled: true,
          source: "USER",
        },
      );

      // Upserts stay single-row; stored-but-inactive channels are listed (FR-044).
      await fetch(`${base}/preferences/me`, {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          category: "SYSTEM",
          channel: "IN_APP",
          enabled: true,
        }),
      });
      assert.equal(
        await prisma.preference.count({
          where: { userId: admin, category: "SYSTEM", channel: "IN_APP" },
        }),
        1,
      );
      await fetch(`${base}/preferences/me`, {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          category: "RESERVATIONS",
          channel: "EMAIL",
          enabled: true,
        }),
      });
      const withEmail = (await (
        await fetch(`${base}/preferences/me`, { headers: adminHeaders })
      ).json()) as { items: { channel: string; source: string }[] };
      assert.ok(
        withEmail.items.some(
          (item) => item.channel === "EMAIL" && item.source === "USER",
        ),
      );

      // Invalid and unknown-field bodies are rejected.
      for (const body of [
        { category: "SYSTEM", channel: "IN_APP" },
        { category: "SYSTEM", channel: "IN_APP", enabled: true, extra: 1 },
        { category: "NOPE", channel: "IN_APP", enabled: true },
      ]) {
        const invalid = await fetch(`${base}/preferences/me`, {
          method: "PUT",
          headers: adminHeaders,
          body: JSON.stringify(body),
        });
        assert.equal(invalid.status, 400);
        await checkContract("/api/v1/preferences/me", "put", invalid);
      }

      // FR-060: every successful write above left an audit row and outbox event.
      const writes = await prisma.auditEvent.count({
        where: {
          action: "PREFERENCE_CHANGED",
          actor: { in: [admin, staff] },
          outcome: "SUCCESS",
        },
      });
      assert.equal(writes, 4);
    } finally {
      await stop(server);
      await prisma.$disconnect();
    }
  },
);
