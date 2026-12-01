import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import {
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
} from "@pantryloop/backend-common";
import express from "express";
import { createVerificationWorkflow } from "../../src/modules/organization/application/verification-workflow.ts";
import type { OrganizationPolicyConfig } from "../../src/modules/organization/infrastructure/policy/policy-config.ts";
import { InMemoryDocumentStorage } from "../../src/modules/organization/infrastructure/storage/in-memory-storage.ts";
import { createDenialAuditRecorder } from "../../src/modules/organization/presentation/middleware/denial-audit.ts";
import { createVerificationRouter } from "../../src/modules/organization/presentation/routes/verification.router.ts";
import {
  FakeImageSanitizer,
  pdfBytes,
} from "../support/verification-fixtures.ts";
import { SKIP_REASON } from "./db.ts";
import { createHarness, type Harness } from "./harness.ts";

// PL-003 task 10.2 against PostGIS: FR-074 to FR-082, FR-085, FR-087, AC-014, AC-015, AC-016,
// AC-034. Real router, unit of work, repositories, audit writer and outbox writer. The policy values
// are TEST-ONLY (OD-01 and OD-02 are unset by the Product Owner); the first tests prove the unset
// state fails closed.
const TYPE = "REGISTRATION_CERT";
const TYPE_B = "TAX_CERT";
const TEST_POLICY: OrganizationPolicyConfig = {
  verificationAllowedContentTypes: ["application/pdf"],
  verificationMaxDocumentBytes: 100_000,
  verificationDocumentRequirements: { NGO: [TYPE], DONOR: [TYPE, TYPE_B] },
};
const REASON = "Registration number could not be matched";

