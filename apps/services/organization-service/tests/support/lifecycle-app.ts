import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { TestAuthProvider, loadConfig } from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import { buildOrganizationComposition } from "../../src/composition.ts";
import type { OrganizationComposition } from "../../src/composition.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { InMemoryDocumentStorage } from "../../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { buildDependencyChecks } from "../../src/observability/dependency-checks.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { RT_URL } from "../integration/db.ts";
import type { Harness } from "../integration/harness.ts";
import { FakeImageSanitizer, pdfBytes } from "./verification-fixtures.ts";

// Shared setup for the PL-003 task 15.3 lifecycle suites. The production composition root (task 14.1)
// mounted through createApp on the real unit of work. The policy values below are TEST-ONLY
// configuration, not product defaults (OD-01, OD-03 are decided by the Product Owner).

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- test JSON bodies
export interface Reply {
  readonly status: number;
  readonly json: Json;
}

export const DOC_TYPE = "REGISTRATION_CERT";
export const INVITATION_LIFETIME_SECONDS = 3600;

export interface LifecycleApp {
  readonly provider: TestAuthProvider;
  call(
    sub: string,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<Reply>;
  uploadDocument(
    organizationId: string,
    caseId: string,
    sub: string,
  ): Promise<Reply>;
  close(): Promise<void>;
}

export async function startLifecycleApp(h: Harness): Promise<LifecycleApp> {
  const provider = await TestAuthProvider.create();
  const config = loadConfig(serviceConfigSchema, {
    SERVICE_NAME: "organization-service",
    PORT: "3001",
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    ORGANIZATION_DATABASE_URL: RT_URL as string,
    INVITATION_CODE_HASH_SECRET: "lifecycle-test-secret-0123456789abcdef",
    ORG_INVITATION_LIFETIME_SECONDS: String(INVITATION_LIFETIME_SECONDS),
    ORG_INVITATION_FAILED_ATTEMPT_LIMIT: "5",
    ORG_VERIFICATION_DOCUMENT_REQUIREMENTS: JSON.stringify({
      NGO: [DOC_TYPE],
      DONOR: [DOC_TYPE],
    }),
    ORG_VERIFICATION_ALLOWED_CONTENT_TYPES: "application/pdf",
    ORG_VERIFICATION_MAX_DOCUMENT_BYTES: "100000",
  });
  const { logger, metrics } = createObservability(config);
  const composition: OrganizationComposition = buildOrganizationComposition(
    config,
    logger,
    {
      authProvider: provider,
      prisma: h.prisma,
      storage: new InMemoryDocumentStorage(),
      sanitizer: new FakeImageSanitizer(),
    },
  );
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

  return {
    provider,
    async call(sub, method, path, body, headers = {}) {
      const token = await provider.issueToken({ sub });
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "x-correlation-id": `corr-${h.tag}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return {
        status: response.status,
        json: (text ? JSON.parse(text) : {}) as Json,
      };
    },
    async uploadDocument(organizationId, caseId, sub) {
      const token = await provider.issueToken({ sub });
      const form = new FormData();
      form.append("documentType", DOC_TYPE);
      form.append(
        "file",
        new Blob([new Uint8Array(pdfBytes())], { type: "application/pdf" }),
        "x.pdf",
      );
      const response = await fetch(
        `${base}/api/v1/organizations/${organizationId}/verification-cases/${caseId}/documents`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: form,
        },
      );
      return {
        status: response.status,
        json: (await response.json()) as Json,
      };
    },
    async close() {
      server.closeAllConnections();
      server.close();
      await composition.close();
    },
  };
}

/** Removes everything a lifecycle suite wrote as the runtime role, using the migration role. */
export async function cleanupLifecycle(
  h: Harness,
  actors: readonly string[],
): Promise<void> {
  const orgs = h.orgIds;
  const q = (sql: string, args: unknown[]) => h.admin.query(sql, args);
  await q(
    "DELETE FROM organization.verification_document WHERE verification_case_id IN (SELECT id FROM organization.verification_case WHERE organization_id = ANY($1::uuid[]))",
    [orgs],
  );
  await q(
    "DELETE FROM organization.verification_case WHERE organization_id = ANY($1::uuid[])",
    [orgs],
  );
  await q(
    "DELETE FROM organization.invitation WHERE organization_id = ANY($1::uuid[])",
    [orgs],
  );
  await q(
    "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
    [orgs],
  );
  await q(
    "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
    [actors],
  );
  await q(
    "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
    [actors],
  );
  await q(
    "DELETE FROM organization.idempotency_record WHERE user_id = ANY($1::text[])",
    [actors],
  );
  await q(
    "DELETE FROM organization.platform_role_assignment WHERE user_id = ANY($1::text[])",
    [actors],
  );
}

export interface Footprint {
  readonly memberships: number;
  readonly membershipHistory: number;
  readonly statusHistory: number;
  readonly outbox: number;
  readonly audit: number;
}

/** Row counts that a replayed or repeated request must leave unchanged. */
export async function footprint(
  h: Harness,
  organizationId: string,
  actors: readonly string[],
): Promise<Footprint> {
  const n = async (sql: string, args: unknown[]): Promise<number> =>
    (await h.admin.query(sql, args)).rows[0]?.["n"] as number;
  return {
    memberships: await n(
      "SELECT count(*)::int AS n FROM organization.membership WHERE organization_id = $1",
      [organizationId],
    ),
    membershipHistory: await n(
      "SELECT count(*)::int AS n FROM organization.membership_history WHERE organization_id = $1",
      [organizationId],
    ),
    statusHistory: await n(
      "SELECT count(*)::int AS n FROM organization.status_history WHERE organization_id = $1",
      [organizationId],
    ),
    outbox: await n(
      // Domain events only. Denied or failed attempts legitimately publish AuditEventRecorded; the
      // SUCCESS audit count below catches a duplicated success.
      "SELECT count(*)::int AS n FROM organization.outbox WHERE event_type <> 'AuditEventRecorded' AND (payload->>'aggregateId' = $1 OR payload->'payload'->>'actor' = ANY($2::text[]))",
      [organizationId, actors],
    ),
    audit: await n(
      "SELECT count(*)::int AS n FROM organization.audit_event WHERE actor = ANY($1::text[]) AND outcome = 'SUCCESS'",
      [actors],
    ),
  };
}
