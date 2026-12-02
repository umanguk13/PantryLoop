import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { InMemoryServiceIdentityVerifier } from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import fc from "fast-check";
import sharp from "sharp";
// The repository's shared OpenAPI runtime validator is intentionally reused by this integration test.
/* eslint-disable @nx/enforce-module-boundaries */
import {
  createResponseValidator,
  readSpec,
  lintSpecs,
  checkErrorEnvelopeSync,
} from "../../../../../tools/scripts/openapi/openapi-validation.mjs";
/* eslint-enable @nx/enforce-module-boundaries */
import { fixture, type Fixture } from "../support/fixture.ts";
import { skipDatabase } from "../integration/db.ts";
import { createApp } from "../../src/app.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { createFulfillmentRouters } from "../../src/modules/fulfillment/presentation/routers.ts";

const location = "apps/services/fulfillment-service/openapi.yaml";
const spec = readSpec(location);
const validator = createResponseValidator(spec);
const exercised = new Set<string>();

function assertSafe(value: unknown, secrets: string[] = []) {
  assert.deepEqual(findPrivateData(value), []);
  const walk = (item: unknown): void => {
    if (typeof item === "string") {
      assert.ok(
        !secrets.includes(item),
        "Secret appeared outside an authorized response",
      );
      assert.ok(
        !item.includes("Synthetic approved address") &&
          !item.includes("Synthetic recipient address"),
        "Location leaked",
      );
    } else if (Array.isArray(item)) item.forEach(walk);
    else if (item && typeof item === "object")
      Object.values(item).forEach(walk);
  };
  walk(value);
}

