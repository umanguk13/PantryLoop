import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  InMemoryServiceIdentityVerifier,
  TestAuthProvider,
  createLogger,
  loadConfig,
} from "@pantryloop/backend-common";
import { findPrivateData } from "@pantryloop/contracts";
import { createApp } from "../../src/app.ts";
import { buildOrganizationComposition } from "../../src/composition.ts";
import type { OrganizationComposition } from "../../src/composition.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { InMemoryDocumentStorage } from "../../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { ORGANIZATION_SERVICE_AUDIENCE } from "../../src/modules/organization/presentation/middleware/internal-auth.middleware.ts";
import {
  SCOPE_READ_MEMBERSHIP,
  SCOPE_READ_SNAPSHOT,
} from "../../src/modules/organization/presentation/routes/internal.router.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { RT_URL } from "../integration/db.ts";
import { createHarness, type Harness } from "../integration/harness.ts";
import { pdfBytes } from "../support/verification-fixtures.ts";

// PL-003 task 15.1. The fully composed service (src/app.ts + src/composition.ts) on the local
// PostGIS container. Only the token provider, the service-token verifier and document storage are
// doubles. Every response, log line, audit row and outbox row produced through this app is recorded
// so a test can scan them for private values.

export const PURPOSE = "STOREFRONT_ADDRESS_PUBLIC_DESIGNATION";
export const DOC_TYPE = "REGISTRATION_CERT";

/** Private sentinel values. None of them may appear outside an authorized read. */
export const SECRET = {
  phone: "+91 98765 43210",
  email: "ops.private@example.org",
  address: "Hiddenweg 12, 10115 Berlin",
  lat: "52.520008",
  lng: "13.404954",
  storeAddress: "Storefront Platz 7, 80331 Munich",
  storeLat: "48.137154",
  storeLng: "11.576124",
} as const;

export type Reply = {
  status: number;
  json: Record<string, any>;
  text: string;
  cache: string | null;
};

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly text: string;
}

