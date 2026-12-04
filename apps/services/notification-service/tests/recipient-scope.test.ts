import assert from "node:assert/strict";
import { test } from "node:test";
import { AppError, userTokenMiddleware } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import express from "express";
import type { ErrorRequestHandler } from "express";
import {
  recipientContextOf,
  recipientScopeMiddleware,
  requireOrganizationAdmin,
} from "../src/modules/notification/presentation/middleware/recipient-scope.middleware.ts";
import type { MembershipSnapshot } from "../src/modules/notification/presentation/middleware/recipient-scope.middleware.ts";

const auth: AuthProvider = {
  verifyAccessToken: async (token) =>
    token === "valid"
      ? {
          userId: "user-1",
          provider: "supabase",
          claims: {},
          expiresAt: 9999999999,
        }
      : { reason: token === "expired" ? "expired" : "invalid" },
};

async function withApp(
  snapshot: MembershipSnapshot | Error,
  run: (url: string, denied: string[]) => Promise<void>,
) {
  const app = express();
  const denied: string[] = [];
  app.use(userTokenMiddleware(auth));
  app.use(
    recipientScopeMiddleware({
      memberships: {
        getMembershipSnapshot: async () => {
          if (snapshot instanceof Error) throw snapshot;
          return snapshot;
        },
      },
      auditDenied: async (userId) => {
        denied.push(userId);
      },
    }),
  );
  app.get("/scope", (_req, res) => res.json(recipientContextOf(res)));
  app.put(
    "/organizations/:organizationId",
    requireOrganizationAdmin(),
    (_req, res) => res.sendStatus(204),
  );
  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    res.status(error instanceof AppError ? error.status : 500).json({
      code: error instanceof AppError ? error.code : "INTERNAL_ERROR",
    });
  };
  app.use(errors);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test server address.");
    await run(`http://127.0.0.1:${address.port}`, denied);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const active: MembershipSnapshot = {
  accountStatus: "ACTIVE",
  memberships: [{ organizationId: "org-1", role: "DONOR_ADMIN" }],
};

test("authenticated callers are scoped to their verified membership or their personal identity", async () => {
  await withApp(active, async (url, denied) => {
    const headers = { authorization: "Bearer valid" };
    assert.equal((await fetch(`${url}/scope`)).status, 401);
    assert.equal(
      (
        await fetch(`${url}/scope`, {
          headers: { authorization: "Bearer expired" },
        })
      ).status,
      401,
    );
    const personal = await fetch(`${url}/scope`, { headers });
    assert.deepEqual(await personal.json(), {
      scope: { userId: "user-1", organizationId: null },
      role: null,
    });
    const organization = await fetch(`${url}/scope`, {
      headers: { ...headers, "x-active-organization-id": "org-1" },
    });
    assert.deepEqual(await organization.json(), {
      scope: { userId: "user-1", organizationId: "org-1" },
      role: "DONOR_ADMIN",
    });
    const foreign = await fetch(`${url}/scope`, {
      headers: { ...headers, "x-active-organization-id": "org-2" },
    });
    assert.equal(foreign.status, 404);
    assert.deepEqual(denied, ["user-1"]);
  });
});

test("organization preference writes require the matching active admin membership", async () => {
  const headers = {
    authorization: "Bearer valid",
    "x-active-organization-id": "org-1",
  };
  await withApp(active, async (url) => {
    assert.equal(
      (await fetch(`${url}/organizations/org-1`, { method: "PUT", headers }))
        .status,
      204,
    );
    assert.equal(
      (await fetch(`${url}/organizations/org-2`, { method: "PUT", headers }))
        .status,
      404,
    );
  });
  await withApp(
    {
      ...active,
      memberships: [{ organizationId: "org-1", role: "DONOR_STAFF" }],
    },
    async (url) => {
      assert.equal(
        (await fetch(`${url}/organizations/org-1`, { method: "PUT", headers }))
          .status,
        403,
      );
    },
  );
});

test("disabled accounts and unavailable membership snapshots fail closed", async () => {
  await withApp({ ...active, accountStatus: "DISABLED" }, async (url) => {
    assert.equal(
      (
        await fetch(`${url}/scope`, {
          headers: { authorization: "Bearer valid" },
        })
      ).status,
      403,
    );
  });
  await withApp(new Error("not for clients"), async (url) => {
    const response = await fetch(`${url}/scope`, {
      headers: { authorization: "Bearer valid" },
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: "UPSTREAM_UNAVAILABLE" });
  });
});