function client(base: string) {
  const secrets: string[] = [];
  async function request(
    path: string,
    options: {
      url?: string;
      method?: "get" | "post";
      token?: string | null;
      body?: unknown;
      key?: string | null;
      expected?: number;
      disclosure?: boolean;
      otp?: boolean;
      evidence?: boolean;
    } = {},
  ) {
    const method = options.method ?? "get";
    const headers: Record<string, string> = {};
    if (options.token) headers["authorization"] = `Bearer ${options.token}`;
    if (method === "post" && options.key !== null)
      headers["idempotency-key"] = options.key ?? randomUUID();
    let body: string | FormData | undefined;
    if (options.body instanceof FormData) body = options.body;
    else if (options.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    const response = await fetch(`${base}${options.url ?? path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
    });
    const text = await response.text();
    const value: Record<string, unknown> & {
      code: string;
      items: { signedUrl?: string; id: string }[];
      nextCursor: string | null;
    } = JSON.parse(text || "{}");
    assert.equal(
      response.status,
      options.expected ?? 200,
      `${method} ${path}: unexpected status ${response.status}`,
    );
    assert.deepEqual(
      validator.validate(path, method, {
        status: response.status,
        headers: response.headers,
        body: text,
      }),
      [],
      `${method} ${path} response contract`,
    );
    if (path.startsWith("/api/") || path.startsWith("/internal/"))
      assert.equal(response.headers.get("cache-control"), "no-store");
    if (response.status >= 200 && response.status < 300)
      exercised.add(`${method} ${path}`);
    if (!options.disclosure || response.status !== 200) {
      const safe: { code?: string; items?: { signedUrl?: string }[] } =
        structuredClone(value);
      if (
        options.otp &&
        response.status === 200 &&
        typeof safe.code === "string"
      ) {
        secrets.push(safe.code);
        delete safe.code;
      }
      if (options.evidence && response.status === 200) {
        for (const item of safe.items ?? []) {
          if (item.signedUrl) secrets.push(item.signedUrl);
          delete item.signedUrl;
        }
      }
      assertSafe(safe, secrets);
    }
    return value;
  }
  return { request, secrets };
}

async function assertEvents(f: Fixture, id: string, secrets: string[]) {
  const events = await f.prisma.outbox.findMany({
    where: { payload: { path: ["aggregateId"], equals: id } },
  });
  assert.ok(events.length > 0);
  for (const event of events) assertSafe(event.payload, secrets);
  for (const event of f.events) assertSafe(event, secrets);
}

test("OpenAPI lint and shared error envelope", () => {
  const result = lintSpecs([location]);
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  assert.deepEqual(checkErrorEnvelopeSync(spec), []);
});

test(
  "self-pickup HTTP contracts, idempotency, privacy, audit and evidence",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const row = await f.create();
      await f.authorize();
      const c = client(await f.http());
      const ngo = f.actors.ngo.userId;
      const donor = f.actors.donor.userId;
      const p = "/api/v1/fulfillments/{id}";
      const u = `/api/v1/fulfillments/${row.id}`;
      const post = (name: string, token: string, body: unknown, extra = {}) =>
        c.request(`${p}/${name}`, {
          url: `${u}/${name}`,
          method: "post",
          token,
          body,
          ...extra,
        });
      await c.request("/api/v1/fulfillments", { token: ngo });
      await c.request(p, { url: u, token: ngo });
      await c.request(p, {
        url: u,
        token: f.actors.stranger.userId,
        expected: 404,
      });
      await c.request(p, { url: u, expected: 401 });
      f.clients.accounts.set(ngo, { active: false, platformAdmin: false });
      await c.request(p, { url: u, token: ngo, expected: 403 });
      f.clients.accounts.set(ngo, { active: true, platformAdmin: false });
      await c.request("/api/v1/fulfillments", {
        url: "/api/v1/fulfillments?cursor=not-valid",
        token: ngo,
        expected: 400,
      });
      await post(
        "collector",
        ngo,
        { collectorUserId: ngo },
        { key: null, expected: 400 },
      );
      const key = randomUUID();
      const first = await post(
        "collector",
        ngo,
        { collectorUserId: ngo },
        { key },
      );
      assert.deepEqual(
        await post("collector", ngo, { collectorUserId: ngo }, { key }),
        first,
      );
      await post(
        "collector",
        ngo,
        { collectorUserId: f.actors.stranger.userId },
        { key, expected: 422 },
      );
      const disclosurePath = "/api/v1/reservations/{id}/pickup-details";
      const disclosureUrl = `/api/v1/reservations/${f.ids.reservation}/pickup-details`;
      assert.deepEqual(
        await c.request(disclosurePath, {
          url: disclosureUrl,
          token: ngo,
          disclosure: true,
        }),
        f.clients.pickups.get(f.ids.donation),
      );
      const otpKey = randomUUID();
      const otp = await post(
        "otp",
        ngo,
        { purpose: "PICKUP" },
        { key: otpKey, otp: true },
      );
      assert.match(otp.code, /^\d{6}$/);
      const replay = await post(
        "otp",
        ngo,
        { purpose: "PICKUP" },
        { key: otpKey, otp: true },
      );
      assert.equal(replay.code, undefined);
      await post("pickup-confirmation", donor, { code: otp.code });
      const image = await sharp({
        create: { width: 3, height: 3, channels: 3, background: "red" },
      })
        .png()
        .toBuffer();
      const form = new FormData();
      form.set("step", "HANDOVER");
      form.set(
        "file",
        new Blob([new Uint8Array(image)], { type: "image/png" }),
        "evidence.png",
      );
      await post("evidence", donor, form);
      const evidence = await c.request(`${p}/evidence`, {
        url: `${u}/evidence`,
        token: ngo,
        evidence: true,
      });
      assert.equal(evidence.items.length, 1);
      assert.ok(evidence.items[0]);
      assert.match(evidence.items[0].signedUrl ?? "", /^https:/);
      const secondForm = new FormData();
      secondForm.set("step", "RECEIPT");
      secondForm.set(
        "file",
        new Blob([new Uint8Array(image)], { type: "image/png" }),
        "evidence.png",
      );
      await post("evidence", ngo, secondForm);
      const evidenceFirst = await c.request(`${p}/evidence`, {
        url: `${u}/evidence?limit=1`,
        token: ngo,
        evidence: true,
      });
      assert.ok(evidenceFirst.nextCursor);
      const evidenceSecond = await c.request(`${p}/evidence`, {
        url: `${u}/evidence?limit=1&cursor=${encodeURIComponent(evidenceFirst.nextCursor)}`,
        token: ngo,
        evidence: true,
      });
      assert.notEqual(evidenceFirst.items[0]?.id, evidenceSecond.items[0]?.id);
      assert.equal(evidenceSecond.nextCursor, null);
      await post("handover", donor, { quantity: "10" });
      await c.request(disclosurePath, {
        url: disclosureUrl,
        token: ngo,
        expected: 403,
      });
      await post("receipt", ngo, { quantity: "10" });
      await post("quantity-correction", f.actors.admin.userId, {
        quantity: "9",
        reason: "Verified correction.",
      });
      for (const area of ["history", "tracking", "incidents", "evidence"]) {
        await c.request(`${p}/${area}`, {
          url: `${u}/${area}`,
          token: ngo,
          evidence: area === "evidence",
        });
      }
      const seen = new Set<string>();
      let cursor: string | null = null;
      do {
        const page = await c.request(`${p}/history`, {
          url: `${u}/history?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
          token: ngo,
        });
        for (const item of page.items) {
          assert.ok(!seen.has(item.id));
          seen.add(item.id);
        }
        cursor = page.nextCursor;
      } while (cursor && seen.size < 30);
      assert.equal(cursor, null);
      assert.ok(seen.size > 1);
      for (const area of ["history", "incidents", "evidence"]) {
        await c.request(`${p}/${area}`, {
          url: `${u}/${area}?cursor=invalid`,
          token: ngo,
          expected: 400,
        });
        await c.request(`${p}/${area}`, {
          url: `${u}/${area}?unexpected=1`,
          token: ngo,
          expected: 400,
        });
      }
      const audits = await f.prisma.auditEvent.findMany({
        where: { resource: row.id, action: "fulfillment.disclosure" },
      });
      assert.ok(audits.some((a) => a.outcome === "DISCLOSED"));
      assert.ok(audits.some((a) => a.outcome === "DENIED"));
      assertSafe(audits, c.secrets);
      await assertEvents(f, row.id, c.secrets);
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "delivery HTTP contracts across assignment, custody and internal snapshots",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const donation = f.clients.donations.get(f.ids.donation);
      assert.ok(donation);
      f.clients.donations.set(f.ids.donation, {
        ...donation,
        foodSummary: "Fresh produce",
        pickupLocality: "North district",
        collectionDeadline: "2030-01-02T03:04:05.000Z",
      });
      const row = await f.create();
      assert.ok(row.deliveryTask);
      const c = client(await f.http());
      const id = row.id,
        task = row.deliveryTask.id;
      const fp = "/api/v1/fulfillments/{id}",
        fu = `/api/v1/fulfillments/${id}`;
      const tp = "/api/v1/delivery-tasks/{id}",
        tu = `/api/v1/delivery-tasks/${task}`;
      const post = (
        path: string,
        url: string,
        name: string,
        token: string,
        body: unknown,
        extra = {},
      ) =>
        c.request(`${path}/${name}`, {
          url: `${url}/${name}`,
          method: "post",
          token,
          body,
          ...extra,
        });
      const admin = f.actors.admin.userId,
        partner = f.actors.deliveryAdmin.userId,
        operator = f.actors.operator.userId;
      await c.request("/api/v1/delivery-tasks", { token: partner });
      const taskView = await c.request(tp, { url: tu, token: partner });
      assert.equal(taskView["foodSummary"], "Fresh produce");
      assert.equal(taskView["pickupLocality"], "North district");
      assert.equal(taskView["collectionDeadline"], "2030-01-02T03:04:05.000Z");
      await c.request("/api/v1/delivery-tasks", {
        token: f.actors.donor.userId,
        expected: 403,
      });
      await post(tp, tu, "claim", partner, {});
      await post(tp, tu, "assign", partner, {
        operatorUserId: operator,
        partnerOrgId: f.ids.partner,
      });
      await post(tp, tu, "decline", operator, { reason: "Unavailable." });
      await post(tp, tu, "assign", admin, {
        operatorUserId: operator,
        partnerOrgId: f.ids.partner,
      });
      await post(tp, tu, "reassign", admin, {
        operatorUserId: f.actors.replacement.userId,
        partnerOrgId: f.ids.partner,
        reason: "Operator changed.",
      });
      await post(tp, tu, "reassign", admin, {
        operatorUserId: operator,
        partnerOrgId: f.ids.partner,
        reason: "Operator restored.",
      });
      await post(fp, fu, "consents", f.actors.donor.userId, {
        kind: "DONOR_PICKUP_CONSENT",
        policyVersion: "v1",
      });
      await post(fp, fu, "consents", f.actors.ngo.userId, {
        kind: "NGO_DROPOFF_CONSENT",
        policyVersion: "v1",
      });
      await post(tp, tu, "accept", operator, {});
      const routePath = `${tp}/route-details`,
        routeUrl = `${tu}/route-details`;
      assert.deepEqual(
        await c.request(routePath, {
          url: routeUrl,
          token: operator,
          disclosure: true,
        }),
        f.clients.pickups.get(f.ids.donation),
      );
      const otp = await post(
        fp,
        fu,
        "otp",
        operator,
        { purpose: "PICKUP" },
        { otp: true },
      );
      await post(fp, fu, "pickup-confirmation", f.actors.donor.userId, {
        code: otp.code,
      });
      await post(fp, fu, "handover", f.actors.donor.userId, { quantity: "10" });
      await post(tp, tu, "pickup", operator, { quantity: "10" });
      assert.deepEqual(
        await c.request(routePath, {
          url: routeUrl,
          token: operator,
          disclosure: true,
        }),
        f.clients.dropoffs.get(f.ids.ngo),
      );
      const dropoff = await post(
        fp,
        fu,
        "otp",
        f.actors.ngo.userId,
        { purpose: "DROPOFF" },
        { otp: true },
      );
      await post(tp, tu, "deliver", operator, {
        quantity: "10",
        code: dropoff.code,
      });
      await c.request(routePath, {
        url: routeUrl,
        token: operator,
        expected: 403,
      });
      await post(fp, fu, "receipt", f.actors.ngo.userId, { quantity: "10" });
      const ip = "/internal/v1/fulfillments/by-reservation/{reservationId}";
      const iu = `/internal/v1/fulfillments/by-reservation/${f.ids.reservation}`;
      await c.request(ip, { url: iu, token: "scoped-test-service" });
      await c.request("/internal/v1/fulfillments/snapshots", {
        token: "scoped-test-service",
      });
      await c.request(ip, { url: iu, expected: 401 });
      await c.request(ip, { url: iu, token: operator, expected: 401 });
      const userClaims = Buffer.from(
        JSON.stringify({ role: "authenticated" }),
      ).toString("base64url");
      await c.request(ip, {
        url: iu,
        token: `x.${userClaims}.x`,
        expected: 403,
      });
      const audits = await f.prisma.auditEvent.findMany({
        where: { resource: id, action: "fulfillment.disclosure" },
      });
      assert.ok(audits.some((a) => a.outcome === "DISCLOSED"));
      assert.ok(audits.some((a) => a.outcome === "DENIED"));
      assertSafe(audits, c.secrets);
      await assertEvents(f, id, c.secrets);
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "missing owner task metadata stays explicitly null",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const row = await f.create();
      assert.ok(row.deliveryTask);
      const c = client(await f.http());
      const task = await c.request("/api/v1/delivery-tasks/{id}", {
        url: `/api/v1/delivery-tasks/${row.deliveryTask.id}`,
        token: f.actors.deliveryAdmin.userId,
      });
      assert.equal(task["foodSummary"], null);
      assert.equal(task["pickupLocality"], null);
      assert.equal(task["collectionDeadline"], null);
      assertSafe(f.events, c.secrets);
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "multi-organization claim requires an authorized selected partner",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const row = await f.create();
      assert.ok(row.deliveryTask);
      const admin = f.actors.deliveryAdmin.userId;
      const memberships = f.clients.membershipMap.get(admin);
      assert.ok(memberships?.[0]);
      f.clients.membershipMap.set(admin, [
        ...memberships,
        { ...memberships[0], organizationId: randomUUID() },
      ]);
      const c = client(await f.http());
      const path = "/api/v1/delivery-tasks/{id}/claim";
      const url = `/api/v1/delivery-tasks/${row.deliveryTask.id}/claim`;
      const claim = (body: unknown, expected: number) =>
        c.request(path, { url, token: admin, method: "post", body, expected });
      await claim({}, 400);
      await claim({ partnerOrgId: randomUUID() }, 403);
      await claim({ partnerOrgId: "invalid" }, 400);
      await claim({ partnerOrgId: f.ids.partner, extra: true }, 400);
      await claim({ partnerOrgId: f.ids.partner }, 200);
      const task = await f.prisma.deliveryTask.findUniqueOrThrow({
        where: { id: row.deliveryTask.id },
      });
      assert.equal(task.claimedByOrgId, f.ids.partner);
      assertSafe(f.events, c.secrets);
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "internal snapshots require the correct service audience and scope",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      await f.create();
      const verifier = new InMemoryServiceIdentityVerifier();
      const identity = {
        caller: "impact-service",
        audience: "fulfillment-service",
        scopes: ["fulfillment:read-snapshot"],
        expiresAt: Date.now() + 60_000,
      };
      verifier.issue("right-scope", identity);
      verifier.issue("wrong-scope", { ...identity, scopes: ["other:read"] });
      verifier.issue("wrong-audience", {
        ...identity,
        audience: "other-service",
      });
      const { logger, metrics } = createObservability(f.config);
      const app = createApp({
        config: f.config,
        logger,
        metrics,
        checks: [],
        isShuttingDown: () => false,
        domainRouters: createFulfillmentRouters({
          service: f.service,
          config: f.config,
          verifier,
          auth: { verifyAccessToken: async () => ({ reason: "invalid" }) },
        }),
      });
      const server = await new Promise<ReturnType<typeof app.listen>>(
        (resolve) => {
          const listening = app.listen(0, "127.0.0.1", () =>
            resolve(listening),
          );
        },
      );
      try {
        const c = client(
          `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        );
        const path = "/internal/v1/fulfillments/by-reservation/{reservationId}";
        const url = `/internal/v1/fulfillments/by-reservation/${f.ids.reservation}`;
        await c.request(path, { url, token: "right-scope" });
        await c.request(path, { url, token: "wrong-scope", expected: 403 });
        await c.request(path, { url, token: "wrong-audience", expected: 403 });
        assertSafe(f.events, c.secrets);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "incident resolution, failure and reopening are contract-checked over HTTP",
  { skip: skipDatabase },
  async () => {
    const f = await fixture("DELIVERY_PARTNER");
    try {
      const row = await f.create();
      assert.ok(row.deliveryTask);
      const c = client(await f.http());
      const fp = "/api/v1/fulfillments/{id}",
        fu = `/api/v1/fulfillments/${row.id}`;
      const post = (path: string, url: string, token: string, body: unknown) =>
        c.request(path, { url, token, body, method: "post" });
      await post(`${fp}/incidents`, `${fu}/incidents`, f.actors.donor.userId, {
        type: "OTHER",
        reason: "Check custody.",
      });
      const incident = await f.prisma.incident.findFirstOrThrow({
        where: { fulfillmentId: row.id, resolvedAt: null },
      });
      await post(
        `${fp}/incidents/{incidentId}/resolve`,
        `${fu}/incidents/${incident.id}/resolve`,
        f.actors.admin.userId,
        { outcome: "RESUME", reason: "Check complete." },
      );
      await post(`${fp}/failure`, `${fu}/failure`, f.actors.donor.userId, {
        stage: "PICKUP",
        reason: "Pickup unavailable.",
      });
      const failure = await f.prisma.incident.findFirstOrThrow({
        where: { fulfillmentId: row.id, resolvedAt: null },
      });
      await post(
        `${fp}/incidents/{incidentId}/resolve`,
        `${fu}/incidents/${failure.id}/resolve`,
        f.actors.admin.userId,
        { outcome: "RESUME", reason: "Ready to retry." },
      );
      await post(
        "/api/v1/delivery-tasks/{id}/reopen",
        `/api/v1/delivery-tasks/${row.deliveryTask.id}/reopen`,
        f.actors.admin.userId,
        { reason: "Retry pickup." },
      );
      const firstPage = await c.request(`${fp}/incidents`, {
        url: `${fu}/incidents?limit=1`,
        token: f.actors.donor.userId,
      });
      assert.ok(firstPage.nextCursor);
      const secondPage = await c.request(`${fp}/incidents`, {
        url: `${fu}/incidents?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor)}`,
        token: f.actors.donor.userId,
      });
      assert.equal(firstPage.items.length, 1);
      assert.equal(secondPage.items.length, 1);
      assert.notEqual(firstPage.items[0]?.id, secondPage.items[0]?.id);
      assert.equal(secondPage.nextCursor, null);
      await assertEvents(f, row.id, c.secrets);
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "100 generated invalid requests and real event fixtures remain private",
  { skip: skipDatabase },
  async () => {
    const f = await fixture();
    try {
      const row = await f.create();
      await f.authorize();
      await f.command(f.actors.ngo, row.id, "collector", {
        collectorUserId: f.actors.ngo.userId,
      });
      await f.command(f.actors.ngo, row.id, "incidents", {
        type: "OTHER",
        reason: "Check custody.",
      });
      const c = client(await f.http());
      await fc.assert(
        fc.asyncProperty(fc.string({ maxLength: 48 }), async (input) => {
          await c.request("/api/v1/fulfillments", {
            url: `/api/v1/fulfillments?unexpected=${encodeURIComponent(input)}`,
            token: f.actors.ngo.userId,
            expected: 400,
          });
          await assertEvents(f, row.id, c.secrets);
        }),
        { numRuns: 100 },
      );
    } finally {
      await f.cleanup();
    }
  },
);

test(
  "every documented domain operation is exercised",
  { skip: skipDatabase },
  () => {
    const expected = Object.entries(spec.paths).flatMap(([path, operations]) =>
      path.startsWith("/api/") || path.startsWith("/internal/")
        ? Object.keys(operations)
            .filter((method) => method === "get" || method === "post")
            .map((method) => `${method} ${path}`)
        : [],
    );
    assert.deepEqual(
      expected.filter((operation) => !exercised.has(operation)),
      [],
    );
  },
);
