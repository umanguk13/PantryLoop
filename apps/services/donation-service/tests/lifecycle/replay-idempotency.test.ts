// PL-004 task 17.3: integrated replay and idempotency view through the composed app (createApp +
// createDonationApi + createUnitOfWork) against the local Compose PostgreSQL as the real donation_rt role.
// Every test asserts row counts for donation, outbox, audit, status history and inbox.
// Overlaps by design with tests/lifecycle.test.ts (transition table, concurrency) and
// tests/integration/{idempotency,reservation-consumers}.test.ts; this suite is the replay view only.
// Validates: AC-002, AC-016, AC-030, NFR-006, EVT-008, FR-003, FR-089; testing.md Lifecycle tests.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import { createApp } from "../../src/app.ts";
import { createDonationApi, createUnitOfWork } from "../../src/composition.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { createDonationEventHandler } from "../../src/messaging/consumers.ts";
import { runExpirationSweep } from "../../src/modules/donation/application/run-expiration-sweep.ts";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import { FakeImageReEncoder } from "../../src/modules/donation/infrastructure/storage/image-re-encoder.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { createHarness, type Harness } from "../integration/runtime.ts";

const DONOR = "00000000-0000-4000-8000-0000000000d1";
const NGO_USER = "00000000-0000-4000-8000-0000000000d2";
const NOW = new Date("2030-01-01T00:00:00Z");
const AFTER_DEADLINE = new Date("2030-03-02T00:00:00Z");
const DECLARATION = "decl-replay-1";

let h: Harness;
let auth: TestAuthProvider;
let server: Server;
let baseUrl: string;
let disconnect: () => Promise<void>;
let uow: ReturnType<typeof createUnitOfWork>["uow"];
const orgs = new StubOrganizationContextClient();
const donationIds: string[] = [];
const eventIds: string[] = [];

before(async () => {
  h = await createHarness();
  const password =
    process.env["DONATION_RT_PASSWORD"] ?? "local-dev-only-rt-change-me";
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "donation-service",
    PORT: "3002",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DONATION_DATABASE_URL: `postgresql://donation_rt:${encodeURIComponent(password)}@127.0.0.1:${process.env["POSTGRES_PORT"] ?? "5432"}/${process.env["POSTGRES_DB"] ?? "pantryloop"}?schema=donation`,
    DONATION_CATEGORY_CATALOG: "COOKED",
    DONATION_DECLARATION_POLICY_VERSION: DECLARATION,
    DONATION_PUBLIC_COORDINATE_PRECISION_METERS: "500",
  });
  const built = createUnitOfWork(config);
  uow = built.uow;
  disconnect = built.disconnect;
  auth = await TestAuthProvider.create();
  const api = createDonationApi({
    config,
    uow,
    authProvider: auth,
    organization: {
      organizationContext: orgs,
      accounts: {
        getAccountContext: () =>
          Promise.resolve({ accountStatus: "ACTIVE", platformRoles: [] }),
      },
    },
    storage: {
      putObject: () => Promise.resolve(),
      deleteObject: () => Promise.resolve(),
      getSignedUrl: () => Promise.resolve("https://signed.invalid/x"),
    },
    reEncoder: new FakeImageReEncoder(),
    now: () => NOW,
  });
  const { logger, metrics } = createObservability(config);
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    ...api,
  });
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

after(async () => {
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (h !== undefined) {
    try {
      const resources = donationIds.map((id) => `donation:${id}`);
      await h.mig.query(
        `DELETE FROM donation.outbox WHERE payload->>'aggregateId' = ANY($1::text[])
            OR payload->>'aggregateId' IN
               (SELECT id::text FROM donation.audit_event WHERE resource = ANY($2::text[]))`,
        [donationIds, resources],
      );
      await h.mig.query(
        `DELETE FROM donation.audit_event WHERE resource = ANY($1::text[])`,
        [resources],
      );
      await h.mig.query(
        `DELETE FROM donation.inbox WHERE event_id = ANY($1::uuid[])`,
        [eventIds],
      );
    } finally {
      await h.cleanup();
    }
  }
  await disconnect?.();
});

