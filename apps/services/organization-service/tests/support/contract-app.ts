import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  InMemoryServiceIdentityVerifier,
  TestAuthProvider,
  loadConfig,
} from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import { buildOrganizationComposition } from "../../src/composition.ts";
import type { OrganizationComposition } from "../../src/composition.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { InMemoryDocumentStorage } from "../../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { SharpImageSanitizer } from "../../src/modules/organization/infrastructure/storage/image-sanitizer.ts";
import { ORGANIZATION_SERVICE_AUDIENCE } from "../../src/modules/organization/presentation/middleware/internal-auth.middleware.ts";
import {
  SCOPE_READ_MEMBERSHIP,
  SCOPE_READ_PRIVATE_LOCATION,
  SCOPE_READ_SNAPSHOT,
} from "../../src/modules/organization/presentation/routes/internal.router.ts";
import { buildDependencyChecks } from "../../src/observability/dependency-checks.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { createHarness, type Harness } from "../integration/harness.ts";
import { pdfBytes } from "./verification-fixtures.ts";

// Shared by the PL-003 task 14.3 contract tests. It composes the real Express app through
// `createApp` and `buildOrganizationComposition` on the real unit of work (local PostGIS
// container), with test doubles only for the token provider, the service-token verifier and the
// document storage. `runScenario` drives every documented route once so the contract tests can
// check each response against openapi.yaml and each emitted event against its JSON Schema.
// All policy values below are TEST-ONLY (the Product Owner has not set OD-01, OD-03, OD-08,
// OD-10, OD-11, OD-12).

export const DOCUMENT_TYPE = "REGISTRATION_CERT";
export const SERVICE_TOKEN = "contract-test-service-token";

export interface Reply {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly json: Record<string, unknown>;
}

export interface CallOptions {
  /** User id to issue a token for. Omit for an anonymous request. */
  readonly as?: string;
  /** Use the scoped service token instead of a user token. */
  readonly service?: boolean;
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
  readonly form?: FormData;
  readonly headers?: Record<string, string>;
}

export type Observer = (
  method: string,
  path: string,
  reply: Reply,
) => void | Promise<void>;

export interface ContractApp {
  readonly h: Harness;
  readonly app: ReturnType<typeof createApp>;
  readonly composition: OrganizationComposition;
  readonly base: string;
  readonly platformAdmin: string;
  readonly observers: Observer[];
  readonly actors: string[];
  call(options: CallOptions): Promise<Reply>;
  close(): Promise<void>;
}

