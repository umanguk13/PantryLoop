// PL-004 task 11.1/11.2: image upload, list, delete and access. Real PostgreSQL (Compose container), real
// sharp for EXIF/GPS stripping, in-memory Storage. Validates: FR-050 to FR-058, PRV-004, AC-014, AC-015.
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
import sharp from "sharp";
import type { MembershipCheckResult } from "../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { StubOrganizationContextClient } from "../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { DonationPolicyConfig } from "../src/modules/donation/infrastructure/policy/policy-config.ts";
import type { DonationUnitOfWork } from "../src/modules/donation/infrastructure/prisma/repositories.ts";
import {
  FakeImageReEncoder,
  SharpImageReEncoder,
  detectImageType,
} from "../src/modules/donation/infrastructure/storage/image-re-encoder.ts";
import { InMemoryImageStorage } from "../src/modules/donation/infrastructure/storage/in-memory-storage.ts";
import { accountStatusMiddleware } from "../src/modules/donation/presentation/middleware/account-status.middleware.ts";
import { tenantScopeMiddleware } from "../src/modules/donation/presentation/middleware/tenant-scope.middleware.ts";
import { createDonationsRouter } from "../src/modules/donation/presentation/routers/donations.router.ts";
import { createHarness, type Harness } from "./integration/runtime.ts";

const DONOR = "00000000-0000-4000-8000-0000000001a1";
const OTHER_DONOR = "00000000-0000-4000-8000-0000000001a2";
const NGO = "00000000-0000-4000-8000-0000000001a3";
const NGO_PENDING = "00000000-0000-4000-8000-0000000001a4";
const ADMIN = "00000000-0000-4000-8000-0000000001a5";
const STRANGER = "00000000-0000-4000-8000-0000000001a6";
const NOW = new Date("2030-01-01T00:00:00Z");
const TTL = 120;

const fullPolicy: DonationPolicyConfig = {
  imageAllowedContentTypes: ["image/jpeg", "image/png"],
  imageMaxBytes: 200_000,
  imageMaxCountPerDonation: 2,
  imageSignedUrlTtlSeconds: TTL,
};

let h: Harness;
let auth: TestAuthProvider;
const orgs = new StubOrganizationContextClient();
const storage = new InMemoryImageStorage();
const servers: ReturnType<ReturnType<typeof express>["listen"]>[] = [];
const donationIds: string[] = [];
let donorOrg: string;
let otherOrg: string;
let ngoOrg: string;
let pendingNgoOrg: string;
let app: App;
let appNoPolicy: App;
let appNoTtl: App;
let failingCommit: App;

interface App {
  readonly baseUrl: string;
}

/** Fixture rows use NGO roles. The stub's type names donor roles only, and the middleware passes any role through. */
const asMembership = (
  role: string,
  organizationStatus: "VERIFIED" | "PENDING",
): MembershipCheckResult =>
  ({
    active: true,
    role,
    organizationStatus,
  }) as unknown as MembershipCheckResult;

async function startApp(
  policy: DonationPolicyConfig,
  uow: DonationUnitOfWork,
): Promise<App> {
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
  const server = express();
  server.use(correlationIdMiddleware());
  server.use(
    "/api/v1/donations",
    createDonationsRouter({
      uow,
      policy,
      now: () => NOW,
      storage,
      reEncoder: new SharpImageReEncoder(),
      authChain: [...userAuth, tenant],
      userAuthChain: userAuth,
      tenantScopeChain: [tenant],
    }),
  );
  server.use(
    errorHandler(
      createLogger({ service: "donation-service-test", level: "silent" }),
    ),
  );
  const listener = server.listen(0, "127.0.0.1");
  servers.push(listener);
  await new Promise<void>((resolve) => listener.once("listening", resolve));
  return {
    baseUrl: `http://127.0.0.1:${String((listener.address() as AddressInfo).port)}`,
  };
}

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
  app = await startApp(fullPolicy, h.uow);
  appNoPolicy = await startApp({ imageSignedUrlTtlSeconds: TTL }, h.uow);
  appNoTtl = await startApp(
    {
      imageAllowedContentTypes: fullPolicy.imageAllowedContentTypes ?? [],
      imageMaxBytes: 200_000,
      imageMaxCountPerDonation: 2,
    },
    h.uow,
  );
  // FS-027: the work succeeds and the commit then fails, so the transaction rolls back.
  const realRun = h.uow.run.bind(h.uow);
  const failing = {
    run: (work: Parameters<typeof realRun>[0]) =>
      realRun(async (context) => {
        await work(context);
        throw new Error("simulated commit failure");
      }),
  } as unknown as DonationUnitOfWork;
  failingCommit = await startApp(fullPolicy, failing);
});

