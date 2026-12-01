// PL-004 task 17.1 (AC-011, AC-029; PRV-001 to PRV-010, SEC-004, SEC-011, NFR-004; testing.md "Privacy tests").
// Stand-alone privacy suite. It drives the real composed app (real routers, use cases and repositories on the
// local Compose PostgreSQL as donation_rt; doubles for token verification, Organization Service and Storage)
// and checks, over real HTTP:
//  1. public and owner views never carry the private location;
//  2. Donor_Organization A's data is unreachable from B on every route, and a refused call changes nothing;
//  3. an unassigned caller cannot read the private location or image access;
//  4. a removed member loses access on the next request;
//  5. cancelled and completed donations expose nothing beyond the declared fields;
//  6. private-location, image and Signed_URL responses are `no-store`;
//  7. logs, audit rows, outbox rows and error bodies of the whole suite hold no address, instruction, exact
//     coordinate, phone, email or Signed_URL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { findPrivateData } from "@pantryloop/contracts";
import {
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import sharp from "sharp";
import { createApp } from "../../src/app.ts";
import { createDonationApi } from "../../src/composition.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { StubOrganizationContextClient } from "../../src/modules/donation/infrastructure/organization-context/stub-organization-context-client.ts";
import type { MembershipCheckResult } from "../../src/modules/donation/infrastructure/organization-context/organization-context-client.ts";
import { SharpImageReEncoder } from "../../src/modules/donation/infrastructure/storage/image-re-encoder.ts";
import { InMemoryImageStorage } from "../../src/modules/donation/infrastructure/storage/in-memory-storage.ts";
import { createMetricsRegistry } from "@pantryloop/backend-common";
import { resolve, spec } from "../contract/openapi-support.ts";
import { createHarness, type Harness } from "../integration/runtime.ts";

const RUN = randomUUID().slice(0, 8);
const uid = (name: string): string => `privacy-${RUN}-${name}-${randomUUID()}`;
const DONOR_A = uid("donor-a");
const DONOR_A2 = uid("donor-a2");
const DONOR_B = uid("donor-b");
const NGO = uid("ngo");
const OUTSIDER = uid("outsider");
const ADMIN = uid("admin");
const USERS = [DONOR_A, DONOR_A2, DONOR_B, NGO, OUTSIDER, ADMIN];
const DECLARATION = "decl-privacy-1";

// Synthetic private values that must never leave through any channel except the owner's private read.
const ADDRESS = `Marker Lane ${RUN} Synthetic Society`;
const PHONE = "+919876501234";
const EMAIL = `marker.${RUN}@example.test`;
const INSTRUCTIONS = `Ask for the marker ${RUN} guard, call ${PHONE} or write ${EMAIL}`;
const EXACT_LAT = 23.0212345;
const EXACT_LNG = 72.5712345;
const FORBIDDEN_VALUES = [
  ADDRESS,
  `Marker Lane ${RUN}`,
  INSTRUCTIONS,
  PHONE,
  EMAIL,
  String(EXACT_LAT),
  String(EXACT_LNG),
];

const env = {
  SERVICE_NAME: "donation-service",
  PORT: "3002",
  NODE_ENV: "test",
  LOG_LEVEL: "debug",
  DONATION_CATEGORY_CATALOG: "COOKED",
  DONATION_UNIT_CATALOG: "kg",
  DONATION_PUBLIC_COORDINATE_PRECISION_METERS: "500",
  DONATION_DECLARATION_POLICY_VERSION: DECLARATION,
  DONATION_IMAGE_ALLOWED_CONTENT_TYPES: "image/png,image/jpeg",
  DONATION_IMAGE_MAX_BYTES: "200000",
  DONATION_IMAGE_MAX_COUNT_PER_DONATION: "3",
  DONATION_IMAGE_SIGNED_URL_TTL_SECONDS: "120",
  DONATION_LIST_DEFAULT_LIMIT: "50",
  DONATION_LIST_MAX_LIMIT: "100",
};

interface Reply {
  method: string;
  path: string;
  status: number;
  text: string;
  body: Record<string, unknown>;
  headers: Headers;
}
interface Options {
  user?: string;
  org?: string;
  body?: unknown;
  headers?: Record<string, string>;
  form?: FormData;
}

let h: Harness;
let server: Server;
let baseUrl: string;
let auth: TestAuthProvider;
let orgs: StubOrganizationContextClient;
let storage: InMemoryImageStorage;
let orgA: string;
let orgB: string;
let ngoOrg: string;
const donationIds: string[] = [];
const logLines: string[] = [];
const replies: Reply[] = [];
const signedUrls: string[] = [];

const D = "/api/v1/donations";

before(async () => {
  h = await createHarness();
  auth = await TestAuthProvider.create();
  orgA = h.newOrganization();
  orgB = h.newOrganization();
  ngoOrg = randomUUID();
  orgs = new StubOrganizationContextClient();
  const member = (role: string): MembershipCheckResult =>
    ({
      active: true,
      role,
      organizationStatus: "VERIFIED",
    }) as unknown as MembershipCheckResult;
  orgs.setMembership(DONOR_A, orgA, member("DONOR_ADMIN"));
  orgs.setMembership(DONOR_A2, orgA, member("DONOR_STAFF"));
  orgs.setMembership(DONOR_B, orgB, member("DONOR_ADMIN"));
  orgs.setMembership(NGO, ngoOrg, member("NGO_ADMIN"));
  storage = new InMemoryImageStorage();
  const config = loadConfig(serviceConfigSchema, env);
  const logger = createLogger({
    service: config.SERVICE_NAME,
    level: "debug",
    write: (line) => logLines.push(line),
  });
  const api = createDonationApi({
    config,
    uow: h.uow,
    authProvider: auth,
    organization: {
      organizationContext: orgs,
      accounts: {
        getAccountContext: (userId: string) =>
          Promise.resolve({
            accountStatus: "ACTIVE",
            platformRoles: userId === ADMIN ? ["PLATFORM_ADMIN"] : [],
          }),
      },
    },
    storage,
    reEncoder: new SharpImageReEncoder(),
    onImageCleanupFailure: () => logger.warn("image cleanup failed", {}),
  });
  const app = createApp({
    config,
    logger,
    metrics: createMetricsRegistry(config.SERVICE_NAME),
    checks: [],
    isShuttingDown: () => false,
    ...api,
  });
  server = await new Promise<Server>((resolveListen) => {
    const listening = app.listen(0, "127.0.0.1", () =>
      resolveListen(listening),
    );
  });
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  if (h === undefined) return;
  try {
    const auditIds = `(SELECT id::text FROM donation.audit_event WHERE actor = ANY($1::text[]) OR resource = ANY($2::text[]))`;
    const resources = donationIds.map((id) => `donation:${id}`);
    await h.mig.query(
      `DELETE FROM donation.outbox WHERE payload->>'aggregateId' = ANY($3::text[])
         OR payload->>'aggregateId' IN ${auditIds}`,
      [USERS, resources, donationIds],
    );
    await h.mig.query(
      `DELETE FROM donation.audit_event WHERE actor = ANY($1::text[]) OR resource = ANY($2::text[])`,
      [USERS, resources],
    );
  } finally {
    await h.cleanup();
  }
});

async function call(
  method: string,
  path: string,
  options: Options = {},
): Promise<Reply> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.user !== undefined) {
    headers["authorization"] =
      `Bearer ${await auth.issueToken({ sub: options.user })}`;
  }
  if (options.org !== undefined) {
    headers["x-active-organization-id"] = options.org;
  }
  let body: string | FormData | undefined;
  if (options.form !== undefined) body = options.form;
  else if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });
  const text = await response.text();
  const reply: Reply = {
    method,
    path: path.split("?")[0] ?? path,
    status: response.status,
    text,
    body: text.startsWith("{")
      ? (JSON.parse(text) as Record<string, unknown>)
      : {},
    headers: response.headers,
  };
  replies.push(reply);
  return reply;
}

