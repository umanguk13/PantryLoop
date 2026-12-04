// PL-004 task 16.4 (OD-16, API-001): Gateway compatibility of the donation router.
// Validates: API-001, OD-16.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import type { Router } from "express";
import { InMemoryImageStorage } from "../../src/modules/donation/infrastructure/storage/in-memory-storage.ts";
import { FakeImageReEncoder } from "../../src/modules/donation/infrastructure/storage/image-re-encoder.ts";
import { ACTIVE_ORGANIZATION_HEADER } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import {
  MUST_BE_SENSITIVE,
  REQUIRED_ROUTE_ENTRIES,
  resolveFixture,
} from "./gateway-route-policy.fixture.ts";

const MOUNT = "/api/v1/donations";

interface PublicRoute {
  readonly method: string;
  readonly path: string;
}

/** Reads the real router's route table. Handlers are never called, so the dependencies are inert. */
function listPublicRoutes(): PublicRoute[] {
  const router = createDonationsRouter({
    uow: {} as never,
    policy: { listDefaultLimit: 1, listMaxLimit: 1 },
    authChain: [],
    storage: new InMemoryImageStorage(),
    reEncoder: new FakeImageReEncoder(),
  }) as Router & {
    stack: {
      route?: { path: string; methods: Record<string, boolean> };
    }[];
  };
  const out: PublicRoute[] = [];
  for (const layer of router.stack) {
    if (layer.route === undefined) continue;
    const path =
      MOUNT +
      (layer.route.path === "/"
        ? ""
        : layer.route.path.replace(/:([a-zA-Z]+)/g, "{$1}"));
    for (const [method, on] of Object.entries(layer.route.methods)) {
      if (on) out.push({ method: method.toUpperCase(), path });
    }
  }
  return out;
}

test("the donation router exposes public routes (sanity)", () => {
  const routes = listPublicRoutes();
  assert.ok(routes.length >= 15, `found ${routes.length} routes`);
  assert.ok(
    routes.some(
      (r) => r.method === "POST" && r.path === `${MOUNT}/{id}/images`,
    ),
  );
});

test("every public donation route is covered by the fixture", () => {
  for (const r of listPublicRoutes()) {
    assert.ok(
      resolveFixture(r.method, r.path) !== undefined,
      `no fixture entry for ${r.method} ${r.path}`,
    );
  }
});

test("every fixture entry matches at least one real route", () => {
  const routes = listPublicRoutes();
  for (const e of REQUIRED_ROUTE_ENTRIES) {
    if (e.pattern.endsWith("**")) continue;
    assert.ok(
      routes.some((r) => resolveFixture(r.method, r.path)?.id === e.id),
      `fixture entry ${e.id} (${e.pattern}) matches no router route`,
    );
  }
});

test("image upload gets the upload-image body class and sensitive rate class", () => {
  const e = resolveFixture("POST", `${MOUNT}/{id}/images`);
  assert.equal(e?.bodyClass, "upload-image");
  assert.equal(e?.rateClass, "sensitive");
  assert.equal(e?.timeoutClass, "upload");
});

test("publication, private-location read and write are sensitive", () => {
  for (const r of MUST_BE_SENSITIVE) {
    assert.equal(
      resolveFixture(r.method, r.path)?.rateClass,
      "sensitive",
      `${r.method} ${r.path}`,
    );
  }
});

test("no other route uses a non-default body class", () => {
  for (const r of listPublicRoutes()) {
    const e = resolveFixture(r.method, r.path);
    if (r.method === "POST" && r.path === `${MOUNT}/{id}/images`) continue;
    assert.equal(e?.bodyClass, "default", `${r.method} ${r.path}`);
  }
});

test("the donation service reads the header name the Gateway forwards", () => {
  assert.equal(ACTIVE_ORGANIZATION_HEADER, "x-active-organization-id");
});

test("the Gateway forwards X-Active-Organization-Id from its verified context and strips client values", async () => {
  const url = pathToFileURL(
    resolve(
      import.meta.dirname,
      "../../../../api-gateway/src/middleware/downstream-proxy.ts",
    ),
  ).href;
  const mod = (await import(url)) as {
    buildForwardHeaders: (input: {
      inbound: Record<string, string>;
      context:
        | { userId?: string; activeOrganizationId?: string; roles: string[] }
        | undefined;
      correlationId: string;
    }) => Headers;
  };
  const forged = "00000000-0000-4000-8000-0000000000ff";
  const verified = "00000000-0000-4000-8000-0000000000aa";
  const headers = mod.buildForwardHeaders({
    inbound: { "X-Active-Organization-Id": forged },
    context: {
      userId: "00000000-0000-4000-8000-0000000000bb",
      activeOrganizationId: verified,
      roles: ["DONOR_ADMIN"],
    },
    correlationId: "c-1",
  });
  assert.equal(headers.get(ACTIVE_ORGANIZATION_HEADER), verified);
  const none = mod.buildForwardHeaders({
    inbound: { "X-Active-Organization-Id": forged },
    context: undefined,
    correlationId: "c-2",
  });
  assert.equal(none.get(ACTIVE_ORGANIZATION_HEADER), null);
});
