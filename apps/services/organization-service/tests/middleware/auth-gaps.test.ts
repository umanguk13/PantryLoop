/**
 * Task 6.3 gap tests: a disabled account is refused on tenant and platform routes too, and a
 * genuinely valid user JWT is refused on an internal route (SEC-001, SEC-002, SEC-005).
 */
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  InMemoryServiceIdentityVerifier,
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import type { Request, Response } from "express";
import type { DenialRecord } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import {
  createInternalAuth,
  ORGANIZATION_SERVICE_AUDIENCE,
  requireInternalAudience,
} from "../../src/modules/organization/presentation/middleware/internal-auth.middleware.ts";
import { requirePlatformAdmin } from "../../src/modules/organization/presentation/middleware/require-platform-admin.middleware.ts";
import { authenticateCaller } from "../../src/modules/organization/presentation/middleware/self-service-route.ts";
import { resolveTenantScope } from "../../src/modules/organization/presentation/middleware/tenant-scope.middleware.ts";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const DISABLED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SCOPE = "organization:read-membership";

describe("PL-003 middleware gaps", () => {
  let server: Server;
  let base = "";
  let provider: TestAuthProvider;
  let lookups = 0;
  const denials: DenialRecord[] = [];

  before(async () => {
    provider = await TestAuthProvider.create();
    const audit = {
      recordDenied: (r: DenialRecord) => {
        denials.push(r);
        return Promise.resolve();
      },
    };
    const deps = {
      authProvider: provider,
      accounts: {
        findForInternal: (id: string) =>
          Promise.resolve(id === DISABLED ? { status: "DISABLED" } : null),
      },
    };
    const verifier = new InMemoryServiceIdentityVerifier();
    const app = express();
    app.use(correlationIdMiddleware());
    app.get(
      "/orgs/:id",
      authenticateCaller(deps),
      resolveTenantScope({
        paramName: "id",
        audit,
        memberships: {
          findActiveMembership: () => {
            lookups += 1;
            return Promise.resolve(null);
          },
        },
      }),
      (_req: Request, res: Response) => {
        res.json({ ok: true });
      },
    );
    app.get(
      "/platform",
      authenticateCaller(deps),
      requirePlatformAdmin(
        { isPlatformAdminForInternal: () => Promise.resolve(true) },
        audit,
      ),
      (_req: Request, res: Response) => {
        res.json({ ok: true });
      },
    );
    const internal = express.Router();
    internal.use(requireInternalAudience(verifier));
    internal.get("/m", createInternalAuth(verifier)(SCOPE), (_q, res) => {
      res.json({ ok: true, aud: ORGANIZATION_SERVICE_AUDIENCE });
    });
    app.use("/internal/v1", internal);
    app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(() => {
    server.close();
  });

  it("refuses a DISABLED account on a tenant route before any membership lookup", async () => {
    const token = await provider.issueToken({ sub: DISABLED });
    const res = await fetch(`${base}/orgs/${ORG_A}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 403);
    assert.equal(lookups, 0);
  });

  it("refuses a DISABLED account on a platform route", async () => {
    const token = await provider.issueToken({ sub: DISABLED });
    const res = await fetch(`${base}/platform`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 403);
  });

  it("refuses a valid user JWT on an internal route", async () => {
    const token = await provider.issueToken({ sub: DISABLED });
    const res = await fetch(`${base}/internal/v1/m`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.ok(res.status === 401 || res.status === 403);
    assert.ok(!(await res.text()).includes('"ok":true'));
  });
});