after(async () => {
  await Promise.all(
    servers.map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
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

async function jpegWithGps(): Promise<Buffer> {
  return sharp({
    create: {
      width: 64,
      height: 64,
      channels: 3,
      background: { r: 200, g: 50, b: 50 },
    },
  })
    .jpeg()
    .withExif({
      IFD0: { Make: "TestCam" },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "23/1 1/1 1/1",
        GPSLongitudeRef: "E",
        GPSLongitude: "72/1 1/1 1/1",
      },
    })
    .toBuffer();
}

async function png(): Promise<Buffer> {
  return sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: 0, g: 0, b: 255 },
    },
  })
    .png()
    .toBuffer();
}

async function seed(
  listing: "DRAFT" | "PUBLISHED" = "DRAFT",
  availability: "AVAILABLE" | "RESERVED" = "AVAILABLE",
): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, 1, 'Dal', 'COOKED', 10, 'kg', 10, 'kg', $5, $6, now())`,
    [id, donorOrg, listing, availability, "2030-03-01T00:00:00Z", DONOR],
  );
  return id;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
  cacheControl: string | null;
}

async function send(
  target: App,
  method: "GET" | "POST" | "DELETE",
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
  const response = await fetch(`${target.baseUrl}/api/v1/donations${path}`, {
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

function formOf(bytes: Buffer, type: string, field = "file"): FormData {
  const form = new FormData();
  form.append(field, new Blob([new Uint8Array(bytes)], { type }), "photo");
  return form;
}

const upload = (
  target: App,
  donationId: string,
  bytes: Buffer,
  type: string,
  user?: string,
): Promise<Reply> =>
  send(target, "POST", `/${donationId}/images`, {
    ...(user === undefined ? {} : { user }),
    form: formOf(bytes, type),
  });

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

describe("magic-byte detection", () => {
  test("recognises JPEG, PNG and WebP signatures and nothing else", async () => {
    assert.equal(detectImageType(await jpegWithGps()), "image/jpeg");
    assert.equal(detectImageType(await png()), "image/png");
    const webp = await sharp({
      create: { width: 4, height: 4, channels: 3, background: "#fff" },
    })
      .webp()
      .toBuffer();
    assert.equal(detectImageType(webp), "image/webp");
    assert.equal(detectImageType(Buffer.from("GIF89a....")), undefined);
    assert.equal(detectImageType(Buffer.alloc(0)), undefined);
  });

  test("the test double returns bytes unchanged and can fail", async () => {
    const fake = new FakeImageReEncoder();
    const bytes = Buffer.from([1, 2, 3]);
    assert.deepEqual((await fake.reEncode(bytes, "image/png")).bytes, bytes);
    fake.setFailing(true);
    await assert.rejects(fake.reEncode(bytes, "image/png"));
  });
});

describe("upload validation (FR-050 to FR-052, AC-014)", () => {
  test("rejects a disallowed type, a mismatched signature, an oversize file and a corrupt file, and stores nothing", async () => {
    const id = await seed();
    const before = storage.size;
    const gif = Buffer.from("GIF89a" + "x".repeat(40));
    const disallowed = await upload(app, id, gif, "image/gif");
    assert.equal(disallowed.status, 422);
    assert.equal(code(disallowed), "IMAGE_REJECTED");

    // declared JPEG, real PNG bytes
    const mismatch = await upload(app, id, await png(), "image/jpeg");
    assert.equal(mismatch.status, 422);
    assert.equal(code(mismatch), "IMAGE_REJECTED");

    const oversize = await upload(
      app,
      id,
      Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff]),
        Buffer.alloc(fullPolicy.imageMaxBytes ?? 0),
      ]),
      "image/jpeg",
    );
    assert.equal(oversize.status, 413);
    assert.equal(code(oversize), "PAYLOAD_TOO_LARGE");

    // right signature, undecodable body
    const corrupt = await upload(
      app,
      id,
      Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(30)]),
      "image/jpeg",
    );
    assert.equal(corrupt.status, 422);
    assert.equal(code(corrupt), "IMAGE_REJECTED");

    const noFile = await send(app, "POST", `/${id}/images`, {
      form: formOf(await png(), "image/png", "other"),
    });
    assert.equal(noFile.status, 422);

    assert.equal(storage.size, before);
    assert.equal(await imageRows(id), 0);
    assert.equal(await versionOf(id), 1);
  });

  test("an unset image policy answers 503 POLICY_NOT_CONFIGURED with no partial write", async () => {
    const id = await seed();
    const before = storage.size;
    const reply = await upload(appNoPolicy, id, await png(), "image/png");
    assert.equal(reply.status, 503);
    assert.equal(code(reply), "POLICY_NOT_CONFIGURED");
    assert.equal(storage.size, before);
    assert.equal(await imageRows(id), 0);
  });

  test("rejects the upload beyond the configured count", async () => {
    const id = await seed();
    assert.equal((await upload(app, id, await png(), "image/png")).status, 201);
    assert.equal((await upload(app, id, await png(), "image/png")).status, 201);
    const before = storage.size;
    const third = await upload(app, id, await png(), "image/png");
    assert.equal(third.status, 422);
    assert.equal(code(third), "IMAGE_REJECTED");
    assert.equal(storage.size, before);
    assert.equal(await imageRows(id), 2);
  });
});

describe("upload storage (FR-053, PRV-004, AC-014)", () => {
  test("stores a JPEG with GPS metadata as a copy without any EXIF or GPS data", async () => {
    const id = await seed();
    const original = await jpegWithGps();
    assert.ok((await sharp(original).metadata()).exif !== undefined);
    assert.ok(original.includes(Buffer.from("TestCam")));

    const reply = await upload(app, id, original, "image/jpeg");
    assert.equal(reply.status, 201);
    assert.equal(reply.cacheControl, "no-store");
    assert.equal(reply.body["version"], 2);
    assert.equal(reply.body["position"], 1);
    assert.equal(JSON.stringify(reply.body).includes("images/"), false);

    const row = await h.mig.query(
      `SELECT storage_key, content_type, size_bytes FROM donation.donation_image WHERE donation_id = $1::uuid`,
      [id],
    );
    assert.equal(row.rows.length, 1);
    const key = String(row.rows[0]?.["storage_key"]);
    assert.match(key, /^images\/[0-9a-f-]{36}$/);
    assert.equal(key.includes(id), false);

    const stored = storage.read(key);
    assert.ok(stored !== undefined);
    assert.equal(stored.contentType, "image/jpeg");
    assert.equal(Number(row.rows[0]?.["size_bytes"]), stored.bytes.length);
    assert.equal((await sharp(stored.bytes).metadata()).exif, undefined);
    assert.equal(stored.bytes.includes(Buffer.from("Exif")), false);
    assert.equal(stored.bytes.includes(Buffer.from("TestCam")), false);
    assert.equal(detectImageType(stored.bytes), "image/jpeg");
    assert.equal(stored.bytes.equals(original), false);
  });

  test("compensating delete: a failed commit leaves no object and no row (FR-058, FS-027)", async () => {
    const id = await seed();
    const before = storage.size;
    const reply = await upload(failingCommit, id, await png(), "image/png");
    assert.equal(reply.status, 500);
    assert.equal(storage.size, before);
    assert.equal(await imageRows(id), 0);
    assert.equal(await versionOf(id), 1);
  });

  test("a Storage outage answers 503 STORAGE_UNAVAILABLE and writes no row", async () => {
    const id = await seed();
    storage.setUnavailable(true);
    try {
      const reply = await upload(app, id, await png(), "image/png");
      assert.equal(reply.status, 503);
      assert.equal(code(reply), "STORAGE_UNAVAILABLE");
    } finally {
      storage.setUnavailable(false);
    }
    assert.equal(await imageRows(id), 0);
  });
});

describe("edit lock and write authorization (FR-013, FR-014)", () => {
  test("upload and delete answer EDIT_LOCKED_BY_RESERVATION while RESERVED", async () => {
    const id = await seed("PUBLISHED");
    const first = await upload(app, id, await png(), "image/png");
    assert.equal(first.status, 201);
    await h.mig.query(
      `UPDATE donation.donation SET availability_status = 'RESERVED' WHERE id = $1::uuid`,
      [id],
    );
    const before = storage.size;
    const blocked = await upload(app, id, await png(), "image/png");
    assert.equal(blocked.status, 409);
    assert.equal(code(blocked), "EDIT_LOCKED_BY_RESERVATION");
    const del = await send(
      app,
      "DELETE",
      `/${id}/images/${String(first.body["id"])}`,
    );
    assert.equal(del.status, 409);
    assert.equal(code(del), "EDIT_LOCKED_BY_RESERVATION");
    assert.equal(storage.size, before);
    assert.equal(await imageRows(id), 1);
  });

  test("a closed donation answers DONATION_NOT_EDITABLE", async () => {
    const id = await seed();
    await h.mig.query(
      `UPDATE donation.donation SET listing_status = 'CANCELLED' WHERE id = $1::uuid`,
      [id],
    );
    const reply = await upload(app, id, await png(), "image/png");
    assert.equal(reply.status, 409);
    assert.equal(code(reply), "DONATION_NOT_EDITABLE");
  });

  test("another tenant's donor and an NGO member cannot upload", async () => {
    const id = await seed();
    const before = storage.size;
    const other = await send(app, "POST", `/${id}/images`, {
      user: OTHER_DONOR,
      org: otherOrg,
      form: formOf(await png(), "image/png"),
    });
    assert.equal(other.status, 404);
    const ngo = await send(app, "POST", `/${id}/images`, {
      user: NGO,
      org: ngoOrg,
      form: formOf(await png(), "image/png"),
    });
    assert.notEqual(ngo.status, 201);
    assert.equal(storage.size, before);
    assert.equal(await imageRows(id), 0);
  });
});

describe("delete and events (FR-055, FR-057)", () => {
  test("deleting removes the object, marks the row deleted and hides it from the list", async () => {
    const id = await seed();
    const up = await upload(app, id, await png(), "image/png");
    const imageId = String(up.body["id"]);
    const keyRow = await h.mig.query(
      `SELECT storage_key FROM donation.donation_image WHERE id = $1::uuid`,
      [imageId],
    );
    const key = String(keyRow.rows[0]?.["storage_key"]);
    assert.equal(storage.has(key), true);

    const del = await send(app, "DELETE", `/${id}/images/${imageId}`);
    assert.equal(del.status, 200);
    assert.equal(del.cacheControl, "no-store");
    assert.equal(storage.has(key), false);
    const row = await h.mig.query(
      `SELECT deleted_at FROM donation.donation_image WHERE id = $1::uuid`,
      [imageId],
    );
    assert.ok(row.rows[0]?.["deleted_at"] !== null);

    const list = await send(app, "GET", `/${id}/images`);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body["images"], []);
    const again = await send(app, "DELETE", `/${id}/images/${imageId}`);
    assert.equal(again.status, 404);
  });

  test("list returns metadata only, with no key and no URL", async () => {
    const id = await seed();
    await upload(app, id, await png(), "image/png");
    const list = await send(app, "GET", `/${id}/images`);
    assert.equal(list.status, 200);
    assert.equal(list.cacheControl, "no-store");
    const text = JSON.stringify(list.body);
    assert.equal(text.includes("images/"), false);
    assert.equal(text.includes("memory://"), false);
    assert.equal((list.body["images"] as unknown[]).length, 1);
  });

  test("an image change on a PUBLISHED donation bumps the version and emits DonationUpdated with no URL; a DRAFT emits nothing", async () => {
    const published = await seed("PUBLISHED");
    const draft = await seed("DRAFT");
    const up = await upload(app, published, await png(), "image/png");
    assert.equal(up.status, 201);
    assert.equal(up.body["version"], 2);
    await upload(app, draft, await png(), "image/png");

    const events = await h.mig.query(
      `SELECT payload FROM donation.outbox WHERE event_type = 'DonationUpdated' AND payload->>'aggregateId' = $1`,
      [published],
    );
    assert.equal(events.rows.length, 1);
    const text = JSON.stringify(events.rows[0]?.["payload"]);
    assert.equal(text.includes("memory://"), false);
    assert.equal(text.includes("images/"), false);
    assert.match(text, /"images"/);
    const none = await h.mig.query(
      `SELECT 1 FROM donation.outbox WHERE event_type = 'DonationUpdated' AND payload->>'aggregateId' = $1`,
      [draft],
    );
    assert.equal(none.rows.length, 0);
  });
});

describe("image access (FR-054, FR-056, AC-015)", () => {
  async function uploaded(
    listing: "DRAFT" | "PUBLISHED",
  ): Promise<{ donationId: string; imageId: string }> {
    const donationId = await seed(listing);
    const up = await upload(app, donationId, await png(), "image/png");
    return { donationId, imageId: String(up.body["id"]) };
  }
  const access = (
    target: App,
    ids: { donationId: string; imageId: string },
    options?: { user?: string; org?: string | null },
  ): Promise<Reply> =>
    send(
      target,
      "GET",
      `/${ids.donationId}/images/${ids.imageId}/access`,
      options,
    );

  test("the owner Donor_Role member and a Platform_Admin receive an expiring no-store URL for any status", async () => {
    const ids = await uploaded("DRAFT");
    const owner = await access(app, ids);
    assert.equal(owner.status, 200);
    assert.equal(owner.cacheControl, "no-store");
    assert.equal(owner.body["expiresInSeconds"], TTL);
    assert.match(String(owner.body["url"]), new RegExp(`ttl=${String(TTL)}`));
    const admin = await access(app, ids, { user: ADMIN, org: null });
    assert.equal(admin.status, 200);
    assert.equal(admin.cacheControl, "no-store");
  });

  test("a member of a VERIFIED NGO is allowed only while the donation is PUBLISHED", async () => {
    const published = await uploaded("PUBLISHED");
    const draft = await uploaded("DRAFT");
    const allowed = await access(app, published, { user: NGO, org: ngoOrg });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.cacheControl, "no-store");
    const denied = await access(app, draft, { user: NGO, org: ngoOrg });
    assert.equal(denied.status, 404);
    assert.equal(code(denied), "NOT_FOUND");
    assert.equal(denied.cacheControl, "no-store");
    const list = await send(app, "GET", `/${published.donationId}/images`, {
      user: NGO,
      org: ngoOrg,
    });
    assert.equal(list.status, 200);
  });

  test("every other caller receives 404: unverified NGO, other donor tenant, non-member, unknown ids", async () => {
    const ids = await uploaded("PUBLISHED");
    const results = [
      await access(app, ids, { user: NGO_PENDING, org: pendingNgoOrg }),
      await access(app, ids, { user: OTHER_DONOR, org: otherOrg }),
      await access(app, ids, { user: STRANGER, org: donorOrg }),
      await access(app, { donationId: ids.donationId, imageId: randomUUID() }),
      await access(app, { donationId: randomUUID(), imageId: ids.imageId }),
      await access(app, { donationId: "not-a-uuid", imageId: ids.imageId }),
    ];
    for (const result of results) {
      assert.equal(result.status, 404);
      assert.equal(code(result), "NOT_FOUND");
    }
    const list = await send(app, "GET", `/${ids.donationId}/images`, {
      user: OTHER_DONOR,
      org: otherOrg,
    });
    assert.equal(list.status, 404);
  });

  test("a deleted image gives 404 to every caller", async () => {
    const ids = await uploaded("PUBLISHED");
    await send(app, "DELETE", `/${ids.donationId}/images/${ids.imageId}`);
    assert.equal((await access(app, ids)).status, 404);
    assert.equal(
      (await access(app, ids, { user: NGO, org: ngoOrg })).status,
      404,
    );
  });

  test("an unset expiry answers an allowed caller 503 POLICY_NOT_CONFIGURED and a disallowed caller 404", async () => {
    const ids = await uploaded("PUBLISHED");
    const allowed = await access(appNoTtl, ids);
    assert.equal(allowed.status, 503);
    assert.equal(code(allowed), "POLICY_NOT_CONFIGURED");
    const denied = await access(appNoTtl, ids, {
      user: OTHER_DONOR,
      org: otherOrg,
    });
    assert.equal(denied.status, 404);
  });

  test("a Platform_Admin reading a non-published image is audited without the URL", async () => {
    const ids = await uploaded("DRAFT");
    await access(app, ids, { user: ADMIN, org: null });
    const audit = await h.mig.query(
      `SELECT metadata FROM donation.audit_event
        WHERE resource = $1 AND action = 'NON_PUBLISHED_ACCESS_REQUESTED'`,
      [`donation:${ids.donationId}`],
    );
    assert.equal(audit.rows.length, 1);
    assert.equal(JSON.stringify(audit.rows[0]).includes("memory://"), false);
  });
});

describe("task 11.2 gap cases", () => {
  test("each unset image policy value alone rejects uploads with 503 and no partial write (FR-052)", async () => {
    // Omit each key (not set it to undefined) so exactOptionalPropertyTypes holds.
    const without = (
      key:
        | "imageAllowedContentTypes"
        | "imageMaxBytes"
        | "imageMaxCountPerDonation",
    ): DonationPolicyConfig => {
      const copy = { ...fullPolicy };
      delete copy[key];
      return copy;
    };
    const variants: DonationPolicyConfig[] = [
      without("imageAllowedContentTypes"),
      without("imageMaxBytes"),
      without("imageMaxCountPerDonation"),
    ];
    for (const variant of variants) {
      const target = await startApp(variant, h.uow);
      const id = await seed("PUBLISHED");
      const before = storage.size;
      const reply = await upload(target, id, await png(), "image/png");
      assert.equal(reply.status, 503);
      assert.equal(code(reply), "POLICY_NOT_CONFIGURED");
      assert.equal(storage.size, before);
      assert.equal(await imageRows(id), 0);
      assert.equal(await versionOf(id), 1);
    }
  });

  test("a deleted image frees a slot under the maximum image count", async () => {
    const id = await seed();
    const first = await upload(app, id, await png(), "image/png");
    await upload(app, id, await png(), "image/png");
    assert.equal((await upload(app, id, await png(), "image/png")).status, 422);
    const del = await send(
      app,
      "DELETE",
      `/${id}/images/${String(first.body["id"])}`,
    );
    assert.equal(del.status, 200);
    assert.equal((await upload(app, id, await png(), "image/png")).status, 201);
  });

  test("a VERIFIED NGO member gets 404 once the donation is no longer PUBLISHED", async () => {
    const donationId = await seed("PUBLISHED");
    const up = await upload(app, donationId, await png(), "image/png");
    const ids = { donationId, imageId: String(up.body["id"]) };
    const path = `/${ids.donationId}/images/${ids.imageId}/access`;
    assert.equal(
      (await send(app, "GET", path, { user: NGO, org: ngoOrg })).status,
      200,
    );
    await h.mig.query(
      `UPDATE donation.donation SET listing_status = 'PAUSED' WHERE id = $1::uuid`,
      [donationId],
    );
    const denied = await send(app, "GET", path, { user: NGO, org: ngoOrg });
    assert.equal(denied.status, 404);
    assert.equal(code(denied), "NOT_FOUND");
  });

  test("a failed commit on a PUBLISHED donation leaves no object, row, version bump or event", async () => {
    const id = await seed("PUBLISHED");
    const before = storage.size;
    const reply = await upload(failingCommit, id, await png(), "image/png");
    assert.equal(reply.status, 500);
    assert.equal(storage.size, before);
    assert.equal(await imageRows(id), 0);
    assert.equal(await versionOf(id), 1);
    const events = await h.mig.query(
      `SELECT 1 FROM donation.outbox WHERE event_type = 'DonationUpdated' AND payload->>'aggregateId' = $1`,
      [id],
    );
    assert.equal(events.rows.length, 0);
  });
});