const donorA = (o: Options = {}): Options => ({
  user: DONOR_A,
  org: orgA,
  ...o,
});
const donorB = (o: Options = {}): Options => ({
  user: DONOR_B,
  org: orgB,
  ...o,
});
const ngo = (o: Options = {}): Options => ({ user: NGO, org: ngoOrg, ...o });
const errorCode = (r: Reply): unknown =>
  (r.body["error"] as { code?: unknown } | undefined)?.code;

async function pngForm(): Promise<FormData> {
  const bytes = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "#336699" },
  })
    .png()
    .toBuffer();
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(bytes)], { type: "image/png" }),
    "a.png",
  );
  return form;
}

async function seed(
  org: string,
  user: string,
  listing: "DRAFT" | "PUBLISHED" | "CANCELLED",
  availability: "AVAILABLE" | "COMPLETED" = "AVAILABLE",
): Promise<string> {
  const id = randomUUID();
  donationIds.push(id);
  await h.mig.query(
    `INSERT INTO donation.donation
       (id, donor_organization_id, listing_status, availability_status, aggregate_version, food_name,
        category_code, current_quantity, current_unit_code, original_quantity, original_unit_code,
        collection_deadline_at, published_at, cancelled_at, cancel_reason_code, created_by_user_id, updated_at)
     VALUES ($1::uuid, $2::uuid, $3::donation.listing_status, $4::donation.availability_status, 2, 'Dal',
        'COOKED', 12.5, 'kg', 12.5, 'kg', now() + interval '10 days',
        CASE WHEN $3 = 'DRAFT' THEN NULL ELSE now() END,
        CASE WHEN $3 = 'CANCELLED' THEN now() ELSE NULL END,
        CASE WHEN $3 = 'CANCELLED' THEN 'DONOR_CANCELLED' ELSE NULL END, $5, now())`,
    [id, org, listing, availability, user],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_private (donation_id, exact_address, exact_lat, exact_lng, pickup_instructions)
     VALUES ($1::uuid, $2, $3, $4, $5)`,
    [id, ADDRESS, EXACT_LAT, EXACT_LNG, INSTRUCTIONS],
  );
  await h.mig.query(
    `INSERT INTO donation.donation_location_public (donation_id, approx_lat, approx_lng, public_label, locality_label)
     VALUES ($1::uuid, 23.0, 72.5, 'Demo Cafe', 'Navrangpura')`,
    [id],
  );
  await h.mig.query(
    `INSERT INTO donation.donor_declaration (donation_id, user_id, declaration_policy_version, donation_version)
     VALUES ($1::uuid, $2, $3, 2)`,
    [id, user, DECLARATION],
  );
  return id;
}

/** The leaf-level strings and key names of a JSON value. */
function leaves(
  value: unknown,
  out: { keys: string[]; strings: string[] } = { keys: [], strings: [] },
) {
  if (typeof value === "string") out.strings.push(value);
  else if (Array.isArray(value)) value.forEach((v) => leaves(v, out));
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.keys.push(k);
      leaves(v, out);
    }
  }
  return out;
}

const PRIVATE_KEYS = [
  "exactAddress",
  "exactLat",
  "exactLng",
  "pickupInstructions",
  "exact_address",
  "exact_lat",
  "exact_lng",
  "pickup_instructions",
];

function assertNoPrivate(reply: Reply, label: string): void {
  for (const value of FORBIDDEN_VALUES) {
    assert.ok(!reply.text.includes(value), `${label}: leaked "${value}"`);
  }
  const { keys } = leaves(reply.body);
  for (const key of PRIVATE_KEYS) {
    assert.ok(!keys.includes(key), `${label}: carries key ${key}`);
  }
}

const noStore = (r: Reply): boolean =>
  (r.headers.get("cache-control") ?? "").toLowerCase().includes("no-store");

/** Documented top-level property names of a 200 JSON response. */
function declaredFields(method: string, path: string): Set<string> {
  const operation = (spec["paths"] as Record<string, Record<string, unknown>>)[
    path
  ]?.[method] as { responses: Record<string, unknown> } | undefined;
  assert.ok(operation !== undefined, `${method} ${path} is not documented`);
  const response = resolve(operation.responses["200"]);
  const media = (response["content"] as Record<string, { schema: unknown }>)[
    "application/json"
  ];
  const schema = resolve(media?.schema);
  const names = new Set<string>(
    Object.keys((schema["properties"] ?? {}) as object),
  );
  for (const part of (schema["allOf"] ?? []) as unknown[]) {
    for (const name of Object.keys(
      (resolve(part)["properties"] ?? {}) as object,
    ))
      names.add(name);
  }
  assert.ok(names.size > 0, "no declared fields found");
  return names;
}

// ---------------------------------------------------------------------------------------------------------

let pubA: string;
let draftA: string;
let cancelledA: string;
let completedA: string;
let pubB: string;
let imageA: string;
let imageDraftA: string;

describe("fixtures", () => {
  test("seed donations and images", async () => {
    pubA = await seed(orgA, DONOR_A, "PUBLISHED");
    draftA = await seed(orgA, DONOR_A, "DRAFT");
    cancelledA = await seed(orgA, DONOR_A, "CANCELLED");
    completedA = await seed(orgA, DONOR_A, "PUBLISHED", "COMPLETED");
    pubB = await seed(orgB, DONOR_B, "PUBLISHED");
    for (const [id, set] of [
      [pubA, (v: string) => (imageA = v)],
      [draftA, (v: string) => (imageDraftA = v)],
    ] as const) {
      const up = await call(
        "POST",
        `${D}/${id}/images`,
        donorA({ form: await pngForm() }),
      );
      assert.equal(up.status, 201, up.text);
      set(up.body["id"] as string);
    }
    // The owner reads the private location (the only 200 that may carry it) and obtains a Signed_URL.
    const priv = await call("GET", `${D}/${pubA}/pickup-location`, donorA());
    assert.equal(priv.status, 200);
    assert.equal(priv.body["exactAddress"], ADDRESS);
    const access = await call(
      "GET",
      `${D}/${pubA}/images/${imageA}/access`,
      donorA(),
    );
    assert.equal(access.status, 200, access.text);
    const url = JSON.stringify(access.body).match(/memory:\/\/[^"]+/)?.[0];
    assert.ok(url !== undefined, "access response should carry a Signed_URL");
    signedUrls.push(url);
  });
});

describe("public and owner views carry no private location (PRV-001, AC-011)", () => {
  test("NGO public view: no exact address, coordinate or instructions; only the approximate location", async () => {
    const r = await call("GET", `${D}/${pubA}/public`, ngo());
    assert.equal(r.status, 200, r.text);
    assertNoPrivate(r, "public view");
    const loc = r.body["publicLocation"] as Record<string, unknown>;
    assert.deepEqual(Object.keys(loc).sort(), [
      "approxLat",
      "approxLng",
      "localityLabel",
      "publicLabel",
    ]);
    assert.equal(loc["approxLat"], 23.0);
    // No donor staff identity, organization or reservation identifier (PRV-007, PRV-009).
    const { keys } = leaves(r.body);
    for (const k of [
      "createdByUserId",
      "donorOrganizationId",
      "reservationId",
      "organizationName",
    ]) {
      assert.ok(!keys.includes(k), `public view carries ${k}`);
    }
    assert.ok(!r.text.includes(DONOR_A), "public view reveals the creator");
    assert.deepEqual(findPrivateData(r.body), []);
  });

  test("owner create, edit, read, list, history and audit responses carry no private location", async () => {
    const created = await call(
      "POST",
      D,
      donorA({
        body: { foodName: "Rice" },
        headers: { "idempotency-key": `k-${randomUUID()}` },
      }),
    );
    assert.equal(created.status, 201, created.text);
    donationIds.push(created.body["id"] as string);
    assertNoPrivate(created, "create");
    const id = created.body["id"] as string;
    const loc = await call(
      "PUT",
      `${D}/${id}/pickup-location`,
      donorA({
        body: {
          exactAddress: ADDRESS,
          exactLat: EXACT_LAT,
          exactLng: EXACT_LNG,
          pickupInstructions: INSTRUCTIONS,
          publicLabel: "Demo Cafe",
          localityLabel: "Navrangpura",
        },
      }),
    );
    assert.equal(loc.status, 200, loc.text);
    assertNoPrivate(loc, "set pickup location");
    const edit = await call(
      "PATCH",
      `${D}/${id}`,
      donorA({ body: { expectedVersion: 2, description: "Fresh" } }),
    );
    assertNoPrivate(edit, "edit");
    for (const path of [
      `${D}/${id}`,
      `${D}/${pubA}`,
      `${D}?limit=100`,
      `${D}/${pubA}/history`,
      `${D}/${pubA}/audit-events`,
      `${D}/${pubA}/images`,
    ]) {
      const r = await call("GET", path, donorA());
      assert.equal(r.status, 200, `${path}: ${r.text}`);
      assertNoPrivate(r, path);
    }
    const admin = await call("GET", `${D}/${pubA}`, { user: ADMIN });
    assert.equal(admin.status, 200, admin.text);
    assertNoPrivate(admin, "platform admin read");
  });

  test("a rejected public label that contains the address does not echo it (PRV-001)", async () => {
    const r = await call(
      "PUT",
      `${D}/${draftA}/pickup-location`,
      donorA({
        body: {
          exactAddress: ADDRESS,
          exactLat: EXACT_LAT,
          exactLng: EXACT_LNG,
          publicLabel: ADDRESS,
          localityLabel: "Navrangpura",
        },
      }),
    );
    assert.equal(r.status, 422, r.text);
    assert.equal(errorCode(r), "PUBLIC_LABEL_CONTAINS_PRIVATE_DATA");
    assertNoPrivate(r, "label rejection");
  });
});

describe("Donor_Organization A is unreachable from B on every route (SEC-004, PRV-001)", () => {
  const routes = (): {
    name: string;
    method: string;
    path: string;
    options: () => Promise<Options>;
  }[] => {
    const none = async (): Promise<Options> => ({});
    const json = (body: unknown) => async (): Promise<Options> => ({ body });
    return [
      { name: "read", method: "GET", path: `${D}/${pubA}`, options: none },
      {
        name: "public view",
        method: "GET",
        path: `${D}/${pubA}/public`,
        options: none,
      },
      {
        name: "history",
        method: "GET",
        path: `${D}/${pubA}/history`,
        options: none,
      },
      {
        name: "audit events",
        method: "GET",
        path: `${D}/${pubA}/audit-events`,
        options: none,
      },
      {
        name: "private location",
        method: "GET",
        path: `${D}/${pubA}/pickup-location`,
        options: none,
      },
      {
        name: "image list",
        method: "GET",
        path: `${D}/${pubA}/images`,
        options: none,
      },
      {
        name: "image access",
        method: "GET",
        path: `${D}/${pubA}/images/${imageA}/access`,
        options: none,
      },
      {
        name: "edit",
        method: "PATCH",
        path: `${D}/${pubA}`,
        options: json({ expectedVersion: 2, foodName: "Hijack" }),
      },
      {
        name: "set location",
        method: "PUT",
        path: `${D}/${pubA}/pickup-location`,
        options: json({
          exactAddress: "Hijacked Street 1",
          exactLat: 1.5,
          exactLng: 2.5,
          publicLabel: "X",
          localityLabel: "Y",
        }),
      },
      {
        name: "publish",
        method: "POST",
        path: `${D}/${draftA}/publish`,
        options: json({
          expectedVersion: 2,
          declarationPolicyVersion: DECLARATION,
        }),
      },
      {
        name: "pause",
        method: "POST",
        path: `${D}/${pubA}/pause`,
        options: json({ expectedVersion: 2 }),
      },
      {
        name: "resume",
        method: "POST",
        path: `${D}/${pubA}/resume`,
        options: json({ expectedVersion: 2 }),
      },
      {
        name: "cancel",
        method: "POST",
        path: `${D}/${pubA}/cancel`,
        options: json({ expectedVersion: 2, reasonCode: "DONOR_CANCELLED" }),
      },
      {
        name: "image upload",
        method: "POST",
        path: `${D}/${pubA}/images`,
        options: async () => ({ form: await pngForm() }),
      },
      {
        name: "image delete",
        method: "DELETE",
        path: `${D}/${pubA}/images/${imageA}`,
        options: none,
      },
    ];
  };

  for (const variant of [
    "B's own organization header",
    "A's organization header",
  ] as const) {
    test(`B gets NOT_FOUND on every route (${variant})`, async () => {
      const unknown = await call("GET", `${D}/${randomUUID()}`, donorB());
      const imagesBefore = await h.mig.query(
        `SELECT count(*)::int AS n FROM donation.donation_image WHERE donation_id = $1::uuid`,
        [pubA],
      );
      const deniedBefore = await h.mig.query(
        `SELECT count(*)::int AS n FROM donation.audit_event WHERE actor = $1 AND outcome = 'DENIED'`,
        [DONOR_B],
      );
      const rowBefore = await h.mig.query(
        `SELECT aggregate_version, food_name, listing_status::text AS s FROM donation.donation WHERE id = $1::uuid`,
        [pubA],
      );
      const list = routes();
      for (const route of list) {
        const extra = await route.options();
        const r = await call(route.method, route.path, {
          user: DONOR_B,
          org: variant === "A's organization header" ? orgA : orgB,
          ...extra,
        });
        assert.equal(
          r.status,
          404,
          `${route.name}: ${String(r.status)} ${r.text}`,
        );
        assert.equal(errorCode(r), "NOT_FOUND", route.name);
        // Indistinguishable from an unknown id.
        assert.equal(
          r.text.replace(/"(correlationId|requestId)":"[^"]*"/g, ""),
          unknown.text.replace(/"(correlationId|requestId)":"[^"]*"/g, ""),
          `${route.name}: differs from unknown id`,
        );
        assertNoPrivate(r, route.name);
      }
      const deniedAfter = await h.mig.query(
        `SELECT count(*)::int AS n FROM donation.audit_event WHERE actor = $1 AND outcome = 'DENIED'`,
        [DONOR_B],
      );
      assert.ok(
        (deniedAfter.rows[0]?.["n"] as number) -
          (deniedBefore.rows[0]?.["n"] as number) >=
          list.length,
        `expected a DENIED audit event per route (${String(list.length)}), saw ${String((deniedAfter.rows[0]?.["n"] as number) - (deniedBefore.rows[0]?.["n"] as number))}`,
      );
      // A's data is untouched.
      const row = await h.mig.query(
        `SELECT aggregate_version, food_name, listing_status::text AS s FROM donation.donation WHERE id = $1::uuid`,
        [pubA],
      );
      assert.deepEqual(row.rows[0], rowBefore.rows[0]);
      const draft = await h.mig.query(
        `SELECT listing_status::text AS s FROM donation.donation WHERE id = $1::uuid`,
        [draftA],
      );
      assert.equal(draft.rows[0]?.["s"], "DRAFT");
      const priv = await h.mig.query(
        `SELECT exact_address FROM donation.donation_location_private WHERE donation_id = $1::uuid`,
        [pubA],
      );
      assert.equal(priv.rows[0]?.["exact_address"], ADDRESS);
      const imagesAfter = await h.mig.query(
        `SELECT count(*)::int AS n FROM donation.donation_image WHERE donation_id = $1::uuid`,
        [pubA],
      );
      assert.deepEqual(imagesAfter.rows[0], imagesBefore.rows[0]);
    });
  }

  test("B's list holds only B's donations", async () => {
    const r = await call("GET", `${D}?limit=100`, donorB());
    assert.equal(r.status, 200, r.text);
    const text = r.text;
    for (const id of [pubA, draftA, cancelledA, completedA]) {
      assert.ok(!text.includes(id), `B's list contains ${id}`);
    }
    assert.ok(text.includes(pubB));
  });
});

