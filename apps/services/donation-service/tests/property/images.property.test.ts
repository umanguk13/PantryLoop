// PL-004 task 11.3: property tests for image handling, through the real donations router, the real UnitOfWork,
// real sharp, InMemoryImageStorage and the local Compose PostgreSQL. DB-backed, so numRuns stays modest.
//
// Property 16: Image validation rejects before any byte is stored.
// Property 17: Image metadata stripping is total.
// Property 18: Image access is granted exactly to the declared caller set.
//
// **Validates: Requirements FR-050, FR-053, FR-056**
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  userTokenMiddleware,
} from "@pantryloop/backend-common";
import express from "express";
import fc from "fast-check";
import sharp from "sharp";
import type { MembershipCheckResult } from "../../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../../src/modules/donation/infrastructure/policy/policy-config.ts";
import {
  SharpImageReEncoder,
  detectImageType,
} from "../../src/modules/donation/infrastructure/storage/image-re-encoder.ts";
import { InMemoryImageStorage } from "../../src/modules/donation/infrastructure/storage/in-memory-storage.ts";
import { accountStatusMiddleware } from "../../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "../integration/runtime.ts";

const DONOR = "00000000-0000-4000-8000-0000000002a1";
const OTHER_DONOR = "00000000-0000-4000-8000-0000000002a2";
const NGO = "00000000-0000-4000-8000-0000000002a3";
const NGO_PENDING = "00000000-0000-4000-8000-0000000002a4";
const ADMIN = "00000000-0000-4000-8000-0000000002a5";
const STRANGER = "00000000-0000-4000-8000-0000000002a6";
const NOW = new Date("2030-01-01T00:00:00Z");
const TTL = 90;
const MAX_BYTES = 20_000;
const NUM_RUNS = 25;

const baseline: DonationPolicyConfig = {
  imageAllowedContentTypes: ["image/jpeg", "image/png"],
  imageMaxBytes: MAX_BYTES,
  imageMaxCountPerDonation: 100,
  imageSignedUrlTtlSeconds: TTL,
};

let h: Harness;
let auth: TestAuthProvider;
let server: ReturnType<ReturnType<typeof express>["listen"]>;
let baseUrl: string;
let donorOrg: string;
let otherOrg: string;
let ngoOrg: string;
let pendingNgoOrg: string;
const orgs = new StubOrganizationContextClient();
const storage = new InMemoryImageStorage();
const donationIds: string[] = [];
/** Mutable on purpose: properties reconfigure the image policy between runs. */
const policy: Record<string, unknown> = {};
function resetPolicy(overrides: Record<string, unknown> = {}): void {
  for (const key of Object.keys(policy)) delete policy[key];
  Object.assign(policy, baseline, overrides);
  for (const [key, value] of Object.entries(policy)) {
    if (value === undefined) delete policy[key];
  }
}

const asMembership = (
  role: string,
  organizationStatus: "VERIFIED" | "PENDING",
): MembershipCheckResult =>
  ({
    active: true,
    role,
    organizationStatus,
  }) as unknown as MembershipCheckResult;

