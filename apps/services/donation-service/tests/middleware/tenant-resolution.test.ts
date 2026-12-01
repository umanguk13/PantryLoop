import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, RequestHandler, Response } from "express";
import {
  AppError,
  TestAuthProvider,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import { upstreamUnavailable } from "../../src/modules/donation/presentation/errors.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import type {
  AccountContext,
  AccountContextProvider,
} from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { requireDonorRole } from "../../src/modules/donation/presentation/middleware/require-donor-role.middleware.ts";
import { requirePlatformAdmin } from "../../src/modules/donation/presentation/middleware/require-platform-admin.middleware.ts";
import {
  donorContextOf,
  tenantScopeMiddleware,
} from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import type { DeniedAuditRecorder } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";

const USER = "00000000-0000-4000-8000-000000000001";
const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

class AccountProvider implements AccountContextProvider {
  context: AccountContext = { accountStatus: "ACTIVE", platformRoles: [] };
  fail = false;
  getAccountContext(): Promise<AccountContext> {
    return this.fail
      ? Promise.reject(new Error("down"))
      : Promise.resolve(this.context);
  }
}

class AuditSink implements DeniedAuditRecorder {
  readonly entries: Record<string, unknown>[] = [];
  recordDenied(entry: Record<string, unknown>): Promise<void> {
    this.entries.push(entry);
    return Promise.resolve();
  }
}

interface Outcome {
  readonly error: unknown;
  readonly res: Response;
}

/** Runs handlers in order like Express does and reports the first error or completion. */
async function runChain(
  handlers: RequestHandler[],
  headers: Record<string, string>,
): Promise<Outcome> {
  const req = { headers } as unknown as Request;
  const res = { locals: {} } as unknown as Response;
  for (const handler of handlers) {
    const error = await new Promise<unknown>((resolve) => {
      handler(req, res, (err?: unknown) => {
        resolve(err);
      });
    });
    if (error !== undefined) return { error, res };
  }
  return { error: undefined, res };
}

function expectApp(error: unknown, status: number, code: string): void {
  assert.ok(error instanceof AppError, "expected AppError");
  assert.equal(error.status, status);
  assert.equal(error.code, code);
}

async function setup() {
  const auth = await TestAuthProvider.create();
  const org = new StubOrganizationContextClient();
  const accounts = new AccountProvider();
  const audit = new AuditSink();
  const chain = (...extra: RequestHandler[]): RequestHandler[] => [
    userTokenMiddleware(auth),
    accountStatusMiddleware(accounts),
    tenantScopeMiddleware({ organizationContext: org, audit }),
    ...extra,
  ];
  const bearer = async (): Promise<Record<string, string>> => ({
    authorization: `Bearer ${await auth.issueToken({ sub: USER })}`,
  });
  return { auth, org, accounts, audit, chain, bearer };
}

test("active donor member gets a TenantScope, role and organization status", async () => {
  const { org, chain, bearer } = await setup();
  org.setMembership(USER, ORG_A, {
    active: true,
    role: "DONOR_STAFF",
    organizationStatus: "VERIFIED",
  });
  const { error, res } = await runChain(chain(requireDonorRole()), {
    ...(await bearer()),
    "x-active-organization-id": ORG_A,
  });
  assert.equal(error, undefined);
  const context = donorContextOf(res);
  assert.equal(context?.scope.organizationId, ORG_A);
  assert.equal(context.scope.userId, USER);
  assert.equal(context.role, "DONOR_STAFF");
  assert.equal(context.organizationStatus, "VERIFIED");
});

test("missing and expired tokens are rejected before tenant resolution", async () => {
  const { auth, chain } = await setup();
  const missing = await runChain(chain(), {
    "x-active-organization-id": ORG_A,
  });
  expectApp(missing.error, 401, "UNAUTHENTICATED");
  const expired = await auth.issueToken({
    sub: USER,
    issuedAt: 1_000,
    expiresAt: 2_000,
  });
  const result = await runChain(chain(), {
    authorization: `Bearer ${expired}`,
    "x-active-organization-id": ORG_A,
  });
  expectApp(result.error, 401, "TOKEN_EXPIRED");
});