export async function startContractApp(): Promise<ContractApp> {
  const h = await createHarness();
  const provider = await TestAuthProvider.create();
  const verifier = new InMemoryServiceIdentityVerifier();
  verifier.issue(SERVICE_TOKEN, {
    caller: "reservation-service",
    audience: ORGANIZATION_SERVICE_AUDIENCE,
    scopes: [
      SCOPE_READ_MEMBERSHIP,
      SCOPE_READ_SNAPSHOT,
      SCOPE_READ_PRIVATE_LOCATION,
    ],
    expiresAt: Date.now() + 600_000,
  });
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "organization-service",
    PORT: "3001",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    METRICS_ENABLED: "true",
    INVITATION_CODE_HASH_SECRET:
      "test-only-invitation-code-hash-secret-0123456789",
    ORG_PUBLIC_COORDINATE_PRECISION_METERS: "500",
    ORG_INVITATION_LIFETIME_SECONDS: "3600",
    ORG_INVITATION_FAILED_ATTEMPT_LIMIT: "5",
    ORG_SERVICE_AREA_MAX_RADIUS_METERS: "50000",
    ORG_SERVICE_AREA_MAX_VERTICES: "100",
    ORG_SERVICE_AREA_MAX_PER_ORGANIZATION: "5",
    ORG_VERIFICATION_DOCUMENT_REQUIREMENTS: JSON.stringify({
      NGO: [DOCUMENT_TYPE],
    }),
    ORG_VERIFICATION_ALLOWED_CONTENT_TYPES: "application/pdf",
    ORG_VERIFICATION_MAX_DOCUMENT_BYTES: "100000",
    ORG_CONSENT_POLICY_VERSIONS: JSON.stringify({
      STOREFRONT_ADDRESS_PUBLIC_DESIGNATION: "test-v1",
    }),
    STORAGE_SIGNED_URL_TTL_SECONDS: "120",
  });
  const { logger, metrics } = createObservability(config);
  const composition = buildOrganizationComposition(config, logger, {
    authProvider: provider,
    serviceIdentityVerifier: verifier,
    storage: new InMemoryDocumentStorage(),
    sanitizer: new SharpImageSanitizer(),
    prisma: h.prisma,
  });
  const app = createApp({
    config,
    logger,
    metrics,
    checks: buildDependencyChecks(config),
    isShuttingDown: () => false,
    organization: composition,
  });
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const platformAdmin = randomUUID();
  await h.admin.query(
    "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
    [platformAdmin],
  );
  const actors: string[] = [platformAdmin];
  const observers: Observer[] = [];

  const api: ContractApp = {
    h,
    app,
    composition,
    base,
    platformAdmin,
    observers,
    actors,
    async call(options) {
      const headers: Record<string, string> = {
        "x-correlation-id": `contract-${h.tag}`,
        ...options.headers,
      };
      if (options.service === true) {
        headers["authorization"] = `Bearer ${SERVICE_TOKEN}`;
      } else if (options.as !== undefined) {
        headers["authorization"] =
          `Bearer ${await provider.issueToken({ sub: options.as })}`;
      }
      if (options.body !== undefined)
        headers["content-type"] = "application/json";
      // The production unit of work retries a serialization failure 3 times and then answers 503.
      // Other suites write to the same tables at the same time, so retry the whole request a few
      // times before treating a 503 as the result. A rolled-back request leaves nothing behind.
      let response: Response;
      let text: string;
      for (let attempt = 1; ; attempt += 1) {
        response = await fetch(`${base}${options.path}`, {
          method: options.method,
          headers,
          ...(options.form !== undefined
            ? { body: options.form }
            : options.body !== undefined
              ? { body: JSON.stringify(options.body) }
              : {}),
        });
        text = await response.text();
        if (
          response.status !== 503 ||
          !text.includes("UPSTREAM_UNAVAILABLE") ||
          attempt >= 5
        ) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
      }
      let json: Record<string, unknown> = {};
      if (
        text !== "" &&
        (response.headers.get("content-type") ?? "").includes("json")
      ) {
        json = JSON.parse(text) as Record<string, unknown>;
      }
      const reply: Reply = {
        status: response.status,
        headers: response.headers,
        text,
        json,
      };
      for (const observer of observers) {
        await observer(options.method, options.path, reply);
      }
      return reply;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const orgs = h.orgIds;
      const q = (sql: string, values: unknown[]) => h.admin.query(sql, values);
      await q(
        "DELETE FROM organization.storefront_designation WHERE location_id IN (SELECT id FROM organization.location WHERE organization_id = ANY($1::uuid[]))",
        [orgs],
      );
      for (const table of [
        "consent_record",
        "location_public",
        "location_private",
        "location",
        "service_area",
        "capability_version",
        "private_contact",
        "invitation",
      ]) {
        await q(
          `DELETE FROM organization.${table} WHERE organization_id = ANY($1::uuid[])`,
          [orgs],
        );
      }
      await q(
        "DELETE FROM organization.verification_document WHERE verification_case_id IN (SELECT id FROM organization.verification_case WHERE organization_id = ANY($1::uuid[]))",
        [orgs],
      );
      await q(
        "DELETE FROM organization.verification_case WHERE organization_id = ANY($1::uuid[])",
        [orgs],
      );
      const patterns = actors.map((a) => `%${a}%`);
      await q(
        "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[]) OR payload->'payload'->>'actor' LIKE ANY($2::text[])",
        [orgs, patterns],
      );
      await q(
        "DELETE FROM organization.audit_event WHERE action = 'location.private_read' AND metadata->>'organizationId' = ANY($1::text[])",
        [orgs],
      );
      await q(
        "DELETE FROM organization.audit_event WHERE actor LIKE ANY($1::text[])",
        [patterns],
      );
      await q(
        "DELETE FROM organization.account_status WHERE user_id = ANY($1::text[])",
        [actors],
      );
      await q(
        "DELETE FROM organization.platform_role_assignment WHERE user_id = ANY($1::text[])",
        [actors],
      );
      await q(
        "DELETE FROM organization.idempotency_record WHERE user_id = ANY($1::text[])",
        [actors],
      );
      await composition.close();
      await h.close();
    },
  };
  return api;
}