export interface PrivacyApp {
  readonly h: Harness;
  readonly base: string;
  readonly storage: InMemoryDocumentStorage;
  readonly logs: string[];
  readonly responses: Recorded[];
  /** Invitation codes and signed URLs seen in authorized responses: forbidden everywhere else. */
  readonly issuedSecrets: Set<string>;
  readonly serviceToken: string;
  /** New random user id, tracked for audit/outbox lookup and cleanup. */
  user(): string;
  /** New platform administrator (reviewer). */
  reviewer(): Promise<string>;
  call(
    user: string,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<Reply>;
  upload(org: string, caseId: string, user: string): Promise<Reply>;
  internal(path: string, token?: string): Promise<Reply>;
  /** Registers an organization through the API and tracks it for cleanup. */
  register(user: string, type: "NGO" | "DONOR", tag: string): Promise<string>;
  /** Audit rows, outbox rows, logs and error bodies produced so far. */
  captured(): Promise<{
    logs: string[];
    audit: Array<Record<string, unknown>>;
    outbox: Array<Record<string, unknown>>;
    errors: Recorded[];
  }>;
  /** Fails if any private sentinel, issued code or signed URL is in the captured material. */
  assertNoLeaks(extra?: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

export async function startPrivacyApp(): Promise<PrivacyApp> {
  assert.ok(RT_URL);
  const h = await createHarness();
  const provider = await TestAuthProvider.create();
  const verifier = new InMemoryServiceIdentityVerifier();
  const serviceToken = `privacy-service-token-${randomUUID()}`;
  verifier.issue(serviceToken, {
    caller: "reservation-service",
    audience: ORGANIZATION_SERVICE_AUDIENCE,
    scopes: [SCOPE_READ_MEMBERSHIP, SCOPE_READ_SNAPSHOT],
    expiresAt: Date.now() + 600_000,
  });
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "organization-service",
    PORT: "3001",
    NODE_ENV: "test",
    LOG_LEVEL: "debug",
    ORGANIZATION_DATABASE_URL: RT_URL,
    // TEST-ONLY policy values. The Product Owner has not decided these (OD-01, OD-03, OD-08, OD-10..12).
    ORG_PUBLIC_COORDINATE_PRECISION_METERS: "500",
    ORG_INVITATION_LIFETIME_SECONDS: "3600",
    ORG_INVITATION_FAILED_ATTEMPT_LIMIT: "3",
    ORG_SERVICE_AREA_MAX_RADIUS_METERS: "50000",
    ORG_SERVICE_AREA_MAX_VERTICES: "20",
    ORG_SERVICE_AREA_MAX_PER_ORGANIZATION: "5",
    ORG_VERIFICATION_ALLOWED_CONTENT_TYPES:
      "image/jpeg,image/png,application/pdf",
    ORG_VERIFICATION_MAX_DOCUMENT_BYTES: "100000",
    ORG_VERIFICATION_DOCUMENT_REQUIREMENTS: JSON.stringify({
      NGO: [DOC_TYPE],
    }),
    ORG_CONSENT_POLICY_VERSIONS: JSON.stringify({
      [PURPOSE]: "test-consent-v1",
    }),
    STORAGE_SIGNED_URL_TTL_SECONDS: "120",
    INVITATION_CODE_HASH_SECRET: "privacy-test-secret-0123456789abcdefghij",
  });
  const logs: string[] = [];
  const logger = createLogger({
    service: "organization-service",
    level: "debug",
    write: (line) => logs.push(line),
  });
  const { metrics } = createObservability(config);
  const storage = new InMemoryDocumentStorage();
  const composition: OrganizationComposition = buildOrganizationComposition(
    config,
    logger,
    {
      authProvider: provider,
      serviceIdentityVerifier: verifier,
      storage,
      prisma: h.prisma,
    },
  );
  const app = createApp({
    config,
    logger,
    metrics,
    checks: [],
    isShuttingDown: () => false,
    organization: composition,
  });
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const users: string[] = [];
  const platform: string[] = [];
  const responses: Recorded[] = [];
  const issuedSecrets = new Set<string>();

  const record = async (
    method: string,
    path: string,
    res: Response,
  ): Promise<Reply> => {
    const text = await res.text();
    responses.push({ method, path, status: res.status, text });
    return {
      status: res.status,
      json: (text ? JSON.parse(text) : {}) as Record<string, any>,
      text,
      cache: res.headers.get("cache-control"),
    };
  };

  const api: PrivacyApp = {
    h,
    base,
    storage,
    logs,
    responses,
    issuedSecrets,
    serviceToken,
    user() {
      const id = randomUUID();
      users.push(id);
      return id;
    },
    async reviewer() {
      const id = api.user();
      platform.push(id);
      await h.admin.query(
        "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
        [id],
      );
      return id;
    },
    async call(user, method, path, body, headers = {}) {
      const token = await provider.issueToken({ sub: user });
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const reply = await record(method, path, res);
      // Authorized responses may carry these; from here on they are forbidden elsewhere.
      if (reply.status < 300) {
        const code: unknown = reply.json["code"];
        if (typeof code === "string" && code.length >= 8)
          issuedSecrets.add(code);
        const url: unknown = reply.json["url"];
        if (typeof url === "string") issuedSecrets.add(url);
      }
      return reply;
    },
    async upload(org, caseId, user) {
      const token = await provider.issueToken({ sub: user });
      const form = new FormData();
      form.append("documentType", DOC_TYPE);
      form.append(
        "file",
        new Blob([new Uint8Array(pdfBytes())], { type: "application/pdf" }),
        "client-name.bin",
      );
      const path = `/api/v1/organizations/${org}/verification-cases/${caseId}/documents`;
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: form,
      });
      return record("POST", path, res);
    },
    async internal(path, token = serviceToken) {
      const res = await fetch(`${base}${path}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      return record("GET", path, res);
    },
    async register(user, type, tag) {
      const created = await api.call(
        user,
        "POST",
        "/api/v1/organizations",
        {
          organizationType: type,
          legalName: `Legal ${tag}`,
          displayName: `Display ${tag}`,
        },
        { "idempotency-key": randomUUID() },
      );
      assert.equal(created.status, 201, created.text);
      const id = (created.json["id"] ??
        created.json["organizationId"]) as string;
      h.orgIds.push(id);
      return id;
    },
    async captured() {
      const audit = (
        await h.admin.query(
          "SELECT actor, action, resource, outcome, metadata FROM organization.audit_event WHERE actor = ANY($1::text[])",
          [users],
        )
      ).rows as Array<Record<string, unknown>>;
      const outbox = (
        await h.admin.query(
          "SELECT event_type, payload FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[]) OR payload->'payload'->>'actor' = ANY($2::text[])",
          [h.orgIds, users],
        )
      ).rows as Array<Record<string, unknown>>;
      return {
        logs,
        audit,
        outbox,
        errors: responses.filter((r) => r.status >= 400),
      };
    },
    async assertNoLeaks(extra = []) {
      const cap = await api.captured();
      const forbidden = [...Object.values(SECRET), ...issuedSecrets, ...extra];
      const sources: Array<[string, string]> = [
        ["logs", cap.logs.join("\n")],
        ["audit rows", JSON.stringify(cap.audit)],
        ["outbox events", JSON.stringify(cap.outbox)],
        ["error bodies", cap.errors.map((e) => e.text).join("\n")],
      ];
      for (const [label, text] of sources) {
        for (const value of forbidden) {
          assert.ok(
            !text.includes(value),
            `${label} contain a private value (${value.slice(0, 6)}...)`,
          );
        }
        // Exact coordinates in any numeric form near the sentinels.
        assert.ok(
          !/52\.5200\d*|13\.4049\d*/.test(text),
          `${label}: exact coordinate`,
        );
      }
      // Structural guard over structured material (no forbidden keys, no email or phone values).
      const structured: Array<[string, unknown]> = [
        ["outbox events", cap.outbox.map((r) => r["payload"])],
        ["audit metadata", cap.audit.map((r) => r["metadata"])],
        ["error bodies", cap.errors.map((e) => JSON.parse(e.text || "{}"))],
        ["logs", cap.logs.map((l) => JSON.parse(l))],
      ];
      for (const [label, value] of structured) {
        assert.deepEqual(
          findPrivateData(value),
          [],
          `${label} contain private-looking data`,
        );
      }
    },
    async close() {
      server.closeAllConnections();
      server.close();
      await composition.close();
      const orgs = h.orgIds;
      const q = (sql: string, values: unknown[]) => h.admin.query(sql, values);
      await q(
        "DELETE FROM organization.storefront_designation WHERE location_id IN (SELECT id FROM organization.location WHERE organization_id = ANY($1::uuid[]))",
        [orgs],
      );
      await q(
        "DELETE FROM organization.verification_document WHERE verification_case_id IN (SELECT id FROM organization.verification_case WHERE organization_id = ANY($1::uuid[]))",
        [orgs],
      );
      const tables = (
        await q(
          "SELECT table_name FROM information_schema.columns WHERE table_schema = 'organization' AND column_name = 'organization_id' AND table_name NOT IN ('audit_event','outbox','organization','membership','membership_history','status_history','public_profile','private_profile')",
          [],
        )
      ).rows.map((r) => r["table_name"] as string);
      for (let pass = 0; pass < 4; pass += 1) {
        for (const t of tables) {
          try {
            await q(
              `DELETE FROM organization."${t}" WHERE organization_id = ANY($1::uuid[])`,
              [orgs],
            );
          } catch {
            // A foreign key from a later table; the next pass retries.
          }
        }
      }
      await q(
        "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[]) OR payload->'payload'->>'actor' = ANY($2::text[])",
        [orgs, users],
      );
      await q(
        "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
        [users],
      );
      await q(
        "DELETE FROM organization.idempotency_record WHERE user_id = ANY($1::text[])",
        [users],
      );
      await q(
        "DELETE FROM organization.membership WHERE user_id = ANY($1::text[])",
        [users],
      );
      await q(
        "DELETE FROM organization.platform_role_assignment WHERE user_id = ANY($1::text[])",
        [platform],
      );
      await h.close();
    },
  };
  return api;
}

/** Locations body helper. */
export const privateLocation = {
  exactAddress: SECRET.address,
  exactLat: Number(SECRET.lat),
  exactLng: Number(SECRET.lng),
  publicLabel: "Private site",
};
export const storeLocation = {
  exactAddress: SECRET.storeAddress,
  exactLat: Number(SECRET.storeLat),
  exactLng: Number(SECRET.storeLng),
  publicLabel: "Storefront",
};

/** B's organization with every kind of private data, for the cross-tenant tests. */
export interface TenantB {
  org: string;
  admin: string;
  staff: string;
  contactId: string;
  privateLocationId: string;
  storeLocationId: string;
  invitationId: string;
  pendingCode: string;
  membershipId: string;
  caseId: string;
  documentId: string;
  serviceAreaId: string;
}

export async function buildTenantB(
  app: PrivacyApp,
  tag: string,
): Promise<TenantB> {
  const admin = app.user();
  const staff = app.user();
  const org = await app.register(admin, "NGO", `B-${tag}`);
  const o = `/api/v1/organizations/${org}`;

  const contact = await app.call(admin, "POST", `${o}/contacts`, {
    name: "Private Person",
    phone: SECRET.phone,
    email: SECRET.email,
  });
  assert.equal(contact.status, 201, contact.text);
  const privLoc = await app.call(
    admin,
    "POST",
    `${o}/locations`,
    privateLocation,
  );
  assert.equal(privLoc.status, 201, privLoc.text);
  const storeLoc = await app.call(
    admin,
    "POST",
    `${o}/locations`,
    storeLocation,
  );
  assert.equal(storeLoc.status, 201, storeLoc.text);
  const designated = await app.call(
    admin,
    "PUT",
    `${o}/locations/${storeLoc.json["locationId"]}/storefront-designation`,
    { consent: true },
  );
  assert.equal(designated.status, 200, designated.text);

  const area = await app.call(admin, "POST", `${o}/service-areas`, {
    kind: "RADIUS",
    center: { lat: 23.0225, lng: 72.5714 },
    radiusMeters: 5000,
  });
  assert.equal(area.status, 201, area.text);

  // Staff joins through an invitation; a second invitation stays pending.
  const joined = await app.call(admin, "POST", `${o}/invitations`, {
    role: "NGO_STAFF",
  });
  assert.equal(joined.status, 201, joined.text);
  const accepted = await app.call(
    staff,
    "POST",
    "/api/v1/organizations/invitations/accept",
    { code: joined.json["code"] },
  );
  assert.equal(accepted.status, 200, accepted.text);
  const pending = await app.call(admin, "POST", `${o}/invitations`, {
    role: "NGO_STAFF",
  });
  assert.equal(pending.status, 201, pending.text);

  const members = await app.call(admin, "GET", `${o}/members`);
  const staffRow = (members.json["members"] as Array<Record<string, any>>).find(
    (m) => m["userId"] === staff,
  );
  assert.ok(staffRow, members.text);

  const opened = await app.call(admin, "POST", `${o}/verification-cases`);
  assert.equal(opened.status, 201, opened.text);
  const caseId = opened.json["id"] as string;
  const up = await app.upload(org, caseId, admin);
  assert.equal(up.status, 201, up.text);

  return {
    org,
    admin,
    staff,
    contactId: contact.json["id"] as string,
    privateLocationId: privLoc.json["locationId"] as string,
    storeLocationId: storeLoc.json["locationId"] as string,
    invitationId: pending.json["invitationId"] as string,
    pendingCode: pending.json["code"] as string,
    membershipId: (staffRow["membershipId"] ?? staffRow["id"]) as string,
    caseId,
    documentId: up.json["id"] as string,
    serviceAreaId: area.json["id"] as string,
  };
}
