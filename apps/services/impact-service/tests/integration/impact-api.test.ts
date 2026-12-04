// API integration tests (tasks 10.1-10.3, 11.1-11.3 route part, 13.2, 14.2 fixture
// part, 14.3, 15.3 response part): scope-bound dashboards and reports, pagination,
// platform gating, audited cross-organization reads, OpenAPI response conformance,
// privacy of every response, and the no-outbound-call architecture rule.
// Synthetic rows against a disposable PostgreSQL database only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { loadConfig } from "@pantryloop/backend-common";
import type { AuthProvider } from "@pantryloop/backend-common";
import { createApp } from "../../src/app.ts";
import {
  policyFromConfig,
  serviceConfigSchema,
} from "../../src/config/config.ts";
import type { DonationFunnelState } from "../../src/modules/impact/domain/funnel-state.ts";
import { createPrismaClient } from "../../src/modules/impact/infrastructure/prisma/client.ts";
import { DonationImpactStateRepository } from "../../src/modules/impact/infrastructure/prisma/donation-impact-state.repository.ts";
import { createObservability } from "../../src/observability/observability.ts";
import { assertNoPrivateData } from "../support/assert-no-private-data.ts";

const databaseUrl = process.env["PL010_TEST_DATABASE_URL"];
const skip = !databaseUrl
  ? "requires an explicitly configured disposable impact database"
  : false;

