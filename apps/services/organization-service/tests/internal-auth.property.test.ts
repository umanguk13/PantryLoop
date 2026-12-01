import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import {
  errorHandler,
  InMemoryServiceIdentityVerifier,
  type Logger,
} from "@pantryloop/backend-common";
import express from "express";
import fc from "fast-check";
import type { ReadModels } from "../src/modules/organization/application/read-models.ts";
import { ORGANIZATION_SERVICE_AUDIENCE } from "../src/modules/organization/presentation/middleware/internal-auth.middleware.ts";
import {
  createInternalRouter,
  SCOPE_READ_MEMBERSHIP,
  SCOPE_READ_SNAPSHOT,
} from "../src/modules/organization/presentation/routes/internal.router.ts";

// PL-003 task 13.4. Property 19: the internal API requires a valid, correctly scoped service
// token. Validates: Requirements SEC-005.
// Every internal route is called with generated credentials. Anything that is not a live service
// token for this audience carrying the route's scope must be rejected before any read model runs.

const NOW = 1_000_000;
const UID = "11111111-1111-4111-8111-111111111111";
const OID = "22222222-2222-4222-8222-222222222222";

const ROUTES: readonly { path: string; scope: string }[] = [
  {
    path: `/internal/v1/users/${UID}/membership-snapshot`,
    scope: SCOPE_READ_MEMBERSHIP,
  },
  { path: "/internal/v1/organizations/snapshots", scope: SCOPE_READ_SNAPSHOT },
  {
    path: `/internal/v1/organizations/${OID}/memberships/${UID}`,
    scope: SCOPE_READ_MEMBERSHIP,
  },
  {
    path: `/internal/v1/organizations/${OID}/eligibility-snapshot`,
    scope: SCOPE_READ_SNAPSHOT,
  },
];
const ALL_SCOPES = [SCOPE_READ_MEMBERSHIP, SCOPE_READ_SNAPSHOT, "other:scope"];

const noop = () => undefined;
const logger = {
  info: noop,
  warn: noop,
  error: noop,
  debug: noop,
  child: () => logger,
} as unknown as Logger;

let handlerCalls = 0;
const readModels = {
  membershipSnapshot: () => {
    handlerCalls += 1;
    return Promise.resolve({ ok: true });
  },
  listSnapshots: () => {
    handlerCalls += 1;
    return Promise.resolve({ ok: true });
  },
  membershipCheck: () => {
    handlerCalls += 1;
    return Promise.resolve({ ok: true });
  },
  eligibilitySnapshot: () => {
    handlerCalls += 1;
    return Promise.resolve({ ok: true });
  },
} as unknown as ReadModels;

const verifier = new InMemoryServiceIdentityVerifier(() => NOW);
let server: Server;
let base = "";
let seq = 0;

before(async () => {
  const app = express();
  app.use(createInternalRouter({ verifier, readModels }));
  app.use(errorHandler(logger));
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => {
      resolve(s);
    });
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

function issue(audience: string, scopes: string[], expiresAt: number): string {
  seq += 1;
  const token = `svc-${seq}`;
  verifier.issue(token, {
    caller: "fulfillment-service",
    audience,
    scopes,
    expiresAt,
  });
  return token;
}

async function get(path: string, authorization?: string): Promise<number> {
  const res = await fetch(`${base}${path}`, {
    headers: authorization === undefined ? {} : { authorization },
  });
  await res.text();
  return res.status;
}

const routeArb = fc.constantFrom(...ROUTES);
const RUNS = { numRuns: 60 };

test("Property 19: unknown or malformed credentials never pass", async () => {
  await fc.assert(
    fc.asyncProperty(
      routeArb,
      fc.oneof(
        fc.constant<string | undefined>(undefined),
        fc.string().map((s) => `Bearer ${s}`),
        fc.string().map((s) => `Basic ${s}`),
        fc.string(),
      ),
      async (route, authorization) => {
        const before = handlerCalls;
        const status = await get(route.path, authorization);
        assert.ok(status === 401 || status === 403, `status ${status}`);
        assert.equal(handlerCalls, before);
      },
    ),
    RUNS,
  );
});

test("Property 19: a known token with the wrong audience is rejected", async () => {
  await fc.assert(
    fc.asyncProperty(
      routeArb,
      fc
        .string({ minLength: 1 })
        .filter((a) => a !== ORGANIZATION_SERVICE_AUDIENCE),
      fc.subarray(ALL_SCOPES),
      async (route, audience, scopes) => {
        const token = issue(audience, [...scopes, route.scope], NOW + 60_000);
        const before = handlerCalls;
        assert.equal(await get(route.path, `Bearer ${token}`), 403);
        assert.equal(handlerCalls, before);
      },
    ),
    RUNS,
  );
});

test("Property 19: the right audience without the route scope is rejected", async () => {
  await fc.assert(
    fc.asyncProperty(
      routeArb,
      fc.subarray(ALL_SCOPES),
      async (route, scopes) => {
        const token = issue(
          ORGANIZATION_SERVICE_AUDIENCE,
          scopes.filter((s) => s !== route.scope),
          NOW + 60_000,
        );
        const before = handlerCalls;
        assert.equal(await get(route.path, `Bearer ${token}`), 403);
        assert.equal(handlerCalls, before);
      },
    ),
    RUNS,
  );
});

test("Property 19: an expired token is rejected", async () => {
  await fc.assert(
    fc.asyncProperty(
      routeArb,
      fc.integer({ min: 1, max: 100_000 }),
      async (route, age) => {
        const token = issue(
          ORGANIZATION_SERVICE_AUDIENCE,
          ALL_SCOPES,
          NOW - age,
        );
        const before = handlerCalls;
        assert.equal(await get(route.path, `Bearer ${token}`), 401);
        assert.equal(handlerCalls, before);
      },
    ),
    RUNS,
  );
});

test("Property 19: a live token with the audience and the route scope is accepted", async () => {
  await fc.assert(
    fc.asyncProperty(
      routeArb,
      fc.subarray(ALL_SCOPES),
      async (route, extra) => {
        const token = issue(
          ORGANIZATION_SERVICE_AUDIENCE,
          [...extra, route.scope],
          NOW + 60_000,
        );
        const before = handlerCalls;
        assert.equal(await get(route.path, `Bearer ${token}`), 200);
        assert.equal(handlerCalls, before + 1);
      },
    ),
    RUNS,
  );
});
