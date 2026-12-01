// PL-004 task 9.1: publish, pause, resume and cancel against the local Compose PostgreSQL (real roles).
// Validates: FR-060 to FR-067, PRV-003, AC-007, AC-008, AC-016, AC-017.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { AppError } from "@pantryloop/backend-common";
import { cancelDonation } from "../src/modules/donation/application/cancel-donation.ts";
import type { CreateDonationActor } from "../src/modules/donation/application/create-donation.ts";
import { pauseDonation } from "../src/modules/donation/application/pause-donation.ts";
import { publishDonation } from "../src/modules/donation/application/publish-donation.ts";
import { resumeDonation } from "../src/modules/donation/application/resume-donation.ts";
import { createTenantScope } from "../src/modules/donation/domain/tenant-scope.ts";
import type { DonationPolicyConfig } from "../src/modules/donation/infrastructure/policy/policy-config.ts";
import {
  parseCancelDonationBody,
  parsePublishDonationBody,
} from "../src/modules/donation/presentation/schemas/donation.schema.ts";
import { createHarness, type Harness } from "./integration/runtime.ts";

const USER = "00000000-0000-4000-8000-0000000000e1";
const NOW = new Date("2030-01-01T00:00:00Z");
const DECLARATION = "decl-test-1";
const policy: DonationPolicyConfig = {
  categoryCatalog: new Set(["COOKED"]),
  declarationPolicyVersion: DECLARATION,
};

let h: Harness;
const donationIds: string[] = [];

before(async () => {
  h = await createHarness();
});

after(async () => {
  if (h === undefined) return;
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
  await h.cleanup();
});

function actorFor(
  org: string,
  organizationStatus = "VERIFIED",
  role = "DONOR_ADMIN",
): CreateDonationActor {
  return {
    scope: createTenantScope({ organizationId: org, userId: USER }),
    role: role as CreateDonationActor["role"],
    organizationStatus:
      organizationStatus as CreateDonationActor["organizationStatus"],
  };
}

interface SeedOptions {
  listing?: "DRAFT" | "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED";
  availability?: "AVAILABLE" | "RESERVED" | "COMPLETED";
  withLocation?: boolean;
  category?: string | null;
  publishedAt?: string | null;
  deadline?: string;
  originalQuantity?: boolean;
}

