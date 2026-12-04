// PL-006 task 12.1 (AC-015; PRV-001 to PRV-004, SEC-004, SEC-008, NFR-004; testing.md "Privacy tests").
//
// Every marketplace, recommendation and internal-evaluate response, every log line and every audit and outbox
// record produced by this suite is searched for an exact address, exact coordinates, donor contact and NGO
// contact. Synthetic canary values are pushed through every input Matching accepts (query strings, evaluate
// bodies, consumed events, snapshot pages) and must not come out anywhere. Real PostgreSQL/PostGIS as
// matching_rt, the real routers and use cases on the real `createApp`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { createLogger, loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { createMatchingEventHandler } from "../../src/messaging/matching-event-handler.ts";
import { DonationServiceClient } from "../../src/modules/matching/infrastructure/snapshot-clients/donation-service-client.ts";
import { OrganizationServiceClient } from "../../src/modules/matching/infrastructure/snapshot-clients/organization-service-client.ts";
import { createObservability } from "../../src/observability/observability.ts";
import {
  CAT_A,
  MATCHING_INTERNAL_SCOPES,
  NOW,
  createApiHarness,
  hours,
  newUserId,
  testPolicyInput,
  type ApiHarness,
} from "../helpers/api-harness.ts";
import {
  envelope,
  FAR_LAT,
  FAR_LNG,
  PAST_DEADLINE,
  cleanupConsumerRows,
  validPayload,
} from "../messaging/support.ts";
import {
  CANARY,
  LogCapture,
  PRIVATE_EXTRAS,
  assertNoPrivateData,
  decimalPlaces,
  keysOf,
} from "./support.ts";

const M = "/api/v1/marketplace";
const MATCHES = "/api/v1/matches";
const EVALUATE = "/internal/v1/eligibility/evaluate";

let api: ApiHarness;
let server: Server;
let baseUrl: string;
const logs = new LogCapture();
const startedAt = new Date(Date.now() - 1000);
const eventSubjectIds: string[] = [];

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly cacheControl: string | null;
  readonly text: string;
}
/** Every response of the suite, in order. The last test scans them all again. */
const seen: Seen[] = [];

before(async () => {
  api = await createApiHarness({
    // An unhandled failure: the response must be the safe 500 envelope. The shared error handler
    // (libs/backend/common) logs `err.message` of a 5xx, so the message here is private-data free, as every
    // message raised by this service is (it stores and receives no private data).
    rebuildProjection: () =>
      Promise.reject(new Error("synthetic rebuild failure")),
  });
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "matching-service",
    PORT: "3003",
    NODE_ENV: "test",
    LOG_LEVEL: "debug",
  });
  const { metrics } = createObservability(config);
  const logger = createLogger({
    service: "matching-service",
    level: "debug",
    write: logs.write,
  });
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    matchingApi: api.routers,
  });
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  // The active policy every dependent route needs, created and activated through the API.
  const admin = await api.asPlatformAdmin(newUserId());
  const created = await call("POST", "/api/v1/match-policies", {
    headers: admin,
    body: testPolicyInput(),
  });
  assert.equal(created.status, 201);
  const activated = await call(
    "POST",
    `/api/v1/match-policies/${(created.json as { id: string }).id}/activate`,
    { headers: admin },
  );
  assert.equal(activated.status, 200);
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    await cleanupConsumerRows(api.h, eventSubjectIds);
  } finally {
    await api.close();
  }
});

interface Reply {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly json: unknown;
}

async function call(
  method: string,
  path: string,
  options: {
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
  } = {},
): Promise<Reply> {
  const headers: Record<string, string> = { ...options.headers };
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers["content-type"] = "application/json";
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["content-type"] = "application/json";
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });
  const text = await response.text();
  seen.push({
    method,
    path: path.split("?")[0] ?? path,
    status: response.status,
    cacheControl: response.headers.get("cache-control"),
    text,
  });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, headers: response.headers, text, json };
}

/** Asserts the response carries no private data and is not cacheable. */
function assertPrivate(label: string, reply: Reply): void {
  assertNoPrivateData(label, reply.text);
  assert.equal(reply.headers.get("cache-control"), "no-store", label);
}

