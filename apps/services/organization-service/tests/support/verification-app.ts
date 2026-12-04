import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { createVerificationDocumentAccess } from "../../src/modules/organization/application/verification-document-access.ts";
import { createVerificationReviewContacts } from "../../src/modules/organization/application/verification-review-contacts.ts";
import { createVerificationWorkflow } from "../../src/modules/organization/application/verification-workflow.ts";
import type { OrganizationPolicyConfig } from "../../src/modules/organization/infrastructure/policy/policy-config.ts";
import { SharpImageSanitizer } from "../../src/modules/organization/infrastructure/storage/image-sanitizer.ts";
import { InMemoryDocumentStorage } from "../../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createVerificationRouter } from "../../src/modules/organization/presentation/routes/verification.router.ts";
import { createHarness, type Harness } from "../integration/harness.ts";
import { pdfBytes } from "./verification-fixtures.ts";

// Shared app for the PL-003 task 10.5 verification tests: real router, unit of work, repositories,
// audit and outbox writers, the real Sharp sanitizer, and the in-memory storage double. Policy values
// are TEST-ONLY (OD-01, OD-02, OD-12 are unset by the Product Owner).

export const TYPE = "REGISTRATION_CERT";
export const TTL = 120;
export const TEST_POLICY: OrganizationPolicyConfig = {
  verificationAllowedContentTypes: [
    "image/jpeg",
    "image/png",
    "application/pdf",
  ],
  verificationMaxDocumentBytes: 100_000,
  verificationDocumentRequirements: { NGO: [TYPE] },
  storageSignedUrlTtlSeconds: TTL,
};
export const REASON = "Registration number could not be matched";

export type Reply = {
  status: number;
  json: Record<string, any>;
  cacheControl: string | null;
};

export interface VerificationApp {
  readonly h: Harness;
  policy: OrganizationPolicyConfig;
  storage: InMemoryDocumentStorage;
  readonly cleanupFailures: string[];
  /** Runs once, just before the second unit-of-work call of the next request (the commit). */
  beforeCommit: (() => Promise<void>) | undefined;
  resetUowCalls(): void;
  readonly reviewer: string;
  readonly reviewer2: string;
  readonly conflicted: string;
  readonly plainUser: string;
  call(
    method: string,
    path: string,
    sub: string,
    body?: unknown,
  ): Promise<Reply>;
  upload(
    org: string,
    caseId: string,
    sub: string,
    file: { bytes: Buffer; type: string } | undefined,
    documentType?: string | null,
  ): Promise<Reply>;
  /** New NGO with an opened DRAFT case, optionally holding the required PDF. */
  draft(withDocument?: boolean): Promise<{
    admin: string;
    org: string;
    caseId: string;
    documentId?: string;
  }>;
  submit(org: string, caseId: string, sub: string): Promise<Reply>;
  submitted(): Promise<{ admin: string; org: string; caseId: string }>;
  review(
    action: "start-review" | "approve" | "reject",
    caseId: string,
    sub: string,
    body?: unknown,
  ): Promise<Reply>;
  rows(sql: string, values?: unknown[]): Promise<Array<Record<string, any>>>;
  caseRow(id: string): Promise<{
    status: string;
    reviewer_user_id: string | null;
    decision_reason: string | null;
  }>;
  orgStatus(id: string): Promise<string>;
  events(org: string, type: string): Promise<Array<Record<string, any>>>;
  history(org: string): Promise<Array<Record<string, any>>>;
  docCount(caseId: string): Promise<number>;
  close(): Promise<void>;
}

export const code = (r: Reply): string => r.json["error"]?.code as string;
export const casesPath = (org: string): string =>
  `/api/v1/organizations/${org}/verification-cases`;