async function seed(org: string, o: SeedOptions = {}): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  const original = o.originalQuantity === true;
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, published_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, 1, 'Dal', $5, 12.5, 'kg', $6, $7, $8, $9, $10, now())`,
    [
      id,
      org,
      o.listing ?? "DRAFT",
      o.availability ?? "AVAILABLE",
      o.category === undefined ? "COOKED" : o.category,
      original ? 12.5 : null,
      original ? "kg" : null,
      o.deadline ?? "2030-03-01T00:00:00Z",
      o.publishedAt ?? null,
      USER,
    ],
  );
  if (o.withLocation !== false) {
    await h.mig.query(
      `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng)
       VALUES ($1::uuid, 'Synthetic Address 1', 23.02, 72.57)`,
      [id],
    );
    await h.mig.query(
      `INSERT INTO donation.donation_location_public (donation_id, approx_lat, approx_lng)
       VALUES ($1::uuid, 23.0, 72.5)`,
      [id],
    );
  }
  if ((o.listing ?? "DRAFT") !== "DRAFT") {
    await h.mig.query(
      `INSERT INTO donation.donor_declaration (donation_id, user_id, declaration_policy_version, donation_version)
       VALUES ($1::uuid, $2, $3, 1)`,
      [id, USER, DECLARATION],
    );
  }
  return id;
}

const one = async (sql: string, params: unknown[]) =>
  ((await h.mig.query(sql, params)).rows as Record<string, unknown>[])[0];
const count = async (sql: string, params: unknown[]): Promise<number> =>
  Number((await one(sql, params))?.["n"]);
const events = async (id: string, type: string): Promise<number> =>
  count(
    `SELECT count(*) AS n FROM donation.outbox WHERE event_type = $2 AND payload->>'aggregateId' = $1`,
    [id, type],
  );
const listing = async (id: string): Promise<unknown> =>
  (
    await one(
      `SELECT listing_status FROM donation.donation WHERE id = $1::uuid`,
      [id],
    )
  )?.["listing_status"];

async function code(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AppError) {
      return error.code;
    }
    throw error;
  }
  return "OK";
}

async function details(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AppError) return error.details;
  }
  return undefined;
}

const publish = (
  org: string,
  id: string,
  input: { expectedVersion: number; declarationPolicyVersion?: string },
  p: DonationPolicyConfig = policy,
  status = "VERIFIED",
) =>
  publishDonation(
    { uow: h.uow, policy: p, now: () => NOW },
    { actor: actorFor(org, status), donationId: id, input },
  );

describe("publish (FR-060, FR-061, FR-062, PRV-003, AC-007, AC-008, AC-009)", () => {
  test("publishes a complete draft: history, original quantity, declaration, audit and one DonationPublished", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    const result = await publish(org, id, {
      expectedVersion: 1,
      declarationPolicyVersion: DECLARATION,
    });
    assert.equal(result.status, 200);
    assert.equal(await listing(id), "PUBLISHED");
    const row = await one(
      `SELECT aggregate_version, original_quantity::text AS oq, original_unit_code, published_at
         FROM donation.donation WHERE id = $1::uuid`,
      [id],
    );
    assert.equal(row?.["aggregate_version"], 2);
    assert.equal(row?.["oq"], "12.500");
    assert.equal(row?.["original_unit_code"], "kg");
    assert.notEqual(row?.["published_at"], null);
    assert.equal(
      await count(
        `SELECT count(*) AS n FROM donation.donation_quantity_history WHERE donation_id = $1::uuid AND kind = 'ORIGINAL_DECLARED'`,
        [id],
      ),
      1,
    );
    const declaration = await one(
      `SELECT declaration_policy_version AS v, donation_version AS dv FROM donation.donor_declaration WHERE donation_id = $1::uuid`,
      [id],
    );
    assert.deepEqual(
      { v: declaration?.["v"], dv: declaration?.["dv"] },
      { v: DECLARATION, dv: 2 },
    );
    assert.equal(
      await count(
        `SELECT count(*) AS n FROM donation.donation_status_history WHERE donation_id = $1::uuid
           AND from_listing_status = 'DRAFT' AND to_listing_status = 'PUBLISHED'`,
        [id],
      ),
      1,
    );
    assert.equal(
      await count(
        `SELECT count(*) AS n FROM donation.audit_event WHERE resource = $1 AND action = 'DONATION_PUBLISHED'`,
        [`donation:${id}`],
      ),
      1,
    );
    assert.equal(await events(id, "DonationPublished"), 1);
    const event = await one(
      `SELECT payload->'payload' AS p FROM donation.outbox WHERE event_type = 'DonationPublished' AND payload->>'aggregateId' = $1`,
      [id],
    );
    assert.deepEqual(event?.["p"], {
      donationId: id,
      donorOrganizationId: org,
      aggregateVersion: 2,
      categoryCode: "COOKED",
      originalQuantity: "12.5",
      originalUnitCode: "kg",
      collectionDeadlineAt: "2030-03-01T00:00:00.000Z",
    });
  });

  test("an unset declaration policy version fails closed with no write (OD-05)", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    const unset: DonationPolicyConfig = {
      categoryCatalog: new Set(["COOKED"]),
    };
    assert.equal(
      await code(
        publish(
          org,
          id,
          { expectedVersion: 1, declarationPolicyVersion: DECLARATION },
          unset,
        ),
      ),
      "POLICY_NOT_CONFIGURED",
    );
    assert.equal(await listing(id), "DRAFT");
    assert.equal(await events(id, "DonationPublished"), 0);
  });

  test("an unset category catalog returns POLICY_NOT_CONFIGURED, not DONATION_INCOMPLETE, with no write (FR-022)", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    const noCatalog: DonationPolicyConfig = {
      declarationPolicyVersion: DECLARATION,
    };
    assert.equal(
      await code(
        publish(
          org,
          id,
          { expectedVersion: 1, declarationPolicyVersion: DECLARATION },
          noCatalog,
        ),
      ),
      "POLICY_NOT_CONFIGURED",
    );
    assert.equal(await listing(id), "DRAFT");
    assert.equal(await events(id, "DonationPublished"), 0);
  });

  test("an incomplete draft returns DONATION_INCOMPLETE naming field codes only and stays DRAFT", async () => {
    const org = h.newOrganization();
    const id = await seed(org, { withLocation: false, category: null });
    const input = { expectedVersion: 1 };
    assert.equal(await code(publish(org, id, input)), "DONATION_INCOMPLETE");
    assert.deepEqual(await details(publish(org, id, input)), {
      missingFields: ["CATEGORY", "PICKUP_LOCATION", "DONOR_CONFIRMATION"],
    });
    assert.equal(await listing(id), "DRAFT");
    assert.equal(
      await count(
        `SELECT count(*) AS n FROM donation.donor_declaration WHERE donation_id = $1::uuid`,
        [id],
      ),
      0,
    );
  });

  test("a mismatching declaration version, stale version and non-verified organizations are rejected", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    assert.equal(
      await code(
        publish(org, id, {
          expectedVersion: 1,
          declarationPolicyVersion: "old",
        }),
      ),
      "VALIDATION_FAILED",
    );
    assert.equal(
      await code(
        publish(org, id, {
          expectedVersion: 7,
          declarationPolicyVersion: DECLARATION,
        }),
      ),
      "VERSION_CONFLICT",
    );
    const ok = { expectedVersion: 1, declarationPolicyVersion: DECLARATION };
    assert.equal(
      await code(publish(org, id, ok, policy, "SUSPENDED")),
      "ORGANIZATION_SUSPENDED",
    );
    assert.equal(
      await code(publish(org, id, ok, policy, "PENDING")),
      "ORGANIZATION_NOT_VERIFIED",
    );
    assert.equal(await listing(id), "DRAFT");
  });

  test("a second publish fails with INVALID_STATE_TRANSITION and emits no second event", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    const input = { expectedVersion: 1, declarationPolicyVersion: DECLARATION };
    await publish(org, id, input);
    assert.equal(
      await code(publish(org, id, { ...input, expectedVersion: 2 })),
      "INVALID_STATE_TRANSITION",
    );
    assert.equal(await events(id, "DonationPublished"), 1);
  });

  test("another organization cannot publish the donation (NOT_FOUND)", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    assert.equal(
      await code(
        publish(h.newOrganization(), id, {
          expectedVersion: 1,
          declarationPolicyVersion: DECLARATION,
        }),
      ),
      "NOT_FOUND",
    );
    assert.equal(await listing(id), "DRAFT");
  });
});

describe("pause and resume (FR-064, FR-065, AC-016)", () => {
  const pause = (org: string, id: string, expectedVersion: number) =>
    pauseDonation(
      { uow: h.uow, now: () => NOW },
      { actor: actorFor(org), donationId: id, input: { expectedVersion } },
    );
  const resume = (
    org: string,
    id: string,
    expectedVersion: number,
    status = "VERIFIED",
    p = policy,
  ) =>
    resumeDonation(
      { uow: h.uow, policy: p, now: () => NOW },
      {
        actor: actorFor(org, status),
        donationId: id,
        input: { expectedVersion },
      },
    );

  test("pause emits DonationPaused with pause kind DONOR, resume emits DonationUpdated", async () => {
    const org = h.newOrganization();
    const id = await seed(org, {
      listing: "PUBLISHED",
      publishedAt: "2029-12-31T00:00:00Z",
    });
    await pause(org, id, 1);
    assert.equal(await listing(id), "PAUSED");
    const paused = await one(
      `SELECT payload->'payload' AS p FROM donation.outbox WHERE event_type = 'DonationPaused' AND payload->>'aggregateId' = $1`,
      [id],
    );
    assert.deepEqual(paused?.["p"], {
      donationId: id,
      aggregateVersion: 2,
      pauseKind: "DONOR",
      reservable: false,
    });
    await resume(org, id, 2);
    assert.equal(await listing(id), "PUBLISHED");
    const updated = await one(
      `SELECT payload->'payload' AS p FROM donation.outbox WHERE event_type = 'DonationUpdated' AND payload->>'aggregateId' = $1`,
      [id],
    );
    assert.deepEqual(updated?.["p"], {
      donationId: id,
      aggregateVersion: 3,
      reservable: true,
      changedFieldCodes: ["listingStatus"],
    });
    assert.equal(await events(id, "DonationPaused"), 1);
  });

  test("pause is refused for DRAFT, RESERVED and already PAUSED donations", async () => {
    const org = h.newOrganization();
    const draft = await seed(org);
    const reserved = await seed(org, {
      listing: "PUBLISHED",
      availability: "RESERVED",
    });
    const paused = await seed(org, { listing: "PAUSED" });
    for (const id of [draft, reserved, paused]) {
      assert.equal(await code(pause(org, id, 1)), "INVALID_STATE_TRANSITION");
      assert.equal(await events(id, "DonationPaused"), 0);
    }
  });

  test("resume is refused unless PAUSED, with an active hold, or when the donation is no longer complete", async () => {
    const org = h.newOrganization();
    const published = await seed(org, { listing: "PUBLISHED" });
    assert.equal(
      await code(resume(org, published, 1)),
      "INVALID_STATE_TRANSITION",
    );

    const held = await seed(org, { listing: "PAUSED" });
    await h.mig.query(
      `INSERT INTO donation.donation_hold (donation_id, kind) VALUES ($1::uuid, 'ADMIN_MODERATION')`,
      [held],
    );
    assert.equal(await code(resume(org, held, 1)), "INVALID_STATE_TRANSITION");

    const expired = await seed(org, {
      listing: "PAUSED",
      deadline: "2029-12-01T00:00:00Z",
    });
    assert.equal(await code(resume(org, expired, 1)), "DONATION_INCOMPLETE");

    const ok = await seed(org, { listing: "PAUSED" });
    assert.equal(
      await code(resume(org, ok, 1, "SUSPENDED")),
      "ORGANIZATION_SUSPENDED",
    );
    assert.equal(
      await code(resume(org, ok, 1, "PENDING")),
      "ORGANIZATION_NOT_VERIFIED",
    );
    assert.equal(await listing(ok), "PAUSED");
  });
});

describe("cancel (FR-066, AC-016, AC-017)", () => {
  const cancel = (org: string, id: string, status = "VERIFIED") =>
    cancelDonation(
      { uow: h.uow, now: () => NOW },
      {
        actor: actorFor(org, status),
        donationId: id,
        input: { expectedVersion: 1, reasonCode: "DONOR_REQUEST" },
      },
    );

  test("a never-published draft is cancelled with no DonationCancelled event", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    const result = await cancel(org, id);
    assert.equal(result.eventEmitted, false);
    assert.equal(await listing(id), "CANCELLED");
    assert.equal(await events(id, "DonationCancelled"), 0);
    const row = await one(
      `SELECT cancel_reason_code AS r FROM donation.donation WHERE id = $1::uuid`,
      [id],
    );
    assert.equal(row?.["r"], "DONOR_REQUEST");
    assert.equal(
      await count(
        `SELECT count(*) AS n FROM donation.donation_status_history WHERE donation_id = $1::uuid AND reason_code = 'DONOR_REQUEST'`,
        [id],
      ),
      1,
    );
  });

  test("a published, a paused-after-publish and a suspended-organization cancel each emit exactly one event", async () => {
    const org = h.newOrganization();
    const published = await seed(org, {
      listing: "PUBLISHED",
      publishedAt: "2029-12-31T00:00:00Z",
    });
    const paused = await seed(org, {
      listing: "PAUSED",
      publishedAt: "2029-12-31T00:00:00Z",
    });
    await cancel(org, published);
    await cancel(org, paused, "SUSPENDED");
    for (const id of [published, paused]) {
      assert.equal(await listing(id), "CANCELLED");
      assert.equal(await events(id, "DonationCancelled"), 1);
    }
  });

  test("terminal and COMPLETED donations cannot be cancelled", async () => {
    const org = h.newOrganization();
    for (const o of [
      { listing: "CANCELLED" as const },
      { listing: "EXPIRED" as const },
      { listing: "PUBLISHED" as const, availability: "COMPLETED" as const },
    ]) {
      const id = await seed(org, o);
      assert.equal(await code(cancel(org, id)), "INVALID_STATE_TRANSITION");
      assert.equal(await events(id, "DonationCancelled"), 0);
    }
  });

  test("a non-donor role is rejected", async () => {
    const org = h.newOrganization();
    const id = await seed(org);
    await assert.rejects(
      cancelDonation(
        { uow: h.uow, now: () => NOW },
        {
          actor: actorFor(org, "VERIFIED", "NGO_ADMIN"),
          donationId: id,
          input: { expectedVersion: 1, reasonCode: "X" },
        },
      ),
      (error: unknown) =>
        error instanceof AppError &&
        error.code === "ORGANIZATION_TYPE_NOT_ALLOWED",
    );
  });
});

describe("request schemas", () => {
  test("unknown keys and a malformed reason code are rejected", () => {
    assert.throws(() =>
      parsePublishDonationBody({
        expectedVersion: 1,
        listingStatus: "PUBLISHED",
      }),
    );
    assert.throws(() =>
      parseCancelDonationBody({ expectedVersion: 1, reasonCode: "bad code" }),
    );
    assert.deepEqual(
      parseCancelDonationBody({
        expectedVersion: 2,
        reasonCode: "DONOR_REQUEST",
      }),
      {
        expectedVersion: 2,
        reasonCode: "DONOR_REQUEST",
      },
    );
  });
});