before(async () => {
  h = await createHarness();
  auth = await TestAuthProvider.create();
  donorOrg = h.newOrganization();
  otherOrg = h.newOrganization();
  ngoOrg = randomUUID();
  pendingNgoOrg = randomUUID();
  orgs.setMembership(DONOR, donorOrg, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  orgs.setMembership(OTHER_DONOR, otherOrg, {
    active: true,
    role: "DONOR_ADMIN",
    organizationStatus: "VERIFIED",
  });
  orgs.setMembership(NGO, ngoOrg, asMembership("NGO_ADMIN", "VERIFIED"));
  orgs.setMembership(
    NGO_PENDING,
    pendingNgoOrg,
    asMembership("NGO_ADMIN", "PENDING"),
  );
  resetPolicy();
  const userAuth = [
    userTokenMiddleware(auth),
    accountStatusMiddleware({
      getAccountContext: (userId: string) =>
        Promise.resolve({
          accountStatus: "ACTIVE",
          platformRoles: userId === ADMIN ? ["PLATFORM_ADMIN"] : [],
        }),
    }),
  ];
  const tenant = tenantScopeMiddleware({
    organizationContext: orgs,
    audit: { recordDenied: () => Promise.resolve() },
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    "/api/v1/donations",
    createDonationsRouter({
      uow: h.uow,
      policy: policy as DonationPolicyConfig,
      now: () => NOW,
      storage,
      reEncoder: new SharpImageReEncoder(),
      authChain: [...userAuth, tenant],
      userAuthChain: userAuth,
      tenantScopeChain: [tenant],
    }),
  );
  app.use(
    errorHandler(
      createLogger({ service: "donation-service-test", level: "silent" }),
    ),
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

after(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (h === undefined) return;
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
  } finally {
    await h.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------- helpers

async function seed(listing: "DRAFT" | "PUBLISHED" = "DRAFT"): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, 'AVAILABLE', 1, 'Dal', 'COOKED', 10, 'kg', 10, 'kg', $4, $5, now())`,
    [id, donorOrg, listing, "2030-03-01T00:00:00Z", DONOR],
  );
  return id;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function send(
  method: "GET" | "POST",
  path: string,
  options: { user?: string; org?: string | null; form?: FormData } = {},
): Promise<Reply> {
  const user = options.user ?? DONOR;
  const org =
    options.org === undefined
      ? user === DONOR
        ? donorOrg
        : undefined
      : (options.org ?? undefined);
  const response = await fetch(`${baseUrl}/api/v1/donations${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await auth.issueToken({ sub: user })}`,
      ...(org === undefined ? {} : { "x-active-organization-id": org }),
    },
    ...(options.form === undefined ? {} : { body: options.form }),
  });
  return {
    status: response.status,
    body: (await response.json().catch(() => ({}))) as Record<string, unknown>,
    cacheControl: response.headers.get("cache-control"),
  };
}

function upload(
  donationId: string,
  bytes: Buffer,
  type: string,
): Promise<Reply> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type }), "photo");
  return send("POST", `/${donationId}/images`, { form });
}

const code = (reply: Reply): unknown =>
  (reply.body["error"] as Record<string, unknown> | undefined)?.["code"];

async function imageRows(donationId: string): Promise<number> {
  const result = await h.mig.query(
    `SELECT count(*)::int AS n FROM donation.donation_image WHERE donation_id = $1::uuid`,
    [donationId],
  );
  return Number(result.rows[0]?.["n"]);
}

async function versionOf(donationId: string): Promise<number> {
  const result = await h.mig.query(
    `SELECT aggregate_version FROM donation.donation WHERE id = $1::uuid`,
    [donationId],
  );
  return Number(result.rows[0]?.["aggregate_version"]);
}

const rgb = fc.record({
  r: fc.integer({ min: 0, max: 255 }),
  g: fc.integer({ min: 0, max: 255 }),
  b: fc.integer({ min: 0, max: 255 }),
});

async function plainImage(
  format: "jpeg" | "png",
  size: number,
  background: { r: number; g: number; b: number },
): Promise<Buffer> {
  const base = sharp({
    create: { width: size, height: size, channels: 3, background },
  });
  return format === "jpeg" ? base.jpeg().toBuffer() : base.png().toBuffer();
}

// ---------------------------------------------------------------------------------------------- Property 16

describe("Property 16: Image validation rejects before any byte is stored", () => {
  type Invalid =
    | {
        kind: "disallowed-type";
        type: "image/gif" | "image/webp" | "text/plain" | "application/pdf";
        bytes: Buffer;
      }
    | {
        kind: "mismatch";
        declared: "image/jpeg" | "image/png";
        actual: "jpeg" | "png";
        size: number;
      }
    | { kind: "oversize"; type: "image/jpeg" | "image/png"; extra: number }
    | { kind: "garbage"; type: "image/jpeg" | "image/png"; bytes: Buffer };

  const invalid: fc.Arbitrary<Invalid> = fc.oneof(
    fc.record({
      kind: fc.constant("disallowed-type" as const),
      type: fc.constantFrom(
        "image/gif" as const,
        "image/webp" as const,
        "text/plain" as const,
        "application/pdf" as const,
      ),
      bytes: fc
        .uint8Array({ minLength: 1, maxLength: 200 })
        .map((a) => Buffer.from(a)),
    }),
    fc
      .record({
        kind: fc.constant("mismatch" as const),
        declared: fc.constantFrom("image/jpeg" as const, "image/png" as const),
        size: fc.integer({ min: 2, max: 24 }),
      })
      .map((r) => ({
        ...r,
        actual:
          r.declared === "image/jpeg" ? ("png" as const) : ("jpeg" as const),
      })),
    fc.record({
      kind: fc.constant("oversize" as const),
      type: fc.constantFrom("image/jpeg" as const, "image/png" as const),
      extra: fc.integer({ min: 1, max: 5_000 }),
    }),
    fc.record({
      kind: fc.constant("garbage" as const),
      type: fc.constantFrom("image/jpeg" as const, "image/png" as const),
      bytes: fc
        .uint8Array({ minLength: 0, maxLength: 300 })
        .map((a) => Buffer.from(a))
        // Random bytes with a valid signature and an undecodable body are covered by the dedicated case below.
        .filter((b) => detectImageType(b) === undefined),
    }),
  );

  test("any file violating type, signature, size or decodability is rejected and nothing is stored", async () => {
    await fc.assert(
      fc.asyncProperty(invalid, async (input) => {
        resetPolicy();
        const id = await seed();
        const objectsBefore = storage.size;
        let reply: Reply;
        if (input.kind === "disallowed-type") {
          reply = await upload(id, input.bytes, input.type);
        } else if (input.kind === "mismatch") {
          reply = await upload(
            id,
            await plainImage(input.actual, input.size, { r: 1, g: 2, b: 3 }),
            input.declared,
          );
        } else if (input.kind === "oversize") {
          reply = await upload(
            id,
            Buffer.concat([
              Buffer.from([0xff, 0xd8, 0xff]),
              Buffer.alloc(MAX_BYTES + input.extra),
            ]),
            "image/jpeg",
          );
        } else {
          reply = await upload(id, input.bytes, input.type);
        }
        if (input.kind === "oversize") {
          assert.equal(reply.status, 413);
          assert.equal(code(reply), "PAYLOAD_TOO_LARGE");
        } else {
          assert.equal(reply.status, 422);
          assert.equal(code(reply), "IMAGE_REJECTED");
        }
        assert.equal(storage.size, objectsBefore);
        assert.equal(await imageRows(id), 0);
        assert.equal(await versionOf(id), 1);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  test("a valid signature with an undecodable body is rejected and nothing is stored", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("image/jpeg" as const, "image/png" as const),
        fc.integer({ min: 0, max: 400 }),
        async (type, padding) => {
          resetPolicy();
          const id = await seed();
          const head =
            type === "image/jpeg"
              ? Buffer.from([0xff, 0xd8, 0xff])
              : Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
          const objectsBefore = storage.size;
          const reply = await upload(
            id,
            Buffer.concat([head, Buffer.alloc(padding)]),
            type,
          );
          assert.equal(reply.status, 422);
          assert.equal(code(reply), "IMAGE_REJECTED");
          assert.equal(storage.size, objectsBefore);
          assert.equal(await imageRows(id), 0);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  test("when any image policy value is unset every upload, even a valid one, is rejected with POLICY_NOT_CONFIGURED", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(
          [
            "imageAllowedContentTypes",
            "imageMaxBytes",
            "imageMaxCountPerDonation",
          ],
          { minLength: 1 },
        ),
        fc.constantFrom("jpeg" as const, "png" as const),
        async (unset, format) => {
          resetPolicy(Object.fromEntries(unset.map((key) => [key, undefined])));
          const id = await seed();
          const objectsBefore = storage.size;
          const reply = await upload(
            id,
            await plainImage(format, 8, { r: 9, g: 9, b: 9 }),
            `image/${format}`,
          );
          assert.equal(reply.status, 503);
          assert.equal(code(reply), "POLICY_NOT_CONFIGURED");
          assert.equal(storage.size, objectsBefore);
          assert.equal(await imageRows(id), 0);
          assert.equal(await versionOf(id), 1);
        },
      ),
      { numRuns: NUM_RUNS },
    );
    resetPolicy();
  });
});

// ---------------------------------------------------------------------------------------------- Property 17

describe("Property 17: Image metadata stripping is total", () => {
  const marker = fc
    .stringMatching(/^[A-Za-z0-9]{8,64}$/)
    .map((s) => `PLMARK${s}`);
  const ratio = (n: number, d: number): string => `${String(n)}/${String(d)}`;

  test("no EXIF, GPS or XMP metadata survives, whatever the original metadata contains", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("jpeg" as const, "png" as const),
        fc.integer({ min: 4, max: 48 }),
        rgb,
        marker,
        marker,
        fc.record({
          latDeg: fc.integer({ min: 0, max: 89 }),
          latMin: fc.integer({ min: 0, max: 59 }),
          lonDeg: fc.integer({ min: 0, max: 179 }),
          lonMin: fc.integer({ min: 0, max: 59 }),
          latRef: fc.constantFrom("N", "S"),
          lonRef: fc.constantFrom("E", "W"),
        }),
        fc.boolean(),
        async (format, size, background, make, software, gps, withGps) => {
          resetPolicy();
          const base = sharp({
            create: { width: size, height: size, channels: 3, background },
          }).withExif({
            IFD0: { Make: make, Software: software },
            ...(withGps
              ? {
                  IFD3: {
                    GPSLatitudeRef: gps.latRef,
                    GPSLatitude: `${ratio(gps.latDeg, 1)} ${ratio(gps.latMin, 1)} ${ratio(1, 1)}`,
                    GPSLongitudeRef: gps.lonRef,
                    GPSLongitude: `${ratio(gps.lonDeg, 1)} ${ratio(gps.lonMin, 1)} ${ratio(1, 1)}`,
                  },
                }
              : {}),
          });
          const original = await (format === "jpeg"
            ? base.jpeg().toBuffer()
            : base.png().toBuffer());
          // Premise: the generated input really carries the metadata.
          assert.ok((await sharp(original).metadata()).exif !== undefined);
          assert.ok(original.includes(Buffer.from(make)));

          const id = await seed();
          const reply = await upload(id, original, `image/${format}`);
          assert.equal(reply.status, 201);
          const row = await h.mig.query(
            `SELECT storage_key FROM donation.donation_image WHERE donation_id = $1::uuid`,
            [id],
          );
          const stored = storage.read(String(row.rows[0]?.["storage_key"]));
          assert.ok(stored !== undefined);
          const metadata = await sharp(stored.bytes).metadata();
          assert.equal(metadata.exif, undefined);
          assert.equal(metadata.xmp, undefined);
          assert.equal(metadata.width, size);
          for (const needle of [make, software, "Exif", "GPS"]) {
            assert.equal(
              stored.bytes.includes(Buffer.from(needle)),
              false,
              `stored bytes still contain ${needle}`,
            );
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

// ---------------------------------------------------------------------------------------------- Property 18

describe("Property 18: Image access is granted exactly to the declared caller set", () => {
  type Caller =
    | "owner"
    | "admin"
    | "verified-ngo"
    | "pending-ngo"
    | "other-donor"
    | "other-donor-with-owner-org"
    | "stranger";
  type Listing = "DRAFT" | "PUBLISHED" | "PAUSED" | "CANCELLED" | "EXPIRED";

  const callerOptions: Record<Caller, { user: string; org: string | null }> = {
    owner: { user: DONOR, org: "" },
    admin: { user: ADMIN, org: null },
    "verified-ngo": { user: NGO, org: "" },
    "pending-ngo": { user: NGO_PENDING, org: "" },
    "other-donor": { user: OTHER_DONOR, org: "" },
    "other-donor-with-owner-org": { user: OTHER_DONOR, org: "" },
    stranger: { user: STRANGER, org: "" },
  };

  function orgFor(caller: Caller): string | null {
    switch (caller) {
      case "owner":
      case "other-donor-with-owner-org":
      case "stranger":
        return donorOrg;
      case "verified-ngo":
        return ngoOrg;
      case "pending-ngo":
        return pendingNgoOrg;
      case "other-donor":
        return otherOrg;
      case "admin":
        return null;
    }
  }

  const expectedAllowed = (caller: Caller, listing: Listing): boolean =>
    caller === "owner" ||
    caller === "admin" ||
    (caller === "verified-ngo" && listing === "PUBLISHED");

  test("access succeeds with an expiring no-store URL iff the caller is in the declared set, otherwise NOT_FOUND", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Caller>(
          "owner",
          "admin",
          "verified-ngo",
          "pending-ngo",
          "other-donor",
          "other-donor-with-owner-org",
          "stranger",
        ),
        fc.constantFrom<Listing>(
          "DRAFT",
          "PUBLISHED",
          "PAUSED",
          "CANCELLED",
          "EXPIRED",
        ),
        fc.integer({ min: 1, max: 3600 }),
        async (caller, listing, ttl) => {
          resetPolicy({ imageSignedUrlTtlSeconds: ttl });
          const donationId = await seed("DRAFT");
          const up = await upload(
            donationId,
            await plainImage("png", 6, { r: 5, g: 5, b: 5 }),
            "image/png",
          );
          assert.equal(up.status, 201);
          if (listing !== "DRAFT") {
            await h.mig.query(
              `UPDATE donation.donation SET listing_status = $2 WHERE id = $1::uuid`,
              [donationId, listing],
            );
          }
          const reply = await send(
            "GET",
            `/${donationId}/images/${String(up.body["id"])}/access`,
            { user: callerOptions[caller].user, org: orgFor(caller) },
          );
          if (expectedAllowed(caller, listing)) {
            assert.equal(reply.status, 200);
            assert.equal(reply.cacheControl, "no-store");
            assert.equal(reply.body["expiresInSeconds"], ttl);
            assert.equal(typeof reply.body["url"], "string");
          } else {
            assert.equal(reply.status, 404);
            assert.equal(code(reply), "NOT_FOUND");
            assert.equal(reply.body["url"], undefined);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
    resetPolicy();
  });

  test("with the Signed_URL expiry unset, an allowed caller gets POLICY_NOT_CONFIGURED and every other caller NOT_FOUND", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Caller>(
          "owner",
          "admin",
          "verified-ngo",
          "pending-ngo",
          "other-donor",
          "other-donor-with-owner-org",
          "stranger",
        ),
        fc.constantFrom<Listing>("DRAFT", "PUBLISHED", "PAUSED"),
        async (caller, listing) => {
          resetPolicy();
          const donationId = await seed("DRAFT");
          const up = await upload(
            donationId,
            await plainImage("png", 6, { r: 5, g: 5, b: 5 }),
            "image/png",
          );
          assert.equal(up.status, 201);
          resetPolicy({ imageSignedUrlTtlSeconds: undefined });
          if (listing !== "DRAFT") {
            await h.mig.query(
              `UPDATE donation.donation SET listing_status = $2 WHERE id = $1::uuid`,
              [donationId, listing],
            );
          }
          const reply = await send(
            "GET",
            `/${donationId}/images/${String(up.body["id"])}/access`,
            { user: callerOptions[caller].user, org: orgFor(caller) },
          );
          if (expectedAllowed(caller, listing)) {
            assert.equal(reply.status, 503);
            assert.equal(code(reply), "POLICY_NOT_CONFIGURED");
          } else {
            assert.equal(reply.status, 404);
            assert.equal(code(reply), "NOT_FOUND");
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
    resetPolicy();
  });
});