describe(
  "verification submission, review queue and decisions",
  { skip: SKIP_REASON },
  () => {
    let h: Harness;
    let provider: TestAuthProvider;
    let server: Server;
    let base = "";
    let policy: OrganizationPolicyConfig = {};

    const reviewer = randomUUID();
    const reviewer2 = randomUUID();
    const conflicted = randomUUID();
    const plainUser = randomUUID();
    const outsider = randomUUID();
    const staff = randomUUID();
    const users = [reviewer, reviewer2, conflicted, plainUser, outsider, staff];
    const admins: string[] = [];

    before(async () => {
      h = await createHarness();
      provider = await TestAuthProvider.create();
      for (const user of [reviewer, reviewer2, conflicted]) {
        await h.admin.query(
          "INSERT INTO organization.platform_role_assignment (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')",
          [user],
        );
      }
      const verification = createVerificationWorkflow({
        uow: h.uow,
        storage: new InMemoryDocumentStorage(),
        sanitizer: new FakeImageSanitizer(),
        policy: () => policy,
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
          platformRoles: {
            isPlatformAdminForInternal: (userId: string) =>
              h.uow.run(({ repositories }) =>
                repositories.platformRoles.isPlatformAdminForInternal(userId),
              ),
          },
        }),
      );
      app.use(errorHandler(createLogger({ service: "test", level: "silent" })));
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.once("listening", resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    after(async () => {
      server?.close();
      if (h === undefined) return;
      const orgs = h.orgIds;
      const actors = [...users, ...admins];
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
        [users],
      );
      await h.close();
    });

    type Reply = {
      status: number;
      json: Record<string, any>;
      cacheControl: string | null;
    };
    async function call(
      method: string,
      path: string,
      sub: string,
      body?: unknown,
    ): Promise<Reply> {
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
    }
    const code = (r: Reply) => r.json["error"]?.code as string;
    const casesPath = (org: string) =>
      `/api/v1/organizations/${org}/verification-cases`;

    async function uploadDoc(
      org: string,
      caseId: string,
      sub: string,
      type = TYPE,
    ): Promise<Reply> {
      const token = await provider.issueToken({ sub });
      const form = new FormData();
      form.append("documentType", type);
      form.append(
        "file",
        new Blob([new Uint8Array(pdfBytes())], { type: "application/pdf" }),
        "x.pdf",
      );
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
    }

    /** New NGO with a DRAFT case holding the required document. */
    async function draft(
      type: "NGO" | "DONOR" = "NGO",
      docs: string[] = [TYPE],
    ) {
      const admin = randomUUID();
      admins.push(admin);
      const org = await h.newOrganization(admin, type);
      const opened = await call("POST", casesPath(org), admin);
      assert.equal(opened.status, 201, JSON.stringify(opened.json));
      const caseId = opened.json["id"] as string;
      for (const doc of docs) {
        const up = await uploadDoc(org, caseId, admin, doc);
        assert.equal(up.status, 201, JSON.stringify(up.json));
      }
      return { admin, org, caseId };
    }
    const submit = (org: string, caseId: string, sub: string) =>
      call("POST", `${casesPath(org)}/${caseId}/submit`, sub);
    async function submitted() {
      const d = await draft();
      const r = await submit(d.org, d.caseId, d.admin);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return d;
    }
    const review = (
      action: "start-review" | "approve" | "reject",
      caseId: string,
      sub: string,
      body?: unknown,
    ) =>
      call(
        "POST",
        `/api/v1/verification-cases/${caseId}/${action}`,
        sub,
        action === "reject" ? (body ?? { reason: REASON }) : undefined,
      );

    const rows = async (sql: string, values: unknown[] = []) =>
      (await h.admin.query(sql, values)).rows;
    const caseRow = async (id: string) =>
      (
        await rows(
          "SELECT status, reviewer_user_id, decision_reason, decided_at FROM organization.verification_case WHERE id = $1",
          [id],
        )
      )[0] as {
        status: string;
        reviewer_user_id: string | null;
        decision_reason: string | null;
        decided_at: Date | null;
      };
    const orgRow = async (id: string) =>
      (
        await rows(
          "SELECT status, aggregate_version FROM organization.organization WHERE id = $1",
          [id],
        )
      )[0] as {
        status: string;
        aggregate_version: number;
      };
    const events = async (org: string, type: string) =>
      (await rows(
        "SELECT payload FROM organization.outbox WHERE payload->>'aggregateId' = $1 AND event_type = $2 ORDER BY created_at",
        [org, type],
      )) as Array<{
        payload: { payload: Record<string, unknown> };
      }>;
    const history = (org: string) =>
      rows(
        "SELECT from_status, to_status, reason, actor_user_id FROM organization.status_history WHERE organization_id = $1 ORDER BY occurred_at, id",
        [org],
      );

    test("OD-01 unset: submit returns 503 POLICY_NOT_CONFIGURED and leaves the case DRAFT with no event", async () => {
      policy = TEST_POLICY;
      const d = await draft();
      policy = {};
      const r = await submit(d.org, d.caseId, d.admin);
      assert.equal(r.status, 503);
      assert.equal(code(r), "POLICY_NOT_CONFIGURED");
      assert.equal((await caseRow(d.caseId)).status, "DRAFT");
      assert.equal((await events(d.org, "VerificationSubmitted")).length, 0);

      // A policy that names no list for this organization type also fails closed.
      policy = {
        ...TEST_POLICY,
        verificationDocumentRequirements: { DONOR: [TYPE] },
      };
      const other = await submit(d.org, d.caseId, d.admin);
      assert.equal(other.status, 503);
      assert.equal(code(other), "POLICY_NOT_CONFIGURED");
      policy = TEST_POLICY;
    });

    test("FR-075: missing requirements give 422 naming codes only, and nothing is written", async () => {
      policy = TEST_POLICY;
      const d = await draft("DONOR", [TYPE]);
      const r = await submit(d.org, d.caseId, d.admin);
      assert.equal(r.status, 422);
      assert.equal(code(r), "VERIFICATION_REQUIREMENTS_NOT_MET");
      assert.deepEqual(r.json["error"].details, {
        missingRequirements: [TYPE_B],
      });
      assert.equal((await caseRow(d.caseId)).status, "DRAFT");
      assert.equal((await orgRow(d.org)).status, "PENDING");
      assert.equal((await events(d.org, "VerificationSubmitted")).length, 0);

      const empty = await draft("DONOR", []);
      const none = await submit(empty.org, empty.caseId, empty.admin);
      assert.deepEqual(none.json["error"].details, {
        missingRequirements: [TYPE, TYPE_B],
      });

      // Uploading the missing type makes the submission pass.
      assert.equal(
        (await uploadDoc(d.org, d.caseId, d.admin, TYPE_B)).status,
        201,
      );
      const ok = await submit(d.org, d.caseId, d.admin);
      assert.equal(ok.status, 200, JSON.stringify(ok.json));
    });

    test("submit: only an Admin_Role member, only a DRAFT case, only once", async () => {
      policy = TEST_POLICY;
      const d = await draft();
      await h.uow.run(({ repositories }) =>
        repositories.memberships.add(
          h.scopeFor(d.org, d.admin),
          staff,
          "NGO_STAFF",
        ),
      );
      assert.equal((await submit(d.org, d.caseId, staff)).status, 403);
      assert.equal((await submit(d.org, d.caseId, outsider)).status, 404);
      assert.equal((await submit(d.org, randomUUID(), d.admin)).status, 404);
      assert.equal((await submit(d.org, "not-a-uuid", d.admin)).status, 404);
      // Another organization's case named under the caller's organization reads as unknown.
      const foreign = await draft();
      assert.equal((await submit(d.org, foreign.caseId, d.admin)).status, 404);
      assert.equal((await caseRow(d.caseId)).status, "DRAFT");

      const first = await submit(d.org, d.caseId, d.admin);
      assert.equal(first.status, 200);
      assert.equal(first.cacheControl, "no-store");
      assert.equal(first.json["status"], "SUBMITTED");
      assert.equal(first.json["organizationStatus"], "PENDING");
      const again = await submit(d.org, d.caseId, d.admin);
      assert.equal(again.status, 409);
      assert.equal(code(again), "INVALID_STATE_TRANSITION");
      assert.equal((await events(d.org, "VerificationSubmitted")).length, 1);
    });

    test("FR-076: the queue is Platform_Admin only, stable, and pages by cursor without gaps or repeats", async () => {
      policy = TEST_POLICY;
      const created: string[] = [];
      for (let i = 0; i < 3; i += 1) created.push((await submitted()).caseId);
      const draftOnly = await draft();

      assert.equal(
        (await call("GET", "/api/v1/verification-cases", plainUser)).status,
        403,
      );
      assert.equal(
        (await call("GET", "/api/v1/verification-cases", draftOnly.admin))
          .status,
        403,
      );

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const query = `limit=2${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`;
        const page: Reply = await call(
          "GET",
          `/api/v1/verification-cases?${query}`,
          reviewer,
        );
        assert.equal(page.status, 200, JSON.stringify(page.json));
        assert.equal(page.cacheControl, "no-store");
        const items = page.json["items"] as Array<Record<string, any>>;
        assert.ok(items.length <= 2);
        for (const item of items) {
          assert.ok(["SUBMITTED", "IN_REVIEW"].includes(item["status"]));
          assert.equal("decisionReason" in item, false);
          seen.push(item["id"] as string);
        }
        cursor = page.json["nextCursor"] as string | null;
        pages += 1;
      } while (cursor !== null && pages < 500);
      assert.equal(new Set(seen).size, seen.length, "no repeats across pages");
      assert.ok(!seen.includes(draftOnly.caseId), "DRAFT cases are not queued");
      const mine = seen.filter((id) => created.includes(id));
      assert.deepEqual(mine, created, "creation order is kept");

      assert.equal(
        (await call("GET", "/api/v1/verification-cases?limit=0", reviewer))
          .status,
        400,
      );
      assert.equal(
        (await call("GET", "/api/v1/verification-cases?limit=abc", reviewer))
          .status,
        400,
      );
      assert.equal(
        (
          await call(
            "GET",
            "/api/v1/verification-cases?cursor=garbage",
            reviewer,
          )
        ).status,
        400,
      );
    });

    test("AC-014 / FR-077 / FR-078: start review records the Reviewer, approve verifies once with history, audit and one event", async () => {
      policy = TEST_POLICY;
      const d = await submitted();
      const before = await orgRow(d.org);

      // A decision before review starts is refused.
      const early = await review("approve", d.caseId, reviewer);
      assert.equal(early.status, 409);
      assert.equal(code(early), "INVALID_STATE_TRANSITION");

      const started = await review("start-review", d.caseId, reviewer);
      assert.equal(started.status, 200, JSON.stringify(started.json));
      assert.equal(started.json["status"], "IN_REVIEW");
      const afterStart = await caseRow(d.caseId);
      assert.equal(afterStart.status, "IN_REVIEW");
      assert.equal(afterStart.reviewer_user_id, reviewer);
      assert.equal(
        (await review("start-review", d.caseId, reviewer)).status,
        409,
      );

      // Only the recorded Reviewer decides.
      const other = await review("approve", d.caseId, reviewer2);
      assert.equal(other.status, 403);
      assert.equal(code(other), "FORBIDDEN");
      assert.equal((await caseRow(d.caseId)).status, "IN_REVIEW");

      const approved = await review("approve", d.caseId, reviewer);
      assert.equal(approved.status, 200, JSON.stringify(approved.json));
      assert.equal(approved.cacheControl, "no-store");
      assert.deepEqual(approved.json, {
        caseId: d.caseId,
        organizationId: d.org,
        status: "APPROVED",
        organizationStatus: "VERIFIED",
        aggregateVersion: before.aggregate_version + 1,
      });
      const final = await caseRow(d.caseId);
      assert.equal(final.status, "APPROVED");
      assert.ok(final.decided_at);
      assert.equal(final.decision_reason, null);
      assert.equal((await orgRow(d.org)).status, "VERIFIED");
      assert.deepEqual(await history(d.org), [
        {
          from_status: "PENDING",
          to_status: "VERIFIED",
          reason: null,
          actor_user_id: reviewer,
        },
      ]);
      const verified = await events(d.org, "OrganizationVerified");
      assert.equal(verified.length, 1);
      assert.deepEqual(verified[0]?.payload.payload, {
        organizationId: d.org,
        aggregateVersion: before.aggregate_version + 1,
      });
      const audit = await rows(
        "SELECT metadata FROM organization.audit_event WHERE actor = $1 AND resource = $2 AND action = 'verification.decision' ORDER BY occurred_at",
        [reviewer, `verification_case:${d.caseId}`],
      );
      assert.deepEqual(
        audit.map(
          (a) => (a["metadata"] as Record<string, unknown>)["decision"],
        ),
        ["START_REVIEW", "APPROVED"],
      );

      // A second decision is refused and adds nothing.
      assert.equal((await review("approve", d.caseId, reviewer)).status, 409);
      assert.equal((await review("reject", d.caseId, reviewer)).status, 409);
      assert.equal((await events(d.org, "OrganizationVerified")).length, 1);
    });

    test("AC-015 / FR-074 / FR-079 / FR-080 / FR-087: reject stores the reason and never emits it; resubmission creates attempt 2 and returns the organization to PENDING", async () => {
      policy = TEST_POLICY;
      const d = await submitted();
      const submittedEvents = await events(d.org, "VerificationSubmitted");
      assert.equal(submittedEvents.length, 1);
      assert.deepEqual(submittedEvents[0]?.payload.payload, {
        organizationId: d.org,
        verificationCaseId: d.caseId,
        aggregateVersion: (await orgRow(d.org)).aggregate_version,
        attemptNumber: 1,
      });
      assert.equal(
        (await review("start-review", d.caseId, reviewer)).status,
        200,
      );

      for (const bad of [
        {},
        { reason: "" },
        { reason: "   " },
        { reason: 7 },
      ]) {
        const refused = await review("reject", d.caseId, reviewer, bad);
        assert.equal(refused.status, 400, JSON.stringify(bad));
        assert.equal(code(refused), "VALIDATION_FAILED");
      }
      assert.equal((await caseRow(d.caseId)).status, "IN_REVIEW");
      assert.equal((await events(d.org, "OrganizationRejected")).length, 0);

      const rejected = await review("reject", d.caseId, reviewer, {
        reason: `  ${REASON}  `,
      });
      assert.equal(rejected.status, 200, JSON.stringify(rejected.json));
      assert.equal(rejected.json["status"], "REJECTED");
      assert.equal(rejected.json["organizationStatus"], "REJECTED");
      const stored = await caseRow(d.caseId);
      assert.equal(stored.status, "REJECTED");
      assert.equal(stored.decision_reason, REASON);
      assert.equal((await orgRow(d.org)).status, "REJECTED");

      // The reason is in no event payload and no audit row, and not in the response.
      const rejectedEvents = await events(d.org, "OrganizationRejected");
      assert.equal(rejectedEvents.length, 1);
      assert.deepEqual(
        Object.keys(rejectedEvents[0]?.payload.payload ?? {}).sort(),
        ["aggregateVersion", "organizationId", "verificationCaseId"],
      );
      const outbox = await rows(
        "SELECT payload::text AS p FROM organization.outbox WHERE payload->>'aggregateId' = $1 OR payload->'payload'->>'actor' = $2",
        [d.org, reviewer],
      );
      assert.equal(JSON.stringify(outbox).includes(REASON), false);
      const auditRows = await rows(
        "SELECT metadata::text AS m FROM organization.audit_event WHERE actor = $1",
        [reviewer],
      );
      assert.equal(JSON.stringify(auditRows).includes(REASON), false);
      assert.equal(JSON.stringify(rejected.json).includes(REASON), false);

      // The Admin_Role member and the Platform_Admin see it; staff does not.
      const own = await call("GET", casesPath(d.org), d.admin);
      assert.equal(own.status, 200);
      assert.equal(own.cacheControl, "no-store");
      assert.equal(
        (own.json["items"] as Array<Record<string, any>>)[0]?.[
          "decisionReason"
        ],
        REASON,
      );
      await h.uow.run(({ repositories }) =>
        repositories.memberships.add(
          h.scopeFor(d.org, d.admin),
          staff,
          "NGO_STAFF",
        ),
      );
      assert.equal((await call("GET", casesPath(d.org), staff)).status, 403);
      assert.equal((await call("GET", casesPath(d.org), outsider)).status, 404);

      // Resubmission: attempt 2, organization back to PENDING, attempt 1 and its history kept.
      const opened = await call("POST", casesPath(d.org), d.admin);
      assert.equal(opened.status, 201);
      assert.equal(opened.json["attemptNumber"], 2);
      assert.equal(
        (await uploadDoc(d.org, opened.json["id"], d.admin)).status,
        201,
      );
      const versionBefore = (await orgRow(d.org)).aggregate_version;
      const resubmitted = await submit(d.org, opened.json["id"], d.admin);
      assert.equal(resubmitted.status, 200, JSON.stringify(resubmitted.json));
      assert.equal(resubmitted.json["organizationStatus"], "PENDING");
      assert.equal(resubmitted.json["aggregateVersion"], versionBefore + 1);
      assert.equal((await orgRow(d.org)).status, "PENDING");
      const resubmittedEvents = await events(d.org, "VerificationSubmitted");
      assert.equal(resubmittedEvents.length, 2);
      assert.equal(resubmittedEvents[1]?.payload.payload["attemptNumber"], 2);
      assert.deepEqual(
        (await history(d.org)).map(
          (r) => `${r["from_status"]}>${r["to_status"]}`,
        ),
        ["PENDING>REJECTED", "REJECTED>PENDING"],
      );
      assert.equal((await history(d.org))[0]?.["reason"], REASON);
      assert.equal(
        (await caseRow(d.caseId)).decision_reason,
        REASON,
        "attempt 1 is kept",
      );

      // Attempt 2 is approved.
      const second = opened.json["id"] as string;
      assert.equal(
        (await review("start-review", second, reviewer)).status,
        200,
      );
      assert.equal((await review("approve", second, reviewer)).status, 200);
      assert.equal((await orgRow(d.org)).status, "VERIFIED");
      assert.equal((await events(d.org, "OrganizationVerified")).length, 1);
    });

    test("AC-034 / FR-082: a Platform_Admin with an ACTIVE membership is refused on every action", async () => {
      policy = TEST_POLICY;
      const a = await submitted();
      await h.uow.run(({ repositories }) =>
        repositories.memberships.add(
          h.scopeFor(a.org, a.admin),
          conflicted,
          "NGO_STAFF",
        ),
      );
      const start = await review("start-review", a.caseId, conflicted);
      assert.equal(start.status, 403);
      assert.equal(code(start), "FORBIDDEN");
      assert.equal((await caseRow(a.caseId)).status, "SUBMITTED");
      assert.equal((await caseRow(a.caseId)).reviewer_user_id, null);

      // Membership gained after review started: approve and reject are refused too.
      const b = await submitted();
      assert.equal(
        (await review("start-review", b.caseId, conflicted)).status,
        200,
      );
      const membership = await h.uow.run(({ repositories }) =>
        repositories.memberships.add(
          h.scopeFor(b.org, b.admin),
          conflicted,
          "NGO_STAFF",
        ),
      );
      for (const action of ["approve", "reject"] as const) {
        const r = await review(action, b.caseId, conflicted);
        assert.equal(r.status, 403, action);
        assert.equal(code(r), "FORBIDDEN");
      }
      const still = await caseRow(b.caseId);
      assert.equal(still.status, "IN_REVIEW");
      assert.equal((await orgRow(b.org)).status, "PENDING");
      assert.equal((await events(b.org, "OrganizationVerified")).length, 0);
      assert.equal((await events(b.org, "OrganizationRejected")).length, 0);

      // A REMOVED membership is no conflict.
      await h.admin.query(
        "UPDATE organization.membership SET status = 'REMOVED' WHERE id = $1",
        [membership.id],
      );
      assert.equal((await review("approve", b.caseId, conflicted)).status, 200);
    });

    test("FR-085: decisions on a SUSPENDED organization's case are refused with ORGANIZATION_SUSPENDED", async () => {
      policy = TEST_POLICY;
      const a = await submitted();
      await h.admin.query(
        "UPDATE organization.organization SET status = 'SUSPENDED', status_before_suspension = 'PENDING' WHERE id = $1",
        [a.org],
      );
      const start = await review("start-review", a.caseId, reviewer);
      assert.equal(start.status, 403);
      assert.equal(code(start), "ORGANIZATION_SUSPENDED");
      assert.equal((await caseRow(a.caseId)).status, "SUBMITTED");

      const b = await submitted();
      assert.equal(
        (await review("start-review", b.caseId, reviewer)).status,
        200,
      );
      await h.admin.query(
        "UPDATE organization.organization SET status = 'SUSPENDED', status_before_suspension = 'PENDING' WHERE id = $1",
        [b.org],
      );
      for (const action of ["approve", "reject"] as const) {
        const r = await review(action, b.caseId, reviewer);
        assert.equal(r.status, 403, action);
        assert.equal(code(r), "ORGANIZATION_SUSPENDED");
      }
      assert.equal((await caseRow(b.caseId)).status, "IN_REVIEW");
      assert.equal((await orgRow(b.org)).status, "SUSPENDED");

      // Submission is refused for a suspended organization as well.
      const c = await draft();
      await h.admin.query(
        "UPDATE organization.organization SET status = 'SUSPENDED', status_before_suspension = 'PENDING' WHERE id = $1",
        [c.org],
      );
      const s = await submit(c.org, c.caseId, c.admin);
      assert.equal(s.status, 403);
      assert.equal(code(s), "ORGANIZATION_SUSPENDED");
    });

    test("reviewer routes: non Platform_Admin is 403, unknown and malformed case ids are 404", async () => {
      policy = TEST_POLICY;
      const d = await submitted();
      for (const user of [plainUser, d.admin]) {
        assert.equal(
          (await review("start-review", d.caseId, user)).status,
          403,
        );
        assert.equal((await review("approve", d.caseId, user)).status, 403);
        assert.equal((await review("reject", d.caseId, user)).status, 403);
      }
      assert.equal(
        (await review("start-review", randomUUID(), reviewer)).status,
        404,
      );
      assert.equal(
        (await review("approve", "not-a-uuid", reviewer)).status,
        404,
      );
      assert.equal((await caseRow(d.caseId)).status, "SUBMITTED");
    });

    test("AC-016 / FR-081: two concurrent decisions commit one and answer the other 409 INVALID_STATE_TRANSITION", async () => {
      policy = TEST_POLICY;
      for (const pair of [
        ["approve", "reject"],
        ["approve", "approve"],
        ["reject", "reject"],
      ] as const) {
        const d = await submitted();
        assert.equal(
          (await review("start-review", d.caseId, reviewer)).status,
          200,
        );
        const results = await Promise.all(
          pair.map((action) => review(action, d.caseId, reviewer)),
        );
        assert.deepEqual(
          results.map((r) => r.status).sort(),
          [200, 409],
          JSON.stringify(results.map((r) => r.json)),
        );
        const loser = results.find((r) => r.status === 409);
        assert.equal(code(loser as Reply), "INVALID_STATE_TRANSITION");
        const winner = results.find((r) => r.status === 200) as Reply;
        assert.equal((await caseRow(d.caseId)).status, winner.json["status"]);
        const verified = (await events(d.org, "OrganizationVerified")).length;
        const rejected = (await events(d.org, "OrganizationRejected")).length;
        assert.equal(verified + rejected, 1, "exactly one decision event");
        assert.equal(
          (await history(d.org)).length,
          1,
          "exactly one status history row",
        );
      }
    });

    test("two concurrent start-review calls commit one", async () => {
      policy = TEST_POLICY;
      const d = await submitted();
      const results = await Promise.all([
        review("start-review", d.caseId, reviewer),
        review("start-review", d.caseId, reviewer2),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      const winner =
        results.findIndex((r) => r.status === 200) === 0 ? reviewer : reviewer2;
      assert.equal((await caseRow(d.caseId)).reviewer_user_id, winner);
    });
  },
);
