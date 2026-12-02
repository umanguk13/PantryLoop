// Harness for the PL-006 public and internal API tests (tasks 10.5, 10.6, 8.3).
//
// Real: PostGIS container (projections, audit, outbox), the real repositories, unit of work, Express
// routers, user-token verification (TestAuthProvider) and service-token verification (in memory).
// Faked: Organization_Service (StubOrganizationContextClient) and the policy_version store.
//
// Why the policy store is in memory: `policy_version` has one global "active" slot, and
// tests/db/policy-activation.test.ts moves it while `node --test` runs files in parallel. Route tests that
// activate policies against the shared table would race with it. The real table, its single-active index
// and concurrent activation are covered at repository level in tests/db/policy-activation.test.ts.
//
// Rows are isolated from other test files by a fixed "now" in the year 2040: the marketplace only lists
// donations whose deadline is after that, and the fixtures here are the only rows with such deadlines.
// All category, unit and tag codes carry a per-process run id.
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  InMemoryServiceIdentityVerifier,
  TestAuthProvider,
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  notFoundHandler,
} from "@pantryloop/backend-common";
import express from "express";
import type { Express } from "express";
import { validatePolicyVersionCompleteness } from "../../src/modules/matching/domain/policy-version.ts";
import { PolicyIncompleteError } from "../../src/modules/matching/domain/policy-version.ts";
import type { PolicyVersion } from "../../src/modules/matching/domain/policy-version.ts";
import type { DonationOwnershipChecker } from "../../src/modules/matching/application/ports/donation-ownership-checker.ts";
import type {
  MatchingStore,
  MatchingStoreRepositories,
} from "../../src/modules/matching/application/ports/matching-store.ts";
import type {
  RebuildProjectionActor,
  RebuildProjectionFunction,
  RebuildProjectionTarget,
} from "../../src/modules/matching/application/ports/rebuild-projection-port.ts";
import { AuditWriter } from "../../src/modules/matching/infrastructure/audit/audit-writer.ts";
import { InboxChecker } from "../../src/modules/matching/infrastructure/inbox/inbox-checker.ts";
import {
  createNgoProjectionStatusLookup,
  OrganizationNgoProjectionReader,
  OrganizationPlatformAccountReader,
} from "../../src/modules/matching/infrastructure/organization-context/organization-context-readers.ts";
import { StubOrganizationContextClient } from "../../src/modules/matching/infrastructure/organization-context/stub-organization-context-client.ts";
import { OutboxWriter } from "../../src/modules/matching/infrastructure/outbox/outbox-writer.ts";
import type { MatchingPolicyCatalogConfig } from "../../src/modules/matching/infrastructure/policy/policy-catalog-port.ts";
import type { MatchingTx } from "../../src/modules/matching/infrastructure/prisma/client.ts";
import type { DonationProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/donation-projection.repository.ts";
import type { NgoProjectionRecord } from "../../src/modules/matching/infrastructure/prisma/ngo-projection.repository.ts";
import type {
  ActivationResult,
  NewPolicyVersion,
  StoredPolicyVersion,
} from "../../src/modules/matching/infrastructure/prisma/policy-version.repository.ts";
import {
  createRepositories,
  type MatchingRepositories,
} from "../../src/modules/matching/infrastructure/prisma/repositories.ts";
import { UnitOfWork } from "../../src/modules/matching/infrastructure/prisma/unit-of-work.ts";
import {
  MATCHING_ROUTE_PREFIXES,
  createMatchingRouters,
  type MatchingRouters,
} from "../../src/modules/matching/presentation/create-matching-routers.ts";
import {
  MATCHING_INTERNAL_SCOPES,
  MATCHING_SERVICE_AUDIENCE,
} from "../../src/modules/matching/presentation/middleware/internal-auth.middleware.ts";
import { reasonCatalog } from "../fixtures/matching-fixtures.ts";
import { createHarness, type Harness } from "./runtime.ts";

/** Fixed clock of the API under test. Every fixture deadline is relative to it. */
export const NOW = new Date("2040-01-01T00:00:00.000Z");
export const hours = (n: number): string =>
  new Date(NOW.getTime() + n * 3_600_000).toISOString();

/** Per-process run id: test files run in separate processes, so codes never collide across files. */
export const RUN = randomUUID().slice(0, 8);
export const CAT_A = `it-api-cat-a-${RUN}`;
export const CAT_B = `it-api-cat-b-${RUN}`;
export const UNIT = `it-api-unit-${RUN}`;
export const TAG_COLD = `it-api-tag-cold-${RUN}`;
export const CAP_COLD = `it-api-cap-cold-${RUN}`;

/** Marker in the actor of every audit row this suite writes. The harness cleanup deletes by it. */
export const ACTOR_PREFIX = "it-matching:api:";
export const newUserId = (): string => `${ACTOR_PREFIX}${randomUUID()}`;

export const CENTER = { lat: 23.0, lng: 72.5 };
/** Meters per degree of latitude (rough). Used to place fixtures only. */
export const METERS_PER_DEGREE_LAT = 111_195;

/** TEST-ONLY policy values. None of them is product policy. */
export function testPolicyInput(
  overrides: Partial<Omit<NewPolicyVersion, "createdByUserId">> = {},
): Omit<NewPolicyVersion, "createdByUserId"> {
  return {
    eligibilityParameters: {
      acceptedCategoryCodes: [CAT_A, CAT_B],
      serviceAreaRule: { maxRadiusMeters: 10_000 },
      capacityComparisonRule: "UNIT_EXACT",
      handlingStorageMapping: { [TAG_COLD]: [CAP_COLD] },
      readinessRequiresFlag: true,
      minimumLeadTimeSeconds: 3600,
    },
    scoringWeights: { distance: 60, capacityMatch: 40 },
    tieBreakers: [{ field: "distance", direction: "ASC" }],
    reasonCodeCatalog: reasonCatalog(),
    ...overrides,
  };
}

/** In-memory stand-in for `PolicyVersionRepository` with the same contract (see the header note). */
type PolicyStore = MatchingStoreRepositories["policyVersions"];
export class InMemoryPolicies implements PolicyStore {
  readonly rows: StoredPolicyVersion[] = [];
  private tick = 0;

  create(input: NewPolicyVersion): Promise<StoredPolicyVersion> {
    const missing = validatePolicyVersionCompleteness(input);
    if (missing.length > 0) {
      return Promise.reject(new PolicyIncompleteError(missing));
    }
    this.tick += 1;
    const row: StoredPolicyVersion = {
      id: randomUUID(),
      // Distinct, increasing creation times, as the real table gives.
      createdAt: new Date(NOW.getTime() - 1_000_000 + this.tick).toISOString(),
      isActive: false,
      eligibilityParameters: input.eligibilityParameters,
      scoringWeights: input.scoringWeights,
      tieBreakers: input.tieBreakers,
      reasonCodeCatalog: input.reasonCodeCatalog,
      createdByUserId: input.createdByUserId,
    };
    this.rows.push(row);
    return Promise.resolve(row);
  }

  findById(id: string): Promise<StoredPolicyVersion | undefined> {
    return Promise.resolve(this.rows.find((row) => row.id === id));
  }

  findActive(): Promise<StoredPolicyVersion | undefined> {
    return Promise.resolve(this.rows.find((row) => row.isActive));
  }

  list(options: {
    readonly limit: number;
    readonly before?: { readonly createdAt: Date; readonly id: string };
  }): Promise<readonly StoredPolicyVersion[]> {
    const before = options.before;
    return Promise.resolve(
      [...this.rows]
        .sort((a, b) =>
          a.createdAt === b.createdAt
            ? b.id.localeCompare(a.id)
            : b.createdAt.localeCompare(a.createdAt),
        )
        .filter(
          (row) =>
            before === undefined ||
            row.createdAt < before.createdAt.toISOString() ||
            (row.createdAt === before.createdAt.toISOString() &&
              row.id < before.id),
        )
        .slice(0, options.limit),
    );
  }

  activate(
    id: string,
    actorUserId: string,
    at: Date = new Date(),
  ): Promise<ActivationResult | undefined> {
    const index = this.rows.findIndex((row) => row.id === id);
    const target = this.rows[index];
    if (target === undefined) return Promise.resolve(undefined);
    if (target.isActive)
      return Promise.resolve({ policy: target, changed: false });
    const previous = this.rows.find((row) => row.isActive);
    if (previous !== undefined) {
      this.rows[this.rows.indexOf(previous)] = { ...previous, isActive: false };
    }
    const activated: StoredPolicyVersion = {
      ...target,
      isActive: true,
      activatedAt: at.toISOString(),
      activatedByUserId: actorUserId,
    };
    this.rows[index] = activated;
    return Promise.resolve({
      policy: activated,
      changed: true,
      ...(previous !== undefined && { previousActiveId: previous.id }),
    });
  }

  /** Test shortcut: create and activate a policy. */
  async seedActive(
    input: Omit<NewPolicyVersion, "createdByUserId"> = testPolicyInput(),
  ): Promise<StoredPolicyVersion> {
    const created = await this.create({ ...input, createdByUserId: "seed" });
    const result = await this.activate(created.id, "seed", NOW);
    return (result as ActivationResult).policy;
  }
}

/** The domain-typed view of a stored policy, for oracles in tests. */
export const asPolicy = (policy: StoredPolicyVersion): PolicyVersion => policy;

export interface ApiResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly json: unknown;
}