/** Whole `donation_projection` row as text, for a donation id. */
async function projectionRowText(donationId: string): Promise<string> {
  const result = await api.h.mig.query(
    `SELECT row_to_json(d)::text AS t FROM matching.donation_projection d WHERE donation_id = $1::uuid`,
    [donationId],
  );
  return String(result.rows[0]?.["t"] ?? "");
}

describe("the database holds no private column (PRV-001, PRV-002)", () => {
  test("no column of the matching schema is named like an address, contact or exact location", async () => {
    const result = await api.h.mig.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'matching'
          AND column_name ~* '(address|street|phone|mobile|email|contact|exact|instruction|private)'`,
    );
    assert.deepEqual(result.rows, []);
  });
});

describe("marketplace and recommendation responses (PRV-001, PRV-002, AC-015)", () => {
  test("a listing carries approximate location only, and the geo filters never refine it", async () => {
    const ngo = await api.seedNgo({
      serviceAreas: [
        {
          kind: "RADIUS",
          centerLat: -57.5,
          centerLng: 100.5,
          radiusMeters: 5000,
        },
      ],
    });
    const headers = await api.asNgoMember(newUserId(), ngo.organizationId);
    // Sources with many decimals (a coarse public point must come back digit for digit, never finer).
    const sources = [
      { lat: -57.5, lng: 100.5 },
      { lat: -57.4998, lng: 100.5003 },
      { lat: -57.501234567, lng: 100.499876543 },
    ];
    const seeded = [] as { id: string; lat: number; lng: number }[];
    for (const source of sources) {
      const donation = await api.seedDonation({
        approxLat: source.lat,
        approxLng: source.lng,
        collectionDeadline: hours(30),
        pickupWindow: { from: hours(1), to: hours(30) },
      });
      seeded.push({ id: donation.donationId, ...source });
    }
    const queries = [
      `${M}?centerLat=-57.5&centerLng=100.5&radiusMeters=2000&limit=100`,
      `${M}?withinMyServiceAreas=true&limit=100`,
      `${M}?categoryCodes=${CAT_A}&centerLat=-57.5&centerLng=100.5&radiusMeters=2000&limit=100`,
    ];
    for (const query of queries) {
      const reply = await call("GET", query, { headers });
      assert.equal(reply.status, 200, query);
      assertPrivate(query, reply);
      const items = (
        reply.json as {
          items: {
            donationId: string;
            approxLocation: { lat: number; lng: number };
          }[];
        }
      ).items;
      for (const source of seeded) {
        const item = items.find((entry) => entry.donationId === source.id);
        assert.ok(item !== undefined, `${query}: listing ${source.id} missing`);
        assert.equal(item.approxLocation.lat, source.lat);
        assert.equal(item.approxLocation.lng, source.lng);
        assert.ok(
          decimalPlaces(item.approxLocation.lat) <= decimalPlaces(source.lat),
        );
        assert.ok(
          decimalPlaces(item.approxLocation.lng) <= decimalPlaces(source.lng),
        );
        assert.deepEqual(Object.keys(item.approxLocation).sort(), [
          "lat",
          "lng",
        ]);
      }
    }
    const detail = await call("GET", `${M}/${seeded[2]?.id ?? ""}`, {
      headers,
    });
    assert.equal(detail.status, 200);
    assertPrivate("detail", detail);
    const forNgo = await call("GET", `${MATCHES}/for-ngo?limit=100`, {
      headers,
    });
    assert.equal(forNgo.status, 200);
    assertPrivate("for-ngo", forNgo);
    const admin = await api.asPlatformAdmin(newUserId());
    const forDonation = await call(
      "GET",
      `${MATCHES}/for-donation/${seeded[0]?.id ?? ""}`,
      { headers: admin },
    );
    assert.equal(forDonation.status, 200);
    assertPrivate("for-donation", forDonation);
    // Recommendations name an organization by id only.
    for (const key of keysOf(forDonation.json)) {
      assert.ok(!/name|label|locality/i.test(key), key);
    }
  });

  test("private values in the query string are refused and never echoed", async () => {
    const ngo = await api.seedNgo();
    const headers = await api.asNgoMember(newUserId(), ngo.organizationId);
    const queries = [
      `${M}?exactAddress=${encodeURIComponent(CANARY.address)}`,
      `${M}?categoryCodes=${encodeURIComponent(CANARY.address)}&contactEmail=${encodeURIComponent(CANARY.email)}`,
      `${M}?centerLat=${String(CANARY.exactLat)}&centerLng=${String(CANARY.exactLng)}`,
      `${MATCHES}/for-ngo?cursor=${encodeURIComponent(CANARY.address)}`,
    ];
    for (const query of queries) {
      const reply = await call("GET", query, { headers });
      assert.ok(reply.status >= 400 && reply.status < 500, query);
      assertPrivate(query, reply);
    }
  });

  test("error responses carry no private data", async () => {
    const stranger = await api.userToken(newUserId());
    const cases: [string, string, Record<string, string>][] = [
      ["GET", M, {}],
      ["GET", M, { authorization: "Bearer not-a-token" }],
      [
        "GET",
        M,
        {
          authorization: `Bearer ${stranger}`,
          "x-active-organization-id": randomUUID(),
        },
      ],
      ["GET", `${M}/${randomUUID()}`, {}],
      [
        "GET",
        "/api/v1/match-policies",
        { authorization: `Bearer ${stranger}` },
      ],
      ["GET", "/internal/v1/match-policies/active", {}],
    ];
    for (const [method, path, headers] of cases) {
      const reply = await call(method, path, { headers });
      assert.ok(reply.status >= 400, `${method} ${path}`);
      assertNoPrivateData(`${method} ${path}`, reply.text);
    }
  });
});

describe("internal eligibility/evaluate (SEC-004, SEC-008, PRV-001)", () => {
  async function evaluateBody(): Promise<{
    donation: Record<string, unknown>;
    organization: Record<string, unknown>;
    includeScore: boolean;
  }> {
    const donation = await api.seedDonation();
    const ngo = await api.seedNgo();
    return {
      donation: {
        donationId: donation.donationId,
        aggregateVersion: donation.aggregateVersion,
        listingStatus: donation.listingStatus,
        categoryCode: donation.categoryCode,
        quantity: donation.quantity,
        unit: donation.unit,
        collectionDeadline: donation.collectionDeadline,
        pickupWindow: donation.pickupWindow,
        handlingStorageTags: donation.handlingStorageTags,
        approxLat: donation.approxLat,
        approxLng: donation.approxLng,
        approxPrecisionMeters: donation.approxPrecisionMeters,
      },
      organization: {
        organizationId: ngo.organizationId,
        aggregateVersion: ngo.aggregateVersion,
        organizationType: "NGO",
        verificationStatus: ngo.verificationStatus,
        serviceAreas: ngo.serviceAreas,
        capabilityCodes: ngo.capabilityCodes,
        capacityValue: ngo.capacityValue,
        capacityUnit: ngo.capacityUnit,
        readinessFlag: ngo.readinessFlag,
      },
      includeScore: true,
    };
  }
  const evaluateHeaders = (): Record<string, string> => ({
    authorization: `Bearer ${api.serviceToken([MATCHING_INTERNAL_SCOPES.evaluate])}`,
  });

  test("a valid evaluation answers no-store with the result shape only", async () => {
    const reply = await call("POST", EVALUATE, {
      headers: evaluateHeaders(),
      body: await evaluateBody(),
    });
    assert.equal(reply.status, 200);
    assertPrivate("evaluate", reply);
    assert.deepEqual(Object.keys(reply.json as object).sort(), [
      "policyVersionId",
      "result",
      "score",
    ]);
  });

  test("a snapshot with an address, exact coordinates or a contact is refused and never echoed", async () => {
    const base = await evaluateBody();
    for (const [side, extra] of [
      ["donation", PRIVATE_EXTRAS],
      ["organization", PRIVATE_EXTRAS],
      ["donation", { exactAddress: CANARY.address }],
      ["donation", { privateLocation: { exactLat: CANARY.exactLat } }],
      ["organization", { contactPhone: CANARY.phone }],
      ["organization", { contactEmail: CANARY.email }],
    ] as const) {
      const body = {
        ...base,
        [side]: { ...base[side], ...extra },
      };
      const reply = await call("POST", EVALUATE, {
        headers: evaluateHeaders(),
        body,
      });
      assert.equal(reply.status, 400, side);
      assertPrivate(`evaluate ${side}`, reply);
    }
    // Private values in the top level of the body, and in a malformed document.
    const top = await call("POST", EVALUATE, {
      headers: evaluateHeaders(),
      body: { ...base, ...PRIVATE_EXTRAS },
    });
    assert.equal(top.status, 400);
    assertPrivate("evaluate top level", top);
    const malformed = await call("POST", EVALUATE, {
      headers: evaluateHeaders(),
      rawBody: `{"exactAddress": "${CANARY.address}"`,
    });
    assert.ok(malformed.status >= 400 && malformed.status < 500);
    assertPrivate("evaluate malformed", malformed);
  });
});

describe("consumed events and snapshots never store private data (PRV-002, PRV-003)", () => {
  test("a private field on a consumed event is refused or dropped, never stored, logged or audited", async () => {
    const handler = createMatchingEventHandler({
      uow: api.h.uow,
      logger: createLogger({
        service: "matching-service",
        level: "debug",
        write: logs.write,
      }),
      retry: { sleep: () => Promise.resolve() },
    });
    const id = api.h.newDonationId();
    eventSubjectIds.push(id);
    await api.h.uow.run((ctx) =>
      ctx.repositories.donationProjections.upsertIfNewer({
        donationId: id,
        aggregateVersion: 1,
        sourceEventAt: new Date().toISOString(),
        listingStatus: "PUBLISHED",
        categoryCode: CAT_A,
        quantity: 5,
        unit: "it-privacy-unit",
        collectionDeadline: PAST_DEADLINE,
        pickupWindow: { from: PAST_DEADLINE, to: PAST_DEADLINE },
        handlingStorageTags: [],
        approxLat: FAR_LAT,
        approxLng: FAR_LNG,
        approxPrecisionMeters: 500,
      }),
    );
    for (const eventType of [
      "DonationUpdated",
      "DonationPaused",
      "DonationCancelled",
      "DonationPublished",
    ]) {
      const event = envelope(api.h, eventType, id, {
        ...validPayload(eventType, id, 2),
        ...PRIVATE_EXTRAS,
      });
      await handler(event, { correlationId: "it-privacy-consumer" }).catch(
        () => undefined,
      );
      assertNoPrivateData(`${eventType} row`, await projectionRowText(id));
    }
    const organizationId = api.h.newOrganizationId();
    eventSubjectIds.push(organizationId);
    const orgEvent = envelope(api.h, "NgoCapabilitiesChanged", organizationId, {
      ...validPayload("NgoCapabilitiesChanged", organizationId, 2),
      ...PRIVATE_EXTRAS,
    });
    await handler(orgEvent, { correlationId: "it-privacy-consumer" }).catch(
      () => undefined,
    );
    const ngoRow = await api.h.mig.query(
      `SELECT row_to_json(n)::text AS t FROM matching.ngo_projection n WHERE organization_id = $1::uuid`,
      [organizationId],
    );
    assertNoPrivateData("ngo row", String(ngoRow.rows[0]?.["t"] ?? ""));
  });

  test("a snapshot page with private fields maps to projection rows without them", async () => {
    const signer = { sign: () => Promise.resolve("synthetic-service-token") };
    const donationId = randomUUID();
    const donationPage = {
      items: [
        {
          id: donationId,
          version: 3,
          listingStatus: "PUBLISHED",
          availabilityStatus: "AVAILABLE",
          categoryCode: CAT_A,
          storageCodes: ["cold"],
          handlingCodes: [],
          collectionWindowStartAt: hours(1),
          collectionDeadlineAt: hours(9),
          currentQuantity: 12.5,
          currentUnitCode: "kg",
          publicLocation: { approxLat: 23.0123, approxLng: 72.5123 },
          privateLocation: {
            exactAddress: CANARY.address,
            exactLat: CANARY.exactLat,
            exactLng: CANARY.exactLng,
          },
          exactAddress: CANARY.address,
          contactPhone: CANARY.phone,
          contactEmail: CANARY.email,
        },
      ],
      nextCursor: null,
    };
    const donations = new DonationServiceClient({
      baseUrl: "http://127.0.0.1:1",
      signer,
      tokenTtlSeconds: 60,
      timeoutMs: 1000,
      approxPrecisionMeters: 500,
      now: () => NOW,
      fetch: () => Promise.resolve(Response.json(donationPage)),
    });
    const donationResult = await donations.fetchPage(null, 10);
    assert.equal(donationResult.items.length, 1);
    assertNoPrivateData(
      "donation snapshot rows",
      JSON.stringify(donationResult),
    );
    assert.equal(donationResult.items[0]?.approxLat, 23.0123);
    assert.equal(donationResult.items[0]?.approxLng, 72.5123);

    const organizationPage = {
      items: [
        {
          organizationId: randomUUID(),
          organizationType: "NGO",
          status: "VERIFIED",
          aggregateVersion: 2,
          capabilityVersion: 1,
          capabilities: ["cold"],
          serviceAreas: [],
          contactPerson: CANARY.contactPerson,
          contactPhone: CANARY.phone,
          contactEmail: CANARY.email,
          exactAddress: CANARY.address,
        },
      ],
      nextCursor: null,
    };
    const organizations = new OrganizationServiceClient({
      baseUrl: "http://127.0.0.1:1",
      signer,
      tokenTtlSeconds: 60,
      timeoutMs: 1000,
      now: () => NOW,
      fetch: () => Promise.resolve(Response.json(organizationPage)),
    });
    const organizationResult = await organizations.fetchPage(null, 10);
    assert.equal(organizationResult.items.length, 1);
    assertNoPrivateData(
      "organization snapshot rows",
      JSON.stringify(organizationResult),
    );
  });
});

describe("the whole suite left no private data behind (NFR-004, PRV-003, SEC-008)", () => {
  test("an unhandled failure answers a safe 500 without its message and is logged", async () => {
    const admin = await api.asPlatformAdmin(newUserId());
    const reply = await call(
      "POST",
      "/api/v1/match-policies/rebuild-projections?target=donation",
      { headers: admin },
    );
    assert.equal(reply.status, 500);
    assertPrivate("rebuild failure", reply);
    assert.ok(
      logs.lines.some((line) => line.includes("Request failed")),
      "the failure was not logged",
    );
    assert.ok(!reply.text.includes("synthetic rebuild failure"));
  });

  test("every log line is JSON without private data, and consumer lines carry the correlation ID", () => {
    assert.ok(logs.lines.length > 0, "the suite produced no log lines");
    for (const line of logs.lines) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      assertNoPrivateData("log line", line);
      if (typeof parsed["eventId"] === "string") {
        assert.equal(parsed["correlationId"], "it-privacy-consumer");
      }
    }
  });

  test("audit and outbox records written by this suite hold no private data", async () => {
    const audit = await api.h.mig.query(
      `SELECT row_to_json(a)::text AS t FROM matching.audit_event a
        WHERE occurred_at >= $1
          AND (actor LIKE 'it-matching:%' OR actor = 'system:matching-event-consumer')`,
      [startedAt.toISOString()],
    );
    assert.ok(audit.rows.length > 0, "the suite wrote no audit rows");
    for (const row of audit.rows) {
      assertNoPrivateData("audit row", String(row["t"]));
    }
    const outbox = await api.h.mig.query(
      `SELECT row_to_json(o)::text AS t FROM matching.outbox o
        WHERE created_at >= $1 AND event_type = 'AuditEventRecorded'
          AND payload->>'aggregateId' IN (
            SELECT id::text FROM matching.audit_event
             WHERE occurred_at >= $1
               AND (actor LIKE 'it-matching:%' OR actor = 'system:matching-event-consumer'))`,
      [startedAt.toISOString()],
    );
    assert.ok(outbox.rows.length > 0, "the suite wrote no outbox rows");
    for (const row of outbox.rows) {
      assertNoPrivateData("outbox row", String(row["t"]));
    }
  });

  test("every response of a public or internal router, errors included, is no-store and clean", () => {
    const routed = seen.filter(
      (entry) =>
        entry.path.startsWith("/api/v1") ||
        entry.path.startsWith("/internal/v1"),
    );
    assert.ok(routed.length >= 20, `only ${String(routed.length)} responses`);
    for (const entry of routed) {
      assert.equal(
        entry.cacheControl,
        "no-store",
        `${entry.method} ${entry.path} -> ${String(entry.status)}`,
      );
      assertNoPrivateData(`${entry.method} ${entry.path}`, entry.text);
    }
  });
});