describe("unassigned callers cannot read the private location or image access (PRV-001, PRV-002)", () => {
  test("NGO member, Platform_Admin and a caller with no membership get NOT_FOUND on the private location", async () => {
    for (const [who, options] of [
      ["NGO member", ngo()],
      ["Platform_Admin", { user: ADMIN, org: orgA }],
      ["no membership", { user: OUTSIDER, org: orgA }],
      ["donor staff of another org", donorB()],
    ] as const) {
      const r = await call("GET", `${D}/${pubA}/pickup-location`, options);
      assert.equal(r.status, 404, `${who}: ${r.text}`);
      assertNoPrivate(r, who);
    }
  });

  test("a caller with no membership cannot list or access images", async () => {
    for (const path of [
      `${D}/${pubA}/images`,
      `${D}/${pubA}/images/${imageA}/access`,
    ]) {
      const r = await call("GET", path, { user: OUTSIDER, org: orgA });
      assert.equal(r.status, 404, `${path}: ${r.text}`);
      assert.ok(!r.text.includes("memory://"));
    }
    const noOrg = await call("GET", `${D}/${pubA}/images/${imageA}/access`, {
      user: OUTSIDER,
    });
    assert.ok(noOrg.status === 403 || noOrg.status === 404, noOrg.text);
    const anon = await call("GET", `${D}/${pubA}/images/${imageA}/access`);
    assert.equal(anon.status, 401);
  });

  test("a verified NGO member sees images of a PUBLISHED donation only, never those of a draft", async () => {
    const ok = await call("GET", `${D}/${pubA}/images/${imageA}/access`, ngo());
    assert.equal(ok.status, 200, ok.text);
    signedUrls.push(
      JSON.stringify(ok.body).match(/memory:\/\/[^"]+/)?.[0] ?? "memory://none",
    );
    const draft = await call(
      "GET",
      `${D}/${draftA}/images/${imageDraftA}/access`,
      ngo(),
    );
    assert.equal(draft.status, 404, draft.text);
    const draftList = await call("GET", `${D}/${draftA}/images`, ngo());
    assert.equal(draftList.status, 404, draftList.text);
  });

  test("an image id of donation A cannot be used under donation B's path", async () => {
    const r = await call(
      "GET",
      `${D}/${pubB}/images/${imageA}/access`,
      donorB(),
    );
    assert.equal(r.status, 404, r.text);
  });
});

describe("a removed member loses access on the next request (PRV-008)", () => {
  test("DONOR_STAFF can read, then gets NOT_FOUND on every read after removal", async () => {
    const as = { user: DONOR_A2, org: orgA };
    const paths = [
      `${D}/${pubA}`,
      `${D}/${pubA}/pickup-location`,
      `${D}/${pubA}/images`,
      `${D}/${pubA}/images/${imageA}/access`,
      `${D}/${pubA}/history`,
    ];
    for (const p of paths) {
      assert.equal((await call("GET", p, as)).status, 200, p);
    }
    orgs.removeMembership(DONOR_A2, orgA);
    for (const p of [...paths, `${D}?limit=10`]) {
      const r = await call("GET", p, as);
      assert.equal(r.status, 404, `${p}: ${r.text}`);
      assertNoPrivate(r, p);
    }
    const write = await call("POST", `${D}/${pubA}/pause`, {
      ...as,
      body: { expectedVersion: 2 },
    });
    assert.equal(write.status, 404, write.text);
    // The earlier token is still valid: only the live membership check ended access.
    const row = await h.mig.query(
      `SELECT listing_status::text AS s FROM donation.donation WHERE id = $1::uuid`,
      [pubA],
    );
    assert.equal(row.rows[0]?.["s"], "PUBLISHED");
  });
});

describe("cancelled and completed donations expose nothing beyond declared fields (AC-011)", () => {
  test("owner read of a cancelled and of a completed donation has declared fields only and no private data", async () => {
    const declared = declaredFields("get", "/api/v1/donations/{id}");
    for (const id of [cancelledA, completedA]) {
      const r = await call("GET", `${D}/${id}`, donorA());
      assert.equal(r.status, 200, r.text);
      assertNoPrivate(r, `owner read ${id}`);
      const extra = Object.keys(r.body).filter((k) => !declared.has(k));
      assert.deepEqual(extra, [], `undeclared fields on ${id}`);
      assert.deepEqual(findPrivateData(r.body), []);
      for (const p of [`${D}/${id}/history`, `${D}/${id}/audit-events`]) {
        const h2 = await call("GET", p, donorA());
        assert.equal(h2.status, 200, h2.text);
        assertNoPrivate(h2, p);
      }
    }
  });

  test("a cancelled donation is NOT_FOUND for NGO public view and image access, and a completed one hides its private location", async () => {
    const cancelledPublic = await call(
      "GET",
      `${D}/${cancelledA}/public`,
      ngo(),
    );
    assert.equal(cancelledPublic.status, 404, cancelledPublic.text);
    assertNoPrivate(cancelledPublic, "cancelled public");
    const completedPublic = await call(
      "GET",
      `${D}/${completedA}/public`,
      ngo(),
    );
    if (completedPublic.status === 200) {
      const declared = declaredFields("get", "/api/v1/donations/{id}/public");
      assert.deepEqual(
        Object.keys(completedPublic.body).filter((k) => !declared.has(k)),
        [],
      );
    }
    assertNoPrivate(completedPublic, "completed public");
    for (const id of [cancelledA, completedA]) {
      for (const who of [ngo(), { user: ADMIN, org: orgA }, donorB()]) {
        const r = await call("GET", `${D}/${id}/pickup-location`, who);
        assert.equal(r.status, 404, r.text);
      }
    }
  });

  test("cancelling a published donation keeps the private location out of every response and out of NGO reach", async () => {
    const id = await seed(orgA, DONOR_A, "PUBLISHED");
    const cancelled = await call(
      "POST",
      `${D}/${id}/cancel`,
      donorA({ body: { expectedVersion: 2, reasonCode: "DONOR_CANCELLED" } }),
    );
    assert.equal(cancelled.status, 200, cancelled.text);
    assertNoPrivate(cancelled, "cancel");
    assert.equal((await call("GET", `${D}/${id}/public`, ngo())).status, 404);
  });
});

describe("disclosure responses are no-store (SEC-011)", () => {
  test("private location, image list and access, and errors on those routes carry Cache-Control: no-store", async () => {
    const calls: Reply[] = [
      await call("GET", `${D}/${pubA}/pickup-location`, donorA()),
      await call("GET", `${D}/${pubA}/images`, donorA()),
      await call("GET", `${D}/${pubA}/images/${imageA}/access`, donorA()),
      await call("GET", `${D}/${pubA}/images/${imageA}/access`, ngo()),
      await call("GET", `${D}/${pubA}/images/${imageA}/access`, donorB()),
      await call("GET", `${D}/${pubA}/images/${randomUUID()}/access`, donorA()),
      await call("GET", `${D}/${pubA}/images/${imageA}/access`),
    ];
    // A refused private-location read holds no private data, so only the 200 must be no-store (SEC-011).
    const refused = await call("GET", `${D}/${pubA}/pickup-location`, ngo());
    assert.equal(refused.status, 404);
    assertNoPrivate(refused, "refused private read");
    for (const r of calls) {
      assert.ok(
        noStore(r),
        `${r.method} ${r.path} -> ${String(r.status)} lacks no-store`,
      );
    }
    // Storage outage on access: the failure is no-store too.
    storage.setUnavailable(true);
    try {
      const down = await call(
        "GET",
        `${D}/${pubA}/images/${imageA}/access`,
        donorA(),
      );
      assert.ok(down.status >= 500 || down.status === 404, down.text);
      assert.ok(noStore(down));
      assert.ok(!down.text.includes("memory://"));
    } finally {
      storage.setUnavailable(false);
    }
  });

  test("every 2xx donation response of the suite is no-store", () => {
    const bad = replies
      .filter(
        (r) =>
          r.path.startsWith(D) &&
          r.status >= 200 &&
          r.status < 300 &&
          !noStore(r),
      )
      .map((r) => `${r.method} ${r.path}`);
    assert.deepEqual(bad, []);
  });
});

describe("no private value in logs, audit rows, outbox rows or error bodies (NFR-004, PRV-005, PRV-006, AC-029)", () => {
  test("provoke errors that carry private input", async () => {
    // Validation failures that echo nothing, and an upstream failure, all with private input in the request.
    const bad = await call(
      "PATCH",
      `${D}/${pubA}`,
      donorA({
        body: { expectedVersion: "x", foodName: EMAIL, contactPhone: PHONE },
      }),
    );
    assert.ok(bad.status >= 400 && bad.status < 500, bad.text);
    const badLoc = await call(
      "PUT",
      `${D}/${draftA}/pickup-location`,
      donorA({
        body: {
          exactAddress: ADDRESS,
          exactLat: "north",
          exactLng: EXACT_LNG,
          pickupInstructions: INSTRUCTIONS,
        },
      }),
    );
    assert.ok(badLoc.status >= 400 && badLoc.status < 500, badLoc.text);
    orgs.setUnavailable(true);
    try {
      const down = await call("GET", `${D}/${pubA}/pickup-location`, donorA());
      assert.equal(down.status, 503, down.text);
    } finally {
      orgs.setUnavailable(false);
    }
  });

  test("error bodies", () => {
    const errors = replies.filter((r) => r.status >= 400);
    assert.ok(
      errors.length > 20,
      `only ${String(errors.length)} error responses captured`,
    );
    for (const r of errors) {
      assertNoPrivate(r, `${r.method} ${r.path} ${String(r.status)}`);
      assert.ok(
        !r.text.includes("memory://"),
        `${r.path}: Signed_URL in error`,
      );
      assert.ok(
        !/\bat\s+\S+\.(ts|js):\d+/.test(r.text),
        `${r.path}: stack trace in error`,
      );
      assert.deepEqual(
        findPrivateData(r.body),
        [],
        `${r.path}: private-data guard`,
      );
    }
  });

  test("responses other than the owner's private read and the access responses carry no private value or Signed_URL", () => {
    for (const r of replies) {
      const ownerPrivateRead =
        r.method === "GET" &&
        r.path.endsWith("/pickup-location") &&
        r.status === 200;
      const issuesUrl = r.path.endsWith("/access") && r.status === 200;
      if (!ownerPrivateRead) assertNoPrivate(r, `${r.method} ${r.path}`);
      if (!issuesUrl)
        assert.ok(
          !r.text.includes("memory://"),
          `${r.method} ${r.path}: Signed_URL`,
        );
    }
  });

  test("captured logs", () => {
    assert.ok(logLines.length > 0, "no log lines captured");
    for (const line of logLines) {
      JSON.parse(line); // structured JSON
      for (const v of [
        ...FORBIDDEN_VALUES,
        ...signedUrls,
        "memory://",
        "token=test-signature",
      ]) {
        assert.ok(
          !line.includes(v),
          `log line leaks "${v}": ${line.slice(0, 200)}`,
        );
      }
      const lowered = line.toLowerCase();
      assert.ok(!lowered.includes("bearer "), "log line holds a token");
    }
  });

  test("audit rows", async () => {
    const rows = await h.mig.query(
      `SELECT actor, action, resource, outcome, correlation_id, metadata
         FROM donation.audit_event WHERE actor = ANY($1::text[]) OR resource = ANY($2::text[])`,
      [USERS, donationIds.map((id) => `donation:${id}`)],
    );
    assert.ok(
      rows.rows.length > 10,
      `only ${String(rows.rows.length)} audit rows`,
    );
    for (const row of rows.rows) {
      const text = JSON.stringify(row);
      for (const v of [...FORBIDDEN_VALUES, ...signedUrls, "memory://"]) {
        assert.ok(
          !text.includes(v),
          `audit row leaks "${v}": ${text.slice(0, 200)}`,
        );
      }
      assert.deepEqual(
        findPrivateData(row["metadata"]),
        [],
        `audit metadata: ${text.slice(0, 200)}`,
      );
    }
    // The owner's private read is audited, and Disclosure is recorded without the address.
    const reads = rows.rows.filter(
      (r) => r["action"] === "PRIVATE_LOCATION_READ",
    );
    assert.ok(reads.length >= 1, "private-location read was not audited");
    // Every denied attempt is audited with no private data.
    assert.ok(rows.rows.some((r) => r["outcome"] === "DENIED"));
  });

  test("outbox rows", async () => {
    const rows = await h.mig.query(
      `SELECT event_type, payload, headers FROM donation.outbox
        WHERE payload->>'aggregateId' = ANY($1::text[])
           OR payload->>'aggregateId' IN
              (SELECT id::text FROM donation.audit_event WHERE actor = ANY($2::text[]) OR resource = ANY($3::text[]))`,
      [donationIds, USERS, donationIds.map((id) => `donation:${id}`)],
    );
    assert.ok(
      rows.rows.length > 5,
      `only ${String(rows.rows.length)} outbox rows`,
    );
    for (const row of rows.rows) {
      const text = JSON.stringify(row);
      for (const v of [...FORBIDDEN_VALUES, ...signedUrls, "memory://"]) {
        assert.ok(
          !text.includes(v),
          `outbox row leaks "${v}": ${text.slice(0, 200)}`,
        );
      }
      assert.deepEqual(
        findPrivateData(row["payload"]),
        [],
        `${String(row["event_type"])}: ${text.slice(0, 200)}`,
      );
      // PRV-007: no donor staff identity in an event payload.
      for (const user of USERS)
        assert.ok(
          !text.includes(user) || row["event_type"] === "AuditEventRecorded",
          `${String(row["event_type"])} carries a user id`,
        );
    }
  });
});