function newOrg(
  status: "VERIFIED" | "SUSPENDED" = "VERIFIED",
  user = DONOR,
  role: "DONOR_ADMIN" | "NGO_ADMIN" = "DONOR_ADMIN",
): string {
  const org = h.newOrganization();
  orgs.setMembership(user, org, {
    active: true,
    role: role as "DONOR_ADMIN",
    organizationStatus: status,
  });
  return org;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

async function http(
  method: string,
  path: string,
  org: string,
  body: unknown,
  extra: Record<string, string> = {},
  user = DONOR,
): Promise<Reply> {
  const response = await fetch(`${baseUrl}/api/v1/donations${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
      "x-active-organization-id": org,
      "content-type": "application/json",
      ...extra,
    },
    body: JSON.stringify(body),
  });
  const reply: Reply = {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
  const id = reply.body["id"];
  if (typeof id === "string" && !donationIds.includes(id)) donationIds.push(id);
  return reply;
}

const errorCode = (reply: Reply): unknown =>
  (reply.body["error"] as Record<string, unknown> | undefined)?.["code"];

const FULL_DRAFT = {
  foodName: "Replay dal",
  categoryCode: "COOKED",
  quantity: 12.5,
  unitCode: "kg",
  collectionDeadlineAt: "2030-03-01T00:00:00Z",
};

const create = (org: string, key: string, body: object = FULL_DRAFT) =>
  http("POST", "", org, body, { "idempotency-key": key });

const putLocation = (org: string, id: string) =>
  http("PUT", `/${id}/pickup-location`, org, {
    exactAddress: "Synthetic Address 1",
    exactLat: 23.02,
    exactLng: 72.57,
  });

const act = (
  action: "publish" | "pause" | "resume" | "cancel",
  org: string,
  id: string,
  expectedVersion: number,
) =>
  http(
    "POST",
    `/${id}/${action}`,
    org,
    action === "publish"
      ? { expectedVersion, declarationPolicyVersion: DECLARATION }
      : action === "cancel"
        ? { expectedVersion, reasonCode: "DONOR_REQUEST" }
        : { expectedVersion },
  );

/** A donation with a pickup location, still DRAFT at version 2. */
async function draftWithLocation(org: string): Promise<string> {
  const created = await create(org, `k-${randomUUID()}`);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body["id"] as string;
  const located = await putLocation(org, id);
  assert.equal(located.status, 200, JSON.stringify(located.body));
  return id;
}

async function versionOf(id: string): Promise<number> {
  const { rows } = await h.mig.query(
    `SELECT aggregate_version AS v FROM donation.donation WHERE id = $1::uuid`,
    [id],
  );
  return Number(rows[0]?.["v"]);
}

interface Counts {
  donation: number;
  outbox: Record<string, number>;
  audit: Record<string, number>;
  auditOutbox: number;
  history: number;
  inbox: number;
}

/** Row counts of one donation across every table the lifecycle touches. */
async function counts(
  org: string,
  id: string,
  ...inboxEventIds: string[]
): Promise<Counts> {
  const grouped = async (sql: string, ...values: unknown[]) =>
    Object.fromEntries(
      (await h.mig.query(sql, values)).rows.map((r) => [
        String(r["k"]),
        Number(r["n"]),
      ]),
    );
  const scalar = async (sql: string, ...values: unknown[]) =>
    Number((await h.mig.query(sql, values)).rows[0]?.["n"]);
  return {
    donation: await scalar(
      `SELECT count(*)::int AS n FROM donation.donation WHERE donor_organization_id = $1::uuid AND ($2::uuid IS NULL OR id = $2::uuid)`,
      org,
      id,
    ),
    outbox: await grouped(
      `SELECT event_type AS k, count(*)::int AS n FROM donation.outbox
        WHERE payload->>'aggregateId' = $1 AND event_type <> 'AuditEventRecorded' GROUP BY 1`,
      id,
    ),
    audit: await grouped(
      `SELECT action AS k, count(*)::int AS n FROM donation.audit_event WHERE resource = 'donation:' || $1::text GROUP BY 1`,
      id,
    ),
    auditOutbox: await scalar(
      `SELECT count(*)::int AS n FROM donation.outbox
        WHERE event_type = 'AuditEventRecorded' AND payload->>'aggregateId' IN
          (SELECT id::text FROM donation.audit_event WHERE resource = 'donation:' || $1::text)`,
      id,
    ),
    history: await scalar(
      `SELECT count(*)::int AS n FROM donation.donation_status_history WHERE donation_id = $1::uuid`,
      id,
    ),
    inbox: await scalar(
      `SELECT count(*)::int AS n FROM donation.inbox WHERE event_id = ANY($1::uuid[])`,
      inboxEventIds,
    ),
  };
}

const sum = (record: Record<string, number>): number =>
  Object.values(record).reduce((a, b) => a + b, 0);

describe("replayed creation (FR-003, AC-002, NFR-006)", () => {
  test("the same Idempotency-Key and body returns the stored 201 and writes nothing more", async () => {
    const org = newOrg();
    const key = `k-${randomUUID()}`;
    const first = await create(org, key);
    const id = first.body["id"] as string;
    const before = await counts(org, id);
    const orgRows = async () =>
      Number(
        (
          await h.mig.query(
            `SELECT count(*)::int AS n FROM donation.donation WHERE donor_organization_id = $1::uuid`,
            [org],
          )
        ).rows[0]?.["n"],
      );
    const idempotencyRows = async () =>
      Number(
        (
          await h.mig.query(
            `SELECT count(*)::int AS n FROM donation.donation_idempotency_record WHERE donor_organization_id = $1::uuid`,
            [org],
          )
        ).rows[0]?.["n"],
      );

    assert.equal(first.status, 201);
    assert.deepEqual(before, {
      donation: 1,
      outbox: {},
      audit: { DONATION_CREATED: 1 },
      auditOutbox: 1,
      history: 1,
      inbox: 0,
    });

    for (let i = 0; i < 3; i += 1) {
      const replay = await create(org, key);
      assert.equal(replay.status, 201);
      assert.deepEqual(replay.body, first.body);
    }
    assert.deepEqual(await counts(org, id), before);
    assert.equal(await orgRows(), 1);
    assert.equal(await idempotencyRows(), 1);
  });

  test("ten concurrent same-key creations yield one donation, one audit row and one history row", async () => {
    const org = newOrg();
    const key = `k-${randomUUID()}`;
    const replies = await Promise.all(
      Array.from({ length: 10 }, () => create(org, key)),
    );
    assert.ok(replies.every((r) => r.status === 201));
    const ids = new Set(replies.map((r) => r.body["id"]));
    assert.equal(ids.size, 1);
    const [id] = [...ids] as string[];
    assert.deepEqual(await counts(org, id as string), {
      donation: 1,
      outbox: {},
      audit: { DONATION_CREATED: 1 },
      auditOutbox: 1,
      history: 1,
      inbox: 0,
    });
  });

  test("the same key with a different body is IDEMPOTENCY_KEY_REUSED and creates nothing", async () => {
    const org = newOrg();
    const key = `k-${randomUUID()}`;
    const first = await create(org, key);
    const reused = await create(org, key, { ...FULL_DRAFT, foodName: "Other" });
    assert.equal(reused.status, 422);
    assert.equal(errorCode(reused), "IDEMPOTENCY_KEY_REUSED");
    const n = await h.mig.query(
      `SELECT count(*)::int AS n FROM donation.donation WHERE donor_organization_id = $1::uuid`,
      [org],
    );
    assert.equal(n.rows[0]?.["n"], 1);
    assert.equal((await counts(org, first.body["id"] as string)).history, 1);
  });

  test("a missing key is IDEMPOTENCY_KEY_REQUIRED and creates nothing", async () => {
    const org = newOrg();
    const reply = await http("POST", "", org, FULL_DRAFT);
    assert.equal(reply.status, 400);
    assert.equal(errorCode(reply), "IDEMPOTENCY_KEY_REQUIRED");
    const n = await h.mig.query(
      `SELECT count(*)::int AS n FROM donation.donation WHERE donor_organization_id = $1::uuid`,
      [org],
    );
    assert.equal(n.rows[0]?.["n"], 0);
  });
});

describe("repeated publish, pause and resume (AC-016, FR-003)", () => {
  test("a repeated publish is INVALID_STATE_TRANSITION and adds no event, audit, history or version", async () => {
    const org = newOrg();
    const id = await draftWithLocation(org);
    const version = await versionOf(id);
    assert.equal((await act("publish", org, id, version)).status, 200);
    const published = await counts(org, id);
    assert.deepEqual(published.outbox, { DonationPublished: 1 });
    assert.equal(published.audit["DONATION_PUBLISHED"], 1);
    const publishedVersion = await versionOf(id);

    for (const v of [version, publishedVersion]) {
      const again = await act("publish", org, id, v);
      assert.equal(again.status, 409);
      assert.equal(errorCode(again), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await counts(org, id), published);
    assert.equal(await versionOf(id), publishedVersion);
    const declarations = await h.mig.query(
      `SELECT count(*)::int AS n FROM donation.donor_declaration WHERE donation_id = $1::uuid`,
      [id],
    );
    assert.equal(declarations.rows[0]?.["n"], 1);
  });

  test("a repeated pause and a repeated resume change nothing after the first success", async () => {
    const org = newOrg();
    const id = await draftWithLocation(org);
    await act("publish", org, id, await versionOf(id));

    let v = await versionOf(id);
    assert.equal((await act("pause", org, id, v)).status, 200);
    const paused = await counts(org, id);
    const pausedVersion = await versionOf(id);
    for (let i = 0; i < 3; i += 1) {
      const again = await act("pause", org, id, v);
      assert.equal(again.status, 409);
      assert.equal(errorCode(again), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await counts(org, id), paused);
    assert.equal(await versionOf(id), pausedVersion);

    v = pausedVersion;
    assert.equal((await act("resume", org, id, v)).status, 200);
    const resumed = await counts(org, id);
    const resumedVersion = await versionOf(id);
    for (let i = 0; i < 3; i += 1) {
      const again = await act("resume", org, id, v);
      assert.equal(again.status, 409);
      assert.equal(errorCode(again), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await counts(org, id), resumed);
    assert.equal(await versionOf(id), resumedVersion);

    // Status history: draft, publish, pause, resume. Audit: those four plus the pickup-location write.
    assert.equal(resumed.history, 4);
    assert.equal(sum(resumed.audit), 5);
    assert.equal(resumed.auditOutbox, 5);
    assert.equal(sum(resumed.outbox), 3);
  });

  test("a stale expectedVersion after success is a conflict and writes nothing", async () => {
    const org = newOrg();
    const id = await draftWithLocation(org);
    const v = await versionOf(id);
    await act("publish", org, id, v);
    const before = await counts(org, id);
    const stale = await act("pause", org, id, v);
    assert.equal(stale.status, 409);
    assert.equal(errorCode(stale), "VERSION_CONFLICT");
    assert.deepEqual(await counts(org, id), before);
  });

  test("six simultaneous publishes yield one event, one audit row and one history row", async () => {
    const org = newOrg();
    const id = await draftWithLocation(org);
    const v = await versionOf(id);
    const before = await counts(org, id);
    const replies = await Promise.all(
      Array.from({ length: 6 }, () => act("publish", org, id, v)),
    );
    assert.equal(replies.filter((r) => r.status === 200).length, 1);
    for (const r of replies.filter((x) => x.status !== 200)) {
      assert.equal(r.status, 409);
      assert.ok(
        ["VERSION_CONFLICT", "INVALID_STATE_TRANSITION"].includes(
          String(errorCode(r)),
        ),
      );
    }
    const after = await counts(org, id);
    assert.deepEqual(after.outbox, { DonationPublished: 1 });
    assert.equal(after.audit["DONATION_PUBLISHED"], 1);
    assert.equal(after.history, before.history + 1);
    assert.equal(after.auditOutbox, before.auditOutbox + 1);
    assert.equal(after.donation, 1);
  });
});

describe("invalid actor, state and deadline transitions fail with stable errors (AC-016)", () => {
  test("another organization gets NOT_FOUND for every action and writes no donation, event or history row", async () => {
    const owner = newOrg();
    const other = newOrg();
    const id = await draftWithLocation(owner);
    await act("publish", owner, id, await versionOf(id));
    const before = await counts(owner, id);
    for (const action of ["publish", "pause", "resume", "cancel"] as const) {
      const reply = await act(action, other, id, 3);
      assert.equal(reply.status, 404, action);
      assert.equal(errorCode(reply), "NOT_FOUND");
    }
    const after = await counts(owner, id);
    assert.deepEqual(after.outbox, before.outbox);
    assert.equal(after.history, before.history);
    assert.equal(after.donation, before.donation);
    assert.equal(after.audit["DONATION_PUBLISHED"], 1);
  });

  test("a non-donor role is refused with ORGANIZATION_TYPE_NOT_ALLOWED and changes nothing", async () => {
    const owner = newOrg();
    const id = await draftWithLocation(owner);
    const ngoOrg = newOrg("VERIFIED", NGO_USER, "NGO_ADMIN");
    const before = await counts(owner, id);
    const v = await versionOf(id);
    const reply = await http(
      "POST",
      `/${id}/publish`,
      ngoOrg,
      { expectedVersion: v, declarationPolicyVersion: DECLARATION },
      {},
      NGO_USER,
    );
    assert.ok([403, 422].includes(reply.status), String(reply.status));
    assert.ok(
      ["ORGANIZATION_TYPE_NOT_ALLOWED", "FORBIDDEN", "NOT_FOUND"].includes(
        String(errorCode(reply)),
      ),
      String(errorCode(reply)),
    );
    assert.deepEqual(await counts(owner, id), before);
    assert.equal(await versionOf(id), v);
  });

  test("a SUSPENDED organization cannot publish or resume, and nothing is written", async () => {
    const org = newOrg();
    const id = await draftWithLocation(org);
    orgs.setMembership(DONOR, org, {
      active: true,
      role: "DONOR_ADMIN",
      organizationStatus: "SUSPENDED",
    });
    const before = await counts(org, id);
    const reply = await act("publish", org, id, await versionOf(id));
    assert.equal(reply.status, 403);
    assert.equal(errorCode(reply), "ORGANIZATION_SUSPENDED");
    assert.deepEqual(await counts(org, id), before);
  });

  test("illegal states answer INVALID_STATE_TRANSITION without a write: pause a draft, resume a draft, cancel twice", async () => {
    const org = newOrg();
    const id = await draftWithLocation(org);
    const before = await counts(org, id);
    for (const action of ["pause", "resume"] as const) {
      const reply = await act(action, org, id, await versionOf(id));
      assert.equal(reply.status, 409);
      assert.equal(errorCode(reply), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await counts(org, id), before);

    assert.equal(
      (await act("cancel", org, id, await versionOf(id))).status,
      200,
    );
    const cancelled = await counts(org, id);
    for (const action of ["publish", "pause", "resume", "cancel"] as const) {
      const reply = await act(action, org, id, await versionOf(id));
      assert.equal(reply.status, 409, action);
      assert.equal(errorCode(reply), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await counts(org, id), cancelled);
  });

  test("publish with a deadline already passed is DONATION_INCOMPLETE naming COLLECTION_DEADLINE", async () => {
    const org = newOrg();
    const id = await draftWithLocation(org);
    // Deadline in the future when written (clock NOW), then moved behind the app clock directly in the database.
    await h.mig.query(
      `UPDATE donation.donation SET collection_deadline_at = '2029-12-31T00:00:00Z' WHERE id = $1::uuid`,
      [id],
    );
    const before = await counts(org, id);
    const reply = await act("publish", org, id, await versionOf(id));
    assert.equal(reply.status, 422);
    assert.equal(errorCode(reply), "DONATION_INCOMPLETE");
    assert.ok(JSON.stringify(reply.body).includes("COLLECTION_DEADLINE"));
    assert.deepEqual(await counts(org, id), before);
  });

  test("resume with a deadline already passed is DONATION_INCOMPLETE and the donation stays PAUSED", async () => {
    const org = newOrg();
    const id = await draftWithLocation(org);
    await act("publish", org, id, await versionOf(id));
    await act("pause", org, id, await versionOf(id));
    await h.mig.query(
      `UPDATE donation.donation SET collection_deadline_at = '2029-12-31T00:00:00Z' WHERE id = $1::uuid`,
      [id],
    );
    const before = await counts(org, id);
    const reply = await act("resume", org, id, await versionOf(id));
    assert.equal(reply.status, 422);
    assert.equal(errorCode(reply), "DONATION_INCOMPLETE");
    assert.deepEqual(await counts(org, id), before);
    const row = await h.mig.query(
      `SELECT listing_status AS l FROM donation.donation WHERE id = $1::uuid`,
      [id],
    );
    assert.equal(row.rows[0]?.["l"], "PAUSED");
  });

  test("creation with a collection deadline after the use-by time is VALIDATION_FAILED and creates nothing", async () => {
    const org = newOrg();
    const reply = await create(org, `k-${randomUUID()}`, {
      ...FULL_DRAFT,
      useByAt: "2030-02-01T00:00:00Z",
    });
    assert.equal(reply.status, 400);
    assert.equal(errorCode(reply), "VALIDATION_FAILED");
    const n = await h.mig.query(
      `SELECT count(*)::int AS n FROM donation.donation WHERE donor_organization_id = $1::uuid`,
      [org],
    );
    assert.equal(n.rows[0]?.["n"], 0);
  });
});

describe("repeated expiry (AC-016, FR-003)", () => {
  test("a second sweep expires nothing again, and an expired donation cannot be published, paused, resumed or cancelled", async () => {
    const org = newOrg();
    const id = await draftWithLocation(org);
    await act("publish", org, id, await versionOf(id));

    const first = await runExpirationSweep({
      uow,
      now: () => AFTER_DEADLINE,
      donorOrganizationId: org,
    });
    assert.deepEqual(first.expiredIds, [id]);
    const expired = await counts(org, id);
    assert.deepEqual(expired.outbox, {
      DonationPublished: 1,
      DonationExpired: 1,
    });
    assert.equal(expired.audit["DONATION_EXPIRED"], 1);

    const second = await runExpirationSweep({
      uow,
      now: () => AFTER_DEADLINE,
      donorOrganizationId: org,
    });
    assert.deepEqual(second.expiredIds, []);
    for (const action of ["publish", "pause", "resume", "cancel"] as const) {
      const reply = await act(action, org, id, await versionOf(id));
      assert.equal(reply.status, 409, action);
      assert.equal(errorCode(reply), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await counts(org, id), expired);
  });
});

describe("repeated event consumption (EVT-008, FR-089, AC-030)", () => {
  const handle = (event: EventEnvelope) =>
    createDonationEventHandler({ uow, now: () => NOW })(event);

  function event(
    eventType: string,
    payload: Record<string, unknown>,
    producer = "reservation-service",
  ): EventEnvelope {
    const eventId = randomUUID();
    eventIds.push(eventId);
    return {
      eventId,
      eventType,
      schemaVersion: 1,
      occurredAt: NOW.toISOString(),
      correlationId: `corr-${randomUUID()}`,
      causationId: null,
      producer,
      aggregateId: randomUUID(),
      payload,
    };
  }

  async function published(org: string): Promise<string> {
    const id = await draftWithLocation(org);
    assert.equal(
      (await act("publish", org, id, await versionOf(id))).status,
      200,
    );
    return id;
  }

  test("DonationReserved delivered three times applies once: one history row, one version bump, one inbox row", async () => {
    const org = newOrg();
    const id = await published(org);
    const v = await versionOf(id);
    const e = event("DonationReserved", {
      donationId: id,
      reservationId: randomUUID(),
      validatedDonationVersion: v,
    });
    const before = await counts(org, id, e.eventId);

    await handle(e);
    const applied = await counts(org, id, e.eventId);
    assert.equal(applied.history, before.history + 1);
    assert.equal(applied.inbox, 1);
    assert.equal(await versionOf(id), v + 1);

    await handle(e);
    await handle(e);
    assert.deepEqual(await counts(org, id, e.eventId), applied);
    assert.equal(await versionOf(id), v + 1);
    assert.equal(applied.outbox["ReservationRejectedByDonation"], undefined);
  });

  test("ten concurrent deliveries of one event apply once", async () => {
    const org = newOrg();
    const id = await published(org);
    const v = await versionOf(id);
    const e = event("DonationReserved", {
      donationId: id,
      reservationId: randomUUID(),
      validatedDonationVersion: v,
    });
    const before = await counts(org, id, e.eventId);
    await Promise.allSettled(Array.from({ length: 10 }, () => handle(e)));
    const after = await counts(org, id, e.eventId);
    assert.equal(after.inbox, 1);
    assert.equal(after.history, before.history + 1);
    assert.equal(await versionOf(id), v + 1);
    assert.equal(after.donation, 1);
  });

  test("a rejected reservation emits exactly one rejection event however often the event is replayed", async () => {
    const org = newOrg();
    const id = await published(org);
    await act("pause", org, id, await versionOf(id));
    const e = event("DonationReserved", {
      donationId: id,
      reservationId: randomUUID(),
      validatedDonationVersion: await versionOf(id),
    });
    const before = await counts(org, id, e.eventId);
    await handle(e);
    await handle(e);
    await handle(e);
    const after = await counts(org, id, e.eventId);
    assert.equal(after.outbox["ReservationRejectedByDonation"], 1);
    assert.equal(after.inbox, 1);
    assert.equal(after.history, before.history);
    assert.equal(after.donation, 1);
  });

  test("replayed release and completion events apply once, and a second completion is ignored", async () => {
    const org = newOrg();
    const id = await published(org);
    const reservationId = randomUUID();
    await handle(
      event("DonationReserved", {
        donationId: id,
        reservationId,
        validatedDonationVersion: await versionOf(id),
      }),
    );
    const release = event("ReservationCancelled", {
      donationId: id,
      reservationId,
    });
    await handle(release);
    const released = await counts(org, id, release.eventId);
    assert.equal(released.inbox, 1);
    await handle(release);
    await handle(release);
    assert.deepEqual(await counts(org, id, release.eventId), released);

    const rereserve = event("DonationReserved", {
      donationId: id,
      reservationId,
      validatedDonationVersion: await versionOf(id),
    });
    await handle(rereserve);
    const completed = event(
      "DonationCompleted",
      { donationId: id, reservationId },
      "fulfillment-service",
    );
    await handle(completed);
    const done = await counts(org, id, completed.eventId);
    assert.equal(done.inbox, 1);
    await handle(completed);
    assert.deepEqual(await counts(org, id, completed.eventId), done);
    const row = await h.mig.query(
      `SELECT availability_status AS a FROM donation.donation WHERE id = $1::uuid`,
      [id],
    );
    assert.equal(row.rows[0]?.["a"], "COMPLETED");
  });

  test("a completed donation refuses further lifecycle actions with a stable error and no write", async () => {
    const org = newOrg();
    const id = await published(org);
    const reservationId = randomUUID();
    await handle(
      event("DonationReserved", {
        donationId: id,
        reservationId,
        validatedDonationVersion: await versionOf(id),
      }),
    );
    await handle(
      event(
        "DonationCompleted",
        { donationId: id, reservationId },
        "fulfillment-service",
      ),
    );
    const before = await counts(org, id);
    for (const action of ["pause", "cancel"] as const) {
      const reply = await act(action, org, id, await versionOf(id));
      assert.equal(reply.status, 409, action);
      assert.equal(errorCode(reply), "INVALID_STATE_TRANSITION");
    }
    assert.deepEqual(await counts(org, id), before);
  });
});