export type Json = Record<string, unknown>;
export const bodyOf = (response: ApiResponse): Json => response.json as Json;
export const errorCodeOf = (response: ApiResponse): string | undefined =>
  (bodyOf(response)["error"] as Json | undefined)?.["code"] as
    string | undefined;

export interface ApiHarnessOptions {
  readonly catalog?: MatchingPolicyCatalogConfig;
  readonly donationOwnership?: DonationOwnershipChecker;
  readonly rebuildProjection?: RebuildProjectionFunction;
  readonly recommendationCandidateLimit?: number;
}

export const DEFAULT_TEST_CATALOG: MatchingPolicyCatalogConfig = {
  listDefaultLimit: 20,
  listMaxLimit: 100,
  geoSearchMaxRadiusMeters: 50_000,
};

export interface ApiHarness {
  readonly h: Harness;
  readonly store: MatchingStore;
  readonly policies: InMemoryPolicies;
  /** The routers behind the harness app, for contract tests that mount them on the real createApp. */
  readonly routers: MatchingRouters;
  readonly organization: StubOrganizationContextClient;
  readonly rebuildCalls: {
    readonly target: RebuildProjectionTarget;
    readonly actor: RebuildProjectionActor;
  }[];
  /** SQL text of every raw query run through the unit of work since the last `clearSql`. */
  readonly sql: string[];
  clearSql(): void;
  request(
    method: "GET" | "POST",
    path: string,
    options?: {
      readonly token?: string;
      readonly headers?: Record<string, string>;
      readonly body?: unknown;
      readonly rawBody?: string;
    },
  ): Promise<ApiResponse>;
  /** User token for `userId`. */
  userToken(userId: string): Promise<string>;
  /** Registers `userId` as an active member of the VERIFIED NGO `organizationId` and returns the headers to call as it. */
  asNgoMember(
    userId: string,
    organizationId: string,
  ): Promise<Record<string, string>>;
  asPlatformAdmin(userId: string): Promise<Record<string, string>>;
  serviceToken(
    scopes: readonly string[],
    overrides?: { audience?: string },
  ): string;
  seedDonation(
    overrides?: Partial<DonationProjectionRecord>,
  ): Promise<DonationProjectionRecord>;
  seedNgo(
    overrides?: Partial<NgoProjectionRecord>,
  ): Promise<NgoProjectionRecord>;
  close(): Promise<void>;
}