test("disabled account is refused with FORBIDDEN before the membership call", async () => {
  const { org, accounts, audit, chain, bearer } = await setup();
  org.setMembership(USER, ORG_A, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  accounts.context = { accountStatus: "DISABLED", platformRoles: [] };
  const { error, res } = await runChain(chain(), {
    ...(await bearer()),
    "x-active-organization-id": ORG_A,
  });
  expectApp(error, 403, "FORBIDDEN");
  assert.equal(donorContextOf(res), undefined);
  assert.equal(audit.entries.length, 0);
});

test("cross-tenant organization returns NOT_FOUND and one DENIED audit entry without private data", async () => {
  const { org, audit, chain, bearer } = await setup();
  org.setMembership(USER, ORG_A, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  const { error, res } = await runChain(chain(), {
    ...(await bearer()),
    "x-active-organization-id": ORG_B,
    "x-correlation-id": "corr-123",
  });
  expectApp(error, 404, "NOT_FOUND");
  assert.equal(donorContextOf(res), undefined);
  assert.deepEqual(audit.entries, [
    {
      actor: USER,
      resourceType: "TENANT",
      reasonCode: "NO_ACTIVE_MEMBERSHIP",
      correlationId: "corr-123",
    },
  ]);
});

test("removed member loses access on the next request", async () => {
  const { org, chain, bearer } = await setup();
  const headers = { ...(await bearer()), "x-active-organization-id": ORG_A };
  org.setMembership(USER, ORG_A, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  assert.equal((await runChain(chain(), headers)).error, undefined);
  org.removeMembership(USER, ORG_A);
  expectApp((await runChain(chain(), headers)).error, 404, "NOT_FOUND");
});

test("missing active-organization header is FORBIDDEN and not audited", async () => {
  const { audit, chain, bearer } = await setup();
  const { error } = await runChain(chain(), await bearer());
  expectApp(error, 403, "FORBIDDEN");
  assert.equal(audit.entries.length, 0);
});

test("Organization_Service failure returns UPSTREAM_UNAVAILABLE with no cached fallback", async () => {
  const { org, audit, chain, bearer } = await setup();
  const headers = { ...(await bearer()), "x-active-organization-id": ORG_A };
  org.setMembership(USER, ORG_A, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  assert.equal((await runChain(chain(), headers)).error, undefined);
  org.setUnavailable(true);
  const { error, res } = await runChain(chain(), headers);
  expectApp(error, 503, "UPSTREAM_UNAVAILABLE");
  assert.equal(donorContextOf(res), undefined);
  assert.equal(audit.entries.length, 0);
});

test("non-AppError dependency failures map to UPSTREAM_UNAVAILABLE", async () => {
  const { accounts, chain, bearer } = await setup();
  accounts.fail = true;
  const { error } = await runChain(chain(), {
    ...(await bearer()),
    "x-active-organization-id": ORG_A,
  });
  expectApp(error, upstreamUnavailable().status, "UPSTREAM_UNAVAILABLE");
});

test("requireDonorRole restricts to the allowed donor roles", async () => {
  const { org, chain, bearer } = await setup();
  org.setMembership(USER, ORG_A, {
    active: true,
    role: "DONOR_STAFF",
    organizationStatus: "VERIFIED",
  });
  const headers = { ...(await bearer()), "x-active-organization-id": ORG_A };
  assert.equal(
    (await runChain(chain(requireDonorRole("DONOR_STAFF")), headers)).error,
    undefined,
  );
  expectApp(
    (await runChain(chain(requireDonorRole("DONOR_ADMIN")), headers)).error,
    403,
    "FORBIDDEN",
  );
  // Without a resolved tenant context the gate fails closed.
  const bare = await runChain([requireDonorRole()], {});
  expectApp(bare.error, 403, "FORBIDDEN");
});

test("requirePlatformAdmin passes only for the PLATFORM_ADMIN role", async () => {
  const { auth, accounts } = await setup();
  const headers = {
    authorization: `Bearer ${await auth.issueToken({ sub: USER })}`,
  };
  const handlers = (): RequestHandler[] => [
    userTokenMiddleware(auth),
    accountStatusMiddleware(accounts),
    requirePlatformAdmin(),
  ];
  expectApp((await runChain(handlers(), headers)).error, 403, "FORBIDDEN");
  accounts.context = {
    accountStatus: "ACTIVE",
    platformRoles: ["PLATFORM_ADMIN"],
  };
  assert.equal((await runChain(handlers(), headers)).error, undefined);
});