export interface ScenarioResult {
  readonly orgA: string;
  readonly orgB: string;
  readonly users: Readonly<Record<string, string>>;
}

function ok(
  reply: Reply,
  expected: number | readonly number[],
  what: string,
): Reply {
  const accepted = typeof expected === "number" ? [expected] : expected;
  assert.ok(
    accepted.includes(reply.status),
    `${what}: expected ${accepted.join("/")}, got ${reply.status} ${reply.text.slice(0, 300)}`,
  );
  return reply;
}

/**
 * Drives every route in openapi.yaml once with a valid request, so each operation has a success
 * response. Organization A ends VERIFIED, organization B ends REJECTED. Every one of the eleven
 * events is emitted (MembershipChanged for add, role change, remove and leave).
 */
export async function runScenario(c: ContractApp): Promise<ScenarioResult> {
  const adminA = randomUUID();
  const adminB = randomUUID();
  const invitee1 = randomUUID();
  const invitee2 = randomUUID();
  const toggled = randomUUID();
  const outsider = randomUUID();
  c.actors.push(adminA, adminB, invitee1, invitee2, toggled, outsider);
  const reviewer = c.platformAdmin;
  const { call } = c;
  const O = "/api/v1/organizations";

  // Organizations
  const body = {
    organizationType: "NGO",
    legalName: `Legal ${c.h.tag}`,
    displayName: `Display ${c.h.tag}`,
    publicLabel: "Contract label",
    description: "Contract test organization",
  };
  const key = { "idempotency-key": randomUUID() };
  const reg = ok(
    await call({ as: adminA, method: "POST", path: O, body, headers: key }),
    201,
    "register",
  );
  const orgA = reg.json["id"] as string;
  c.h.orgIds.push(orgA);
  ok(
    await call({ as: adminA, method: "POST", path: O, body, headers: key }),
    [200, 201],
    "register replay",
  );
  ok(await call({ as: adminA, method: "GET", path: O }), 200, "list mine");
  const read = ok(
    await call({ as: adminA, method: "GET", path: `${O}/${orgA}` }),
    200,
    "get org",
  );
  ok(
    await call({
      as: adminA,
      method: "PATCH",
      path: `${O}/${orgA}/profile`,
      body: {
        expectedVersion: read.json["aggregateVersion"],
        displayName: `Renamed ${c.h.tag}`,
      },
    }),
    200,
    "update profile",
  );

  // Contacts
  const contact = ok(
    await call({
      as: adminA,
      method: "POST",
      path: `${O}/${orgA}/contacts`,
      body: {
        name: "Contact One",
        phone: "+911234567890",
        email: "one@example.org",
      },
    }),
    201,
    "create contact",
  );
  ok(
    await call({ as: adminA, method: "GET", path: `${O}/${orgA}/contacts` }),
    200,
    "list contacts",
  );
  ok(
    await call({
      as: adminA,
      method: "PATCH",
      path: `${O}/${orgA}/contacts/${contact.json["id"]}`,
      body: { name: "Contact Renamed" },
    }),
    200,
    "update contact",
  );
  ok(
    await call({
      as: adminA,
      method: "DELETE",
      path: `${O}/${orgA}/contacts/${contact.json["id"]}`,
    }),
    [200, 204],
    "delete contact",
  );
  ok(
    await call({
      as: adminA,
      method: "POST",
      path: `${O}/${orgA}/contacts`,
      body: {
        name: "Contact Two",
        phone: "+911234567891",
        email: "two@example.org",
      },
    }),
    201,
    "create second contact",
  );

  // Locations
  const loc = ok(
    await call({
      as: adminA,
      method: "POST",
      path: `${O}/${orgA}/locations`,
      body: {
        exactAddress: "1 Test Road, Ahmedabad",
        exactLat: 23.0225,
        exactLng: 72.5714,
        publicLabel: "Main kitchen",
      },
    }),
    201,
    "create location",
  );
  const locationId = loc.json["locationId"] as string;
  ok(
    await call({ as: adminA, method: "GET", path: `${O}/${orgA}/locations` }),
    200,
    "list locations",
  );
  ok(
    await call({
      as: adminA,
      method: "PUT",
      path: `${O}/${orgA}/locations/${locationId}`,
      body: {
        exactAddress: "2 Test Road, Ahmedabad",
        exactLat: 23.03,
        exactLng: 72.58,
        publicLabel: "Main kitchen",
      },
    }),
    200,
    "replace location",
  );
  ok(
    await call({
      as: adminA,
      method: "GET",
      path: `${O}/${orgA}/locations/${locationId}/private`,
    }),
    200,
    "private location",
  );
  ok(
    await call({
      as: adminA,
      method: "PUT",
      path: `${O}/${orgA}/locations/${locationId}/storefront-designation`,
      body: { consent: true },
    }),
    200,
    "designate storefront",
  );
  ok(
    await call({
      as: adminA,
      method: "DELETE",
      path: `${O}/${orgA}/locations/${locationId}/storefront-designation`,
    }),
    [200, 204],
    "revoke storefront",
  );

  // Service areas
  const radius = (radiusMeters: number) => ({
    kind: "RADIUS",
    center: { lat: 23.0225, lng: 72.5714 },
    radiusMeters,
  });
  const area = ok(
    await call({
      as: adminA,
      method: "POST",
      path: `${O}/${orgA}/service-areas`,
      body: radius(5000),
    }),
    201,
    "create service area",
  );
  const areaId = area.json["serviceAreaId"] as string;
  ok(
    await call({
      as: adminA,
      method: "GET",
      path: `${O}/${orgA}/service-areas`,
    }),
    200,
    "list service areas",
  );
  const replaced = ok(
    await call({
      as: adminA,
      method: "PUT",
      path: `${O}/${orgA}/service-areas/${areaId}`,
      body: {
        kind: "POLYGON",
        vertices: [
          { lat: 23.0, lng: 72.5 },
          { lat: 23.0, lng: 72.6 },
          { lat: 23.1, lng: 72.55 },
        ],
      },
    }),
    200,
    "replace service area",
  );
  ok(
    await call({
      as: adminA,
      method: "POST",
      path: `${O}/${orgA}/service-areas`,
      body: radius(2000),
    }),
    201,
    "create second service area",
  );
  ok(
    await call({
      as: adminA,
      method: "DELETE",
      path: `${O}/${orgA}/service-areas/${replaced.json["serviceAreaId"] ?? areaId}`,
    }),
    [200, 204],
    "delete service area",
  );

  // Capabilities
  ok(
    await call({
      as: adminA,
      method: "GET",
      path: `${O}/${orgA}/capabilities`,
    }),
    200,
    "capabilities (none)",
  );
  ok(
    await call({
      as: adminA,
      method: "PUT",
      path: `${O}/${orgA}/capabilities`,
      body: { expectedVersion: 0, codes: ["COLD_STORAGE", "HOT_MEALS"] },
    }),
    200,
    "replace capabilities",
  );
  ok(
    await call({
      as: adminA,
      method: "GET",
      path: `${O}/${orgA}/capabilities`,
    }),
    200,
    "capabilities",
  );
  ok(
    await call({
      as: adminA,
      method: "GET",
      path: `${O}/${orgA}/capabilities/versions`,
    }),
    200,
    "capability versions",
  );

  // Invitations and members
  const inv1 = ok(
    await call({
      as: adminA,
      method: "POST",
      path: `${O}/${orgA}/invitations`,
      body: { role: "NGO_STAFF" },
    }),
    201,
    "create invitation",
  );
  ok(
    await call({ as: adminA, method: "GET", path: `${O}/${orgA}/invitations` }),
    200,
    "list invitations",
  );
  const spare = ok(
    await call({
      as: adminA,
      method: "POST",
      path: `${O}/${orgA}/invitations`,
      body: { role: "NGO_STAFF" },
    }),
    201,
    "create spare invitation",
  );
  ok(
    await call({
      as: adminA,
      method: "DELETE",
      path: `${O}/${orgA}/invitations/${spare.json["invitationId"]}`,
    }),
    [200, 204],
    "revoke invitation",
  );
  const accepted = ok(
    await call({
      as: invitee1,
      method: "POST",
      path: `${O}/invitations/accept`,
      body: { code: inv1.json["code"] },
    }),
    [200, 201],
    "accept invitation",
  );
  const membershipId = accepted.json["membershipId"] as string;
  ok(
    await call({ as: adminA, method: "GET", path: `${O}/${orgA}/members` }),
    200,
    "list members",
  );
  ok(
    await call({
      as: adminA,
      method: "PATCH",
      path: `${O}/${orgA}/members/${membershipId}`,
      body: { role: "NGO_ADMIN" },
    }),
    200,
    "change role",
  );
  ok(
    await call({
      as: adminA,
      method: "DELETE",
      path: `${O}/${orgA}/members/${membershipId}`,
    }),
    [200, 204],
    "remove member",
  );
  const inv2 = ok(
    await call({
      as: adminA,
      method: "POST",
      path: `${O}/${orgA}/invitations`,
      body: { role: "NGO_STAFF" },
    }),
    201,
    "create second invitation",
  );
  ok(
    await call({
      as: invitee2,
      method: "POST",
      path: `${O}/invitations/accept`,
      body: { code: inv2.json["code"] },
    }),
    [200, 201],
    "accept second invitation",
  );
  ok(
    await call({
      as: invitee2,
      method: "POST",
      path: `${O}/${orgA}/members/me/leave`,
    }),
    [200, 204],
    "leave organization",
  );

  // Verification of organization A
  const casesPath = `${O}/${orgA}/verification-cases`;
  const upload = (caseId: string, org: string, as: string) => {
    const form = new FormData();
    form.append("documentType", DOCUMENT_TYPE);
    form.append(
      "file",
      new Blob([new Uint8Array(pdfBytes())], { type: "application/pdf" }),
      "client-name.pdf",
    );
    return call({
      as,
      method: "POST",
      path: `${O}/${org}/verification-cases/${caseId}/documents`,
      form,
    });
  };
  const opened = ok(
    await call({ as: adminA, method: "POST", path: casesPath }),
    201,
    "open case",
  );
  const caseA = opened.json["id"] as string;
  const doc = ok(await upload(caseA, orgA, adminA), 201, "upload document");
  const extra = ok(
    await upload(caseA, orgA, adminA),
    201,
    "upload extra document",
  );
  ok(
    await call({
      as: adminA,
      method: "DELETE",
      path: `${casesPath}/${caseA}/documents/${extra.json["id"]}`,
    }),
    204,
    "delete document",
  );
  ok(
    await call({
      as: adminA,
      method: "GET",
      path: `${casesPath}/${caseA}/documents/${doc.json["id"]}/access`,
    }),
    200,
    "own document access",
  );
  ok(
    await call({
      as: adminA,
      method: "POST",
      path: `${casesPath}/${caseA}/submit`,
    }),
    200,
    "submit case",
  );
  ok(
    await call({ as: adminA, method: "GET", path: casesPath }),
    200,
    "list org cases",
  );
  ok(
    await call({
      as: reviewer,
      method: "GET",
      path: "/api/v1/verification-cases",
    }),
    200,
    "review queue",
  );
  ok(
    await call({
      as: reviewer,
      method: "POST",
      path: `/api/v1/verification-cases/${caseA}/start-review`,
    }),
    200,
    "start review",
  );
  ok(
    await call({
      as: reviewer,
      method: "GET",
      path: `/api/v1/verification-cases/${caseA}/private-contacts?purpose=VERIFICATION_REVIEW`,
    }),
    200,
    "review contacts",
  );
  ok(
    await call({
      as: reviewer,
      method: "GET",
      path: `/api/v1/verification-cases/${caseA}/documents/${doc.json["id"]}/access`,
    }),
    200,
    "review document access",
  );
  ok(
    await call({
      as: reviewer,
      method: "POST",
      path: `/api/v1/verification-cases/${caseA}/approve`,
    }),
    200,
    "approve",
  );

  // Public profile (VERIFIED only), status, audit
  ok(
    await call({
      as: outsider,
      method: "GET",
      path: `${O}/${orgA}/public-profile`,
    }),
    200,
    "public profile",
  );
  const reason = { reason: "Contract test reason" };
  ok(
    await call({
      as: reviewer,
      method: "POST",
      path: `${O}/${orgA}/suspend`,
      body: reason,
    }),
    200,
    "suspend",
  );
  ok(
    await call({
      as: reviewer,
      method: "POST",
      path: `${O}/${orgA}/reactivate`,
      body: reason,
    }),
    200,
    "reactivate",
  );
  ok(
    await call({
      as: reviewer,
      method: "GET",
      path: `${O}/${orgA}/status-history`,
    }),
    200,
    "status history (platform)",
  );
  ok(
    await call({
      as: adminA,
      method: "GET",
      path: `${O}/${orgA}/status-history`,
    }),
    200,
    "status history (admin)",
  );
  ok(
    await call({
      as: reviewer,
      method: "GET",
      path: `${O}/${orgA}/audit-events`,
    }),
    200,
    "audit (platform)",
  );
  ok(
    await call({
      as: adminA,
      method: "GET",
      path: `${O}/${orgA}/audit-events?limit=1`,
    }),
    200,
    "audit (admin)",
  );

  // Organization B: rejected
  const regB = ok(
    await call({
      as: adminB,
      method: "POST",
      path: O,
      body: {
        ...body,
        legalName: `Legal B ${c.h.tag}`,
        displayName: `Display B ${c.h.tag}`,
      },
      headers: { "idempotency-key": randomUUID() },
    }),
    201,
    "register B",
  );
  const orgB = regB.json["id"] as string;
  c.h.orgIds.push(orgB);
  const openedB = ok(
    await call({
      as: adminB,
      method: "POST",
      path: `${O}/${orgB}/verification-cases`,
    }),
    201,
    "open case B",
  );
  const caseB = openedB.json["id"] as string;
  ok(await upload(caseB, orgB, adminB), 201, "upload document B");
  ok(
    await call({
      as: adminB,
      method: "POST",
      path: `${O}/${orgB}/verification-cases/${caseB}/submit`,
    }),
    200,
    "submit B",
  );
  ok(
    await call({
      as: reviewer,
      method: "POST",
      path: `/api/v1/verification-cases/${caseB}/start-review`,
    }),
    200,
    "start review B",
  );
  ok(
    await call({
      as: reviewer,
      method: "POST",
      path: `/api/v1/verification-cases/${caseB}/reject`,
      body: reason,
    }),
    200,
    "reject B",
  );

  // Accounts
  ok(
    await call({
      as: reviewer,
      method: "POST",
      path: `${O}/accounts/${toggled}/disable`,
      body: reason,
    }),
    [200, 204],
    "disable account",
  );
  ok(
    await call({
      as: reviewer,
      method: "POST",
      path: `${O}/accounts/${toggled}/enable`,
      body: reason,
    }),
    [200, 204],
    "enable account",
  );

  // Internal
  const internal = "/internal/v1";
  ok(
    await call({
      service: true,
      method: "GET",
      path: `${internal}/users/${adminA}/membership-snapshot`,
    }),
    200,
    "membership snapshot",
  );
  ok(
    await call({
      service: true,
      method: "GET",
      path: `${internal}/organizations/snapshots?limit=5`,
    }),
    200,
    "snapshots",
  );
  ok(
    await call({
      service: true,
      method: "GET",
      path: `${internal}/organizations/${orgA}/memberships/${adminA}`,
    }),
    200,
    "membership check",
  );
  ok(
    await call({
      service: true,
      method: "GET",
      path: `${internal}/organizations/${orgA}/eligibility-snapshot?userId=${adminA}`,
    }),
    200,
    "eligibility snapshot",
  );
  ok(
    await call({
      service: true,
      method: "GET",
      path: `${internal}/organizations/${orgA}/private-location?locationId=${locationId}&purposeRef=contract-purpose-1`,
    }),
    200,
    "private location (internal)",
  );

  // Operations
  ok(await call({ method: "GET", path: "/health" }), 200, "health");
  ok(await call({ method: "GET", path: "/ready" }), 200, "ready");
  ok(await call({ method: "GET", path: "/metrics" }), 200, "metrics");
  ok(await call({ method: "GET", path: `${O}/ping` }), 200, "ping");

  return {
    orgA,
    orgB,
    users: { adminA, adminB, invitee1, invitee2, toggled, outsider, reviewer },
  };
}