/** Wraps a transaction client so every `$queryRaw` statement text is appended to `log`. */
function recordingTx(tx: MatchingTx, log: string[]): MatchingTx {
  return new Proxy(tx, {
    get(target, property) {
      if (property === "$queryRaw") {
        return (query: unknown, ...values: unknown[]): unknown => {
          const sqlText = (query as { sql?: unknown }).sql;
          const strings = (query as { strings?: readonly string[] }).strings;
          log.push(
            typeof sqlText === "string"
              ? sqlText
              : Array.isArray(query)
                ? (query as string[]).join("?")
                : (strings ?? []).join("?"),
          );
          return (
            target.$queryRaw as (q: unknown, ...v: unknown[]) => unknown
          ).call(target, query, ...values);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

export async function createApiHarness(
  options: ApiHarnessOptions = {},
): Promise<ApiHarness> {
  const h = await createHarness();
  const sql: string[] = [];
  const policies = new InMemoryPolicies();

  const uow = new UnitOfWork<MatchingRepositories, MatchingTx>({
    client: {
      $transaction: (work, transactionOptions) =>
        h.prisma.$transaction(
          (tx) => work(recordingTx(tx as MatchingTx, sql)),
          transactionOptions,
        ),
    },
    factories: {
      repositories: createRepositories,
      audit: (tx) => new AuditWriter(tx, new OutboxWriter(tx)),
      outbox: (tx) => new OutboxWriter(tx),
      inbox: (tx) => new InboxChecker(tx),
    },
  });
  const store: MatchingStore = {
    run: (work) =>
      uow.run((ctx) =>
        work({
          tx: ctx.tx,
          repositories: { ...ctx.repositories, policyVersions: policies },
          audit: ctx.audit,
        }),
      ),
  };

  const organization = new StubOrganizationContextClient();
  const provider = await TestAuthProvider.create();
  const verifier = new InMemoryServiceIdentityVerifier(() => 1_000);
  const rebuildCalls: ApiHarness["rebuildCalls"] = [];
  const rebuildProjection: RebuildProjectionFunction =
    options.rebuildProjection ??
    ((target, actor) => {
      rebuildCalls.push({ target, actor });
      return Promise.resolve();
    });

  const routers = createMatchingRouters({
    store,
    catalog: options.catalog ?? DEFAULT_TEST_CATALOG,
    authProvider: provider,
    serviceIdentityVerifier: verifier,
    ngoProjectionReader: new OrganizationNgoProjectionReader(
      organization,
      createNgoProjectionStatusLookup(store),
    ),
    platformAccountReader: new OrganizationPlatformAccountReader(organization),
    rebuildProjection,
    ...(options.donationOwnership !== undefined && {
      donationOwnership: options.donationOwnership,
    }),
    // Larger than any fixture count, so recommendations never truncate unless a test asks for it.
    recommendationCandidateLimit: options.recommendationCandidateLimit ?? 5000,
    now: () => NOW,
  });
  const app: Express = express();
  app.use(correlationIdMiddleware());
  app.use(MATCHING_ROUTE_PREFIXES.marketplace, routers.marketplace);
  app.use(MATCHING_ROUTE_PREFIXES.matches, routers.matches);
  app.use(MATCHING_ROUTE_PREFIXES.matchPolicies, routers.matchPolicies);
  app.use(MATCHING_ROUTE_PREFIXES.internal, routers.internal);
  app.use(notFoundHandler());
  app.use(
    errorHandler(
      createLogger({
        service: "matching-service",
        level: "error",
        write: () => undefined,
      }),
    ),
  );
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  let tokenCounter = 0;
  return {
    h,
    store,
    policies,
    routers,
    organization,
    rebuildCalls,
    sql,
    clearSql: () => {
      sql.length = 0;
    },
    async request(method, path, requestOptions = {}) {
      const headers: Record<string, string> = {
        ...(requestOptions.token !== undefined && {
          authorization: `Bearer ${requestOptions.token}`,
        }),
        ...requestOptions.headers,
      };
      let body: string | undefined;
      if (requestOptions.rawBody !== undefined) {
        body = requestOptions.rawBody;
        headers["content-type"] ??= "application/json";
      } else if (requestOptions.body !== undefined) {
        body = JSON.stringify(requestOptions.body);
        headers["content-type"] = "application/json";
      }
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined && { body }),
      });
      const text = await response.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return { status: response.status, headers: response.headers, text, json };
    },
    userToken: (userId) => provider.issueToken({ sub: userId }),
    async asNgoMember(userId, organizationId) {
      organization.setMembership(userId, organizationId, {
        organizationType: "NGO",
        role: "NGO_ADMIN",
        organizationStatus: "VERIFIED",
      });
      return {
        authorization: `Bearer ${await provider.issueToken({ sub: userId })}`,
        "x-active-organization-id": organizationId,
      };
    },
    async asPlatformAdmin(userId) {
      organization.setPlatformAdmin(userId);
      return {
        authorization: `Bearer ${await provider.issueToken({ sub: userId })}`,
      };
    },
    serviceToken(scopes, overrides = {}) {
      tokenCounter += 1;
      return verifier.issue(`svc-token-${String(tokenCounter)}`, {
        caller: "reservation-service",
        audience: overrides.audience ?? MATCHING_SERVICE_AUDIENCE,
        scopes: [...scopes],
        expiresAt: 5_000,
      });
    },
    async seedDonation(overrides = {}) {
      const record: DonationProjectionRecord = {
        donationId: h.newDonationId(),
        aggregateVersion: 1,
        // About one second of Refresh_Lag: the row was applied one second after its event.
        sourceEventAt: new Date(Date.now() - 1_000).toISOString(),
        listingStatus: "PUBLISHED",
        categoryCode: CAT_A,
        quantity: 10,
        unit: UNIT,
        collectionDeadline: hours(10),
        pickupWindow: { from: hours(1), to: hours(10) },
        handlingStorageTags: [TAG_COLD],
        approxLat: CENTER.lat,
        approxLng: CENTER.lng,
        approxPrecisionMeters: 500,
        ...overrides,
      };
      await uow.run(async (ctx) => {
        await ctx.repositories.donationProjections.upsertIfNewer(record);
      });
      return record;
    },
    async seedNgo(overrides = {}) {
      const record: NgoProjectionRecord = {
        organizationId: h.newOrganizationId(),
        aggregateVersion: 1,
        sourceEventAt: new Date(Date.now() - 1_000).toISOString(),
        organizationType: "NGO",
        verificationStatus: "VERIFIED",
        serviceAreas: [
          {
            kind: "RADIUS",
            centerLat: CENTER.lat,
            centerLng: CENTER.lng,
            radiusMeters: 5000,
          },
        ],
        capabilityCodes: [CAP_COLD],
        capacityValue: 20,
        capacityUnit: UNIT,
        readinessFlag: true,
        ...overrides,
      };
      await uow.run(async (ctx) => {
        await ctx.repositories.ngoProjections.upsertIfNewer(record);
      });
      return record;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      try {
        await h.mig.query(
          `DELETE FROM matching.outbox
            WHERE payload->>'aggregateId' IN (SELECT id::text FROM matching.audit_event WHERE actor LIKE $1)`,
          [`${ACTOR_PREFIX}%`],
        );
        await h.mig.query(
          `DELETE FROM matching.audit_event WHERE actor LIKE $1`,
          [`${ACTOR_PREFIX}%`],
        );
      } finally {
        await h.cleanup();
      }
    },
  };
}

export { MATCHING_INTERNAL_SCOPES };