export async function createVerificationApp(): Promise<VerificationApp> {
  const h = await createHarness();
  const provider = await TestAuthProvider.create();
  const reviewer = randomUUID();
  const reviewer2 = randomUUID();
  const conflicted = randomUUID();
  const plainUser = randomUUID();
  const platform = [reviewer, reviewer2, conflicted];
  const actors: string[] = [reviewer, reviewer2, conflicted, plainUser];
  for (const user of platform) {
    await h.admin.query(
      "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
      [user],
    );
  }

  let uowCalls = 0;
  const state = {
    policy: TEST_POLICY as OrganizationPolicyConfig,
    storage: new InMemoryDocumentStorage(),
    beforeCommit: undefined as (() => Promise<void>) | undefined,
  };
  const cleanupFailures: string[] = [];
  const uow = {
    run: async <T>(work: Parameters<typeof h.uow.run<T>>[0]): Promise<T> => {
      uowCalls += 1;
      if (uowCalls === 2 && state.beforeCommit !== undefined) {
        const hook = state.beforeCommit;
        state.beforeCommit = undefined;
        await hook();
      }
      return h.uow.run(work);
    },
    asCommonUnitOfWork: () => h.uow.asCommonUnitOfWork(),
  };
  const storageProxy = new Proxy({} as InMemoryDocumentStorage, {
    get: (_t, prop) => {
      const target = state.storage as unknown as Record<PropertyKey, unknown>;
      const value = target[prop];
      return typeof value === "function"
        ? (value as (...a: unknown[]) => unknown).bind(state.storage)
        : value;
    },
  });
  const verification = createVerificationWorkflow({
    uow,
    storage: storageProxy,
    sanitizer: new SharpImageSanitizer(),
    policy: () => state.policy,
    onStorageCleanupFailure: (key) => cleanupFailures.push(key),
  });
  const documentAccess = createVerificationDocumentAccess({
    uow: h.uow,
    storage: storageProxy,
    policy: () => state.policy,
  });
  const app = express();
  app.use(correlationIdMiddleware());
  app.use(
    createVerificationRouter({
      auth: {
        authProvider: provider,
        accounts: {
          findForInternal: (userId: string) =>
            h.uow.run(({ repositories }) =>
              repositories.accountStatus.findForInternal(userId),
            ),
        },
      },
      memberships: {
        findActiveMembership: (organizationId, userId) =>
          h.uow.run(async ({ repositories }) => {
            const membership =
              await repositories.memberships.findActiveForInternal(
                organizationId,
                userId,
              );
            if (membership === null) return null;
            const org =
              await repositories.organizations.findByIdForInternal(
                organizationId,
              );
            return org === null
              ? null
              : { role: membership.role, organizationStatus: org.status };
          }),
      },
      denialAudit: createDenialAuditRecorder(h.uow),
      verification,
      documentAccess,
      reviewContacts: createVerificationReviewContacts({ uow: h.uow }),
      platformRoles: {
        isPlatformAdminForInternal: (userId: string) =>
          h.uow.run(({ repositories }) =>
            repositories.platformRoles.isPlatformAdminForInternal(userId),
          ),
      },
    }),
  );
  app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const rows = async (sql: string, values: unknown[] = []) =>
    (await h.admin.query(sql, values)).rows as Array<Record<string, any>>;

  const api: VerificationApp = {
    h,
    get policy() {
      return state.policy;
    },
    set policy(value) {
      state.policy = value;
    },
    get storage() {
      return state.storage;
    },
    set storage(value) {
      state.storage = value;
    },
    get beforeCommit() {
      return state.beforeCommit;
    },
    set beforeCommit(value) {
      state.beforeCommit = value;
    },
    resetUowCalls: () => {
      uowCalls = 0;
    },
    cleanupFailures,
    reviewer,
    reviewer2,
    conflicted,
    plainUser,
    async call(method, path, sub, body) {
      const token = await provider.issueToken({ sub });
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return {
        status: response.status,
        json: (text ? JSON.parse(text) : {}) as Record<string, any>,
        cacheControl: response.headers.get("cache-control"),
      };
    },
    async upload(org, caseId, sub, file, documentType = TYPE) {
      const token = await provider.issueToken({ sub });
      const form = new FormData();
      if (documentType !== null) form.append("documentType", documentType);
      if (file !== undefined) {
        form.append(
          "file",
          new Blob([new Uint8Array(file.bytes)], { type: file.type }),
          "client-name.bin",
        );
      }
      const response = await fetch(
        `${base}${casesPath(org)}/${caseId}/documents`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: form,
        },
      );
      return {
        status: response.status,
        json: (await response.json()) as Record<string, any>,
        cacheControl: response.headers.get("cache-control"),
      };
    },
    async draft(withDocument = true) {
      const admin = randomUUID();
      actors.push(admin);
      const org = await h.newOrganization(admin, "NGO");
      const opened = await api.call("POST", casesPath(org), admin);
      assert.equal(opened.status, 201, JSON.stringify(opened.json));
      const caseId = opened.json["id"] as string;
      if (!withDocument) return { admin, org, caseId };
      const up = await api.upload(org, caseId, admin, {
        bytes: pdfBytes(),
        type: "application/pdf",
      });
      assert.equal(up.status, 201, JSON.stringify(up.json));
      return { admin, org, caseId, documentId: up.json["id"] as string };
    },
    submit: (org, caseId, sub) =>
      api.call("POST", `${casesPath(org)}/${caseId}/submit`, sub),
    async submitted() {
      const d = await api.draft();
      const r = await api.submit(d.org, d.caseId, d.admin);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return d;
    },
    review: (action, caseId, sub, body) =>
      api.call(
        "POST",
        `/api/v1/verification-cases/${caseId}/${action}`,
        sub,
        action === "reject" ? (body ?? { reason: REASON }) : undefined,
      ),
    rows,
    async caseRow(id) {
      return (
        await rows(
          "SELECT status, reviewer_user_id, decision_reason FROM organization.verification_case WHERE id = $1",
          [id],
        )
      )[0] as {
        status: string;
        reviewer_user_id: string | null;
        decision_reason: string | null;
      };
    },
    async orgStatus(id) {
      return (
        await rows(
          "SELECT status FROM organization.organization WHERE id = $1",
          [id],
        )
      )[0]?.["status"] as string;
    },
    events: (org, type) =>
      rows(
        "SELECT payload FROM organization.outbox WHERE payload->>'aggregateId' = $1 AND event_type = $2 ORDER BY created_at",
        [org, type],
      ),
    history: (org) =>
      rows(
        "SELECT from_status, to_status, reason, actor_user_id FROM organization.status_history WHERE organization_id = $1 ORDER BY occurred_at, id",
        [org],
      ),
    async docCount(caseId) {
      return (
        await rows(
          "SELECT count(*)::int AS n FROM organization.verification_document WHERE verification_case_id = $1",
          [caseId],
        )
      )[0]?.["n"] as number;
    },
    async close() {
      server.close();
      const orgs = h.orgIds;
      await h.admin.query(
        "DELETE FROM organization.private_contact WHERE organization_id = ANY($1::uuid[])",
        [orgs],
      );
      await h.admin.query(
        "DELETE FROM organization.verification_document WHERE verification_case_id IN (SELECT id FROM organization.verification_case WHERE organization_id = ANY($1::uuid[]))",
        [orgs],
      );
      await h.admin.query(
        "DELETE FROM organization.verification_case WHERE organization_id = ANY($1::uuid[])",
        [orgs],
      );
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->>'aggregateId' = ANY($1::text[])",
        [orgs],
      );
      await h.admin.query(
        "DELETE FROM organization.outbox WHERE payload->'payload'->>'actor' = ANY($1::text[])",
        [actors],
      );
      await h.admin.query(
        "DELETE FROM organization.audit_event WHERE actor = ANY($1::text[])",
        [actors],
      );
      await h.admin.query(
        "DELETE FROM organization.platform_role_assignment WHERE user_id = ANY($1::text[])",
        [platform],
      );
      await h.close();
    },
  };
  return api;
}