test(
  "impact APIs are scope-bound, contract-conformant and privacy-safe",
  { skip },
  async () => {
    if (!databaseUrl)
      throw new Error("Disposable test database URL is required.");
    const prisma = createPrismaClient(databaseUrl);
    const donorOrg = randomUUID();
    const ngoOrg = randomUUID();
    const users = {
      donorStaff: randomUUID(),
      donorAdmin: randomUUID(),
      ngoStaff: randomUUID(),
      platform: randomUUID(),
    };
    const auth: AuthProvider = {
      verifyAccessToken: async (token) =>
        token in users
          ? {
              userId: users[token as keyof typeof users],
              provider: "supabase",
              claims: {},
              expiresAt: 9999999999,
            }
          : { reason: "invalid" },
    };
    const memberships = {
      getMembershipFacts: async (userId: string) => ({
        accountStatus: "ACTIVE" as const,
        isPlatformAdmin: userId === users.platform,
        memberships:
          userId === users.donorStaff
            ? [{ organizationId: donorOrg, role: "DONOR_STAFF" }]
            : userId === users.donorAdmin
              ? [{ organizationId: donorOrg, role: "DONOR_ADMIN" }]
              : userId === users.ngoStaff
                ? [{ organizationId: ngoOrg, role: "NGO_STAFF" }]
                : [],
      }),
    };
    const config = loadConfig(serviceConfigSchema, {
      SERVICE_NAME: "impact-service",
      PORT: "3007",
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      IMPACT_MAX_REPORT_RANGE_DAYS: "366",
    });
    const { logger, metrics } = createObservability(config);
    const app = createApp({
      config,
      logger,
      metrics,
      checks: [],
      isShuttingDown: () => false,
      impact: {
        auth,
        memberships,
        client: prisma,
        policy: policyFromConfig(config),
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const base = `${origin}/api/v1`;

    // Task 14.3: a dashboard/report request must make no outbound synchronous
    // call to another service. Any fetch that leaves the test server fails.
    const realFetch = globalThis.fetch;
    const outboundViolations: string[] = [];
    globalThis.fetch = ((input: unknown, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : (input as Request).url;
      if (!url.startsWith(origin)) outboundViolations.push(url);
      return realFetch(input as Parameters<typeof fetch>[0], init);
    }) as typeof fetch;

    const toolsPath =
      "../../../../../tools/scripts/openapi/openapi-validation.mjs";
    const tools: {
      readSpec(path: string): unknown;
      createResponseValidator(spec: unknown): {
        validate(
          path: string,
          method: string,
          response: { status: number; headers: Headers; body: string },
        ): string[];
      };
    } = await import(toolsPath);
    const contract = tools.createResponseValidator(
      tools.readSpec("apps/services/impact-service/openapi.yaml"),
    );
    const get = async (path: string, token: keyof typeof users) => {
      const response = await fetch(`${base}${path}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const body = await response.text();
      const template = path.split("?")[0] ?? path;
      assert.deepEqual(
        contract.validate(`/api/v1${template}`, "get", {
          status: response.status,
          headers: response.headers,
          body,
        }),
        [],
        `${path} contract`,
      );
      const parsed = JSON.parse(body) as Record<string, unknown>;
      assertNoPrivateData(parsed, path);
      return {
        status: response.status,
        body: parsed,
        headers: response.headers,
      };
    };

    const state = (
      overrides: Partial<DonationFunnelState> &
        Pick<DonationFunnelState, "donationId">,
    ): DonationFunnelState => ({
      donorOrganizationId: donorOrg,
      completionOutcome: "PENDING",
      lastAppliedVersions: { DonationPublished: 1 },
      ...overrides,
    });
    try {
      await prisma.$transaction(async (tx) => {
        const repo = new DonationImpactStateRepository(tx);
        await repo.upsertFromEvent(
          state({
            donationId: randomUUID(),
            ngoOrganizationId: ngoOrg,
            fulfillmentMode: "NGO_SELF_PICKUP",
            categoryCode: "COOKED",
            localityLabel: "Navrangpura",
            listedQuantity: { amount: "10", unitCode: "KG" },
            reservedQuantity: { amount: "10", unitCode: "KG" },
            recipientConfirmedQuantity: { amount: "9", unitCode: "KG" },
            verifiedCompletedQuantity: { amount: "9", unitCode: "KG" },
            completionOutcome: "COMPLETED",
            publishedAtUtc: "2026-11-30T10:00:00.000Z",
            completedAtUtc: "2026-12-01T09:00:00.000Z",
          }),
        );
        await repo.upsertFromEvent(
          state({
            donationId: randomUUID(),
            listedQuantity: { amount: "4", unitCode: "KG" },
            completionOutcome: "UNRECONCILED",
            publishedAtUtc: "2026-11-29T10:00:00.000Z",
          }),
        );
        await repo.upsertFromEvent(
          state({
            donationId: randomUUID(),
            ngoOrganizationId: ngoOrg,
            fulfillmentMode: "NGO_SELF_PICKUP",
            categoryCode: "BAKERY",
            listedQuantity: { amount: "6", unitCode: "KG" },
            reservedQuantity: { amount: "6", unitCode: "KG" },
            verifiedCompletedQuantity: { amount: "6", unitCode: "KG" },
            completionOutcome: "COMPLETED",
            publishedAtUtc: "2026-11-28T10:00:00.000Z",
            completedAtUtc: "2026-11-28T18:00:00.000Z",
          }),
        );
      });
      await prisma.estimationAssumption.create({
        data: {
          estimateType: `MEALS_${randomUUID().slice(0, 8)}`,
          version: 1,
          factor: "2",
          sourceCitation: "test citation",
          effectiveFrom: new Date("2026-01-01T00:00:00Z"),
        },
      });

      // Donor dashboard: the donor's rows only, per-unit, with outcomes.
      const donor = await get("/dashboards/donor", "donorStaff");
      assert.equal(donor.status, 200);
      assert.equal(donor.body["audience"], "DONOR");
      const donorQuantities = donor.body["quantities"] as {
        unitCode: string;
        listed: string;
        verifiedCompleted: string;
      }[];
      assert.deepEqual(
        donorQuantities.map((entry) => [
          entry.unitCode,
          entry.listed,
          entry.verifiedCompleted,
        ]),
        [["KG", "20", "15"]],
      );
      // FR-024: a staff caller gets no estimates; an Admin_Role caller does.
      assert.deepEqual(donor.body["estimates"], []);
      const adminView = await get("/dashboards/donor", "donorAdmin");
      const estimates = adminView.body["estimates"] as {
        value: string;
        isEstimate: boolean;
        assumptionVersion: number;
      }[];
      assert.equal(estimates.length >= 1, true);
      assert.equal(estimates[0]?.value, "30");
      assert.equal(estimates[0]?.isEstimate, true);

      // The NGO sees only rows where it is the receiving side.
      const ngo = await get("/dashboards/ngo", "ngoStaff");
      const ngoQuantities = ngo.body["quantities"] as {
        unitCode: string;
        verifiedCompleted: string;
      }[];
      assert.deepEqual(
        ngoQuantities.map((entry) => [entry.unitCode, entry.verifiedCompleted]),
        [["KG", "15"]],
      );
      // The donor dashboard of an NGO-only caller holds nothing (FR-020).
      const crossed = await get("/dashboards/donor", "ngoStaff");
      assert.deepEqual(crossed.body["quantities"], []);

      // Platform dashboard requires PLATFORM_ADMIN and reports unreconciled.
      const platform = await get("/dashboards/platform", "platform");
      assert.equal(platform.body["unreconciledCompletionCount"], 1);

      // Category filter semantics are identical across audiences (FR-025).
      const filtered = await get(
        "/dashboards/donor?categoryCode=BAKERY",
        "donorStaff",
      );
      assert.deepEqual(
        (filtered.body["quantities"] as { listed: string }[]).map(
          (entry) => entry.listed,
        ),
        ["6"],
      );

      // Geography report: public locality plus an explicit UNKNOWN bucket.
      const geography = await get("/impact/geography", "platform");
      const buckets = (
        geography.body["buckets"] as { geographyBucket: string }[]
      ).map((bucket) => bucket.geographyBucket);
      assert.ok(buckets.includes("Navrangpura"));
      assert.ok(buckets.includes("UNKNOWN"));

      // Completed donations paginate with an opaque cursor (API-006).
      const firstPage = await get(
        "/impact/completed-donations?limit=1",
        "donorStaff",
      );
      const firstItems = firstPage.body["items"] as { donationId: string }[];
      assert.equal(firstItems.length, 1);
      assert.notEqual(firstPage.body["nextCursor"], null);
      const secondPage = await get(
        `/impact/completed-donations?limit=1&cursor=${String(firstPage.body["nextCursor"])}`,
        "donorStaff",
      );
      const secondItems = secondPage.body["items"] as { donationId: string }[];
      assert.equal(secondItems.length, 1);
      assert.notEqual(firstItems[0]?.donationId, secondItems[0]?.donationId);
      const badCursor = await fetch(
        `${base}/impact/completed-donations?cursor=%2Fnot-base64url%2F`,
        { headers: { authorization: "Bearer donorStaff" } },
      );
      assert.equal(badCursor.status, 400);

      // Exceptions are platform-only and list unreconciled completions.
      const exceptions = await get("/impact/exceptions", "platform");
      assert.equal((exceptions.body["items"] as unknown[]).length, 1);

      // Platform-admin cross-organization reads are audited (FR-060).
      const audited = await prisma.auditEvent.count({
        where: { actor: users.platform, action: "CROSS_ORG_REPORT_READ" },
      });
      assert.ok(audited >= 3);
      const unaudited = await prisma.auditEvent.count({
        where: { actor: users.donorStaff, action: "CROSS_ORG_REPORT_READ" },
      });
      assert.equal(unaudited, 0);

      // Audit history: platform-only, no-store, contract-conformant.
      const audit = await get("/impact/audit-events?limit=5", "platform");
      assert.equal(audit.headers.get("cache-control"), "no-store");
      assert.ok((audit.body["items"] as unknown[]).length >= 1);

      // Task 14.3: no dashboard or report request made an outbound call.
      assert.deepEqual(outboundViolations, []);
    } finally {
      globalThis.fetch = realFetch;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await prisma.$disconnect();
    }
  },
);
