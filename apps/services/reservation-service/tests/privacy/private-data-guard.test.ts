import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import {
  correlationIdMiddleware,
  createLogger,
  errorHandler,
  InMemoryServiceIdentityVerifier,
  TestAuthProvider,
} from "@pantryloop/backend-common";
import { findPrivateData, type EventEnvelope } from "@pantryloop/contracts";
import acceptedSchema from "@pantryloop/contracts/events/ReservationAccepted.v1.schema.json" with { type: "json" };
import auditSchema from "@pantryloop/contracts/events/AuditEventRecorded.v1.schema.json" with { type: "json" };
import cancelledSchema from "@pantryloop/contracts/events/ReservationCancelled.v1.schema.json" with { type: "json" };
import expiredSchema from "@pantryloop/contracts/events/ReservationExpired.v1.schema.json" with { type: "json" };
import pickupSchema from "@pantryloop/contracts/events/PickupDetailsAuthorized.v1.schema.json" with { type: "json" };
import reservedSchema from "@pantryloop/contracts/events/DonationReserved.v1.schema.json" with { type: "json" };
import { createAccept } from "../../src/modules/reservation/application/accept.ts";
import { createCancel } from "../../src/modules/reservation/application/cancel.ts";
import {
  consumeDonationProjection,
  type DonationProjectionRepositories,
} from "../../src/modules/reservation/application/consume-donation-projection.ts";
import {
  consumeDonationRejected,
  type DonationRejectedRepositories,
} from "../../src/modules/reservation/application/consume-donation-rejected.ts";
import { createDonorApproval } from "../../src/modules/reservation/application/donor-approval.ts";
import {
  runExpirySweep,
  type ExpiryUnitOfWork,
} from "../../src/modules/reservation/application/expire-scheduler.ts";
import { createListNoShowPatterns } from "../../src/modules/reservation/application/list-no-show-patterns.ts";
import { createListReservations } from "../../src/modules/reservation/application/list-reservations.ts";
import { createNoShow } from "../../src/modules/reservation/application/no-show.ts";
import {
  createResolveAppeal,
  createSubmitAppeal,
} from "../../src/modules/reservation/application/no-show-appeal.ts";
import { createReadActiveReservation } from "../../src/modules/reservation/application/read-active-reservation.ts";
import { createReadReservation } from "../../src/modules/reservation/application/read-reservation.ts";
import { createReadStatusHistory } from "../../src/modules/reservation/application/read-status-history.ts";
import { createReserve } from "../../src/modules/reservation/application/reserve.ts";
import { StubDonationServiceClient } from "../../src/modules/reservation/infrastructure/clients/donation-service-client.ts";
import { StubMatchingServiceClient } from "../../src/modules/reservation/infrastructure/clients/matching-service-client.ts";
import { StubOrganizationServiceClient } from "../../src/modules/reservation/infrastructure/clients/organization-service-client.ts";
import { createAuditWriter } from "../../src/modules/reservation/infrastructure/audit/audit-writer.ts";
import {
  compilePayloadValidators,
  createOutboxWriter,
} from "../../src/modules/reservation/infrastructure/outbox/outbox-writer.ts";
import { PLATFORM_ADMIN_BYPASS } from "../../src/modules/reservation/infrastructure/prisma/access.ts";
import {
  asTransactionalClient,
  type ReservationTx,
} from "../../src/modules/reservation/infrastructure/prisma/client.ts";
import type { PrismaClient } from "../../src/modules/reservation/infrastructure/prisma/generated/client.ts";
import { NoShowRepository } from "../../src/modules/reservation/infrastructure/prisma/no-show.repository.ts";
import {
  createReservationRepositories,
  type ReservationRepositories,
} from "../../src/modules/reservation/infrastructure/prisma/repositories.ts";
import { ReservationRepository } from "../../src/modules/reservation/infrastructure/prisma/reservation.repository.ts";
import { StatusHistoryRepository } from "../../src/modules/reservation/infrastructure/prisma/status-history.repository.ts";
import {
  UnitOfWork,
  type AuditEntry,
} from "../../src/modules/reservation/infrastructure/prisma/unit-of-work.ts";
import { createAcceptRouter } from "../../src/modules/reservation/presentation/accept.router.ts";
import { createCancelRouter } from "../../src/modules/reservation/presentation/cancel.router.ts";
import { createDonorApprovalRouter } from "../../src/modules/reservation/presentation/donor-approval.router.ts";
import { createHistoryRouter } from "../../src/modules/reservation/presentation/history.router.ts";
import { createInternalRouter } from "../../src/modules/reservation/presentation/internal.router.ts";
import {
  createInternalAuth,
  INTERNAL_SCOPES,
} from "../../src/modules/reservation/presentation/middleware/internal-auth.middleware.ts";
import { createNoShowAppealRouter } from "../../src/modules/reservation/presentation/no-show-appeal.router.ts";
import { createNoShowRouter } from "../../src/modules/reservation/presentation/no-show.router.ts";
import { createReadRouter } from "../../src/modules/reservation/presentation/read.router.ts";
import { createReservationsRouter } from "../../src/modules/reservation/presentation/reservations.router.ts";
import {
  RT_URL,
  SKIP_REASON,
  connect,
  queryOne,
  type DbClient,
} from "../integration/db.ts";
import { buildAuditEvent, createPrisma } from "../integration/harness.ts";

// PL-007 task 15.1 (AC-020, PRV-001, PRV-003, EVT-006, NFR-004; testing.md "Privacy tests").
//
// One real-database run drives every PL-007 route and use case (reserve, accept, donor approval, cancel,
// expiry, no-show, appeal, reads, history, internal snapshot, consumed events), records every HTTP
// response, then reads back every outbox event and audit row the run produced. The libs/contracts
// private-data guard runs over all of them. Free-text reasons and statements are tagged with canary
// strings: they may appear only in the status-history read (reasons) and never in events or audit.
// All data is synthetic.

const HOUR = 3_600_000;
const PICKUP_WINDOW_MINUTES = 30;
const SERVICE_NOW = 1_000;
const PATTERN_LIMITS = { defaultLimit: 50, maxLimit: 100 };

// Canaries use plain letters so the guard (email, phone, key names) never flags the text itself.
const CANARY = {
  cancel: "canaryreasoncancel",
  noShow: "canaryreasonnoshow",
  appeal: "canarystatementappeal",
  denied: "canaryreasondenied",
  rejected: "canaryreasonrejected",
} as const;
/** Canaries that may legitimately appear in the status-history read. */
const HISTORY_CANARIES = [CANARY.cancel, CANARY.noShow, CANARY.rejected];

interface Recorded {
  readonly label: string;
  readonly status: number;
  readonly cacheControl: string | null;
  readonly text: string;
  readonly json: unknown;
}

describe(
  "private-data guard over every PL-007 response, event and audit row",
  { skip: SKIP_REASON },
  () => {
    let prisma: PrismaClient;
    let pg: DbClient;
    let server: Server;
    let base: string;
    let auth: TestAuthProvider;
    let uow: UnitOfWork<ReservationRepositories, ReservationTx>;
    const members = new Map<string, string>();
    const ADMIN = randomUUID();
    const OUTSIDER = randomUUID();
    const clock = { now: new Date() };
    const donationClient = new StubDonationServiceClient();
    const orgClient = new StubOrganizationServiceClient();
    const matchingClient = new StubMatchingServiceClient();

    const responses: Recorded[] = [];
    const reservationIds: string[] = [];
    const donationIds: string[] = [];
    const consumedOutcomes: string[] = [];
    let sweep = { expired: 0 };

    before(async () => {
      prisma = createPrisma();
      pg = await connect(RT_URL as string);
      auth = await TestAuthProvider.create();
      const validators = compilePayloadValidators({
        AuditEventRecorded: auditSchema,
        DonationReserved: reservedSchema,
        ReservationAccepted: acceptedSchema,
        ReservationCancelled: cancelledSchema,
        ReservationExpired: expiredSchema,
        PickupDetailsAuthorized: pickupSchema,
      });
      uow = new UnitOfWork<ReservationRepositories, ReservationTx>({
        client: asTransactionalClient(prisma),
        factories: {
          repositories: createReservationRepositories,
          outbox: (tx) => createOutboxWriter(tx, { validators }),
          audit: (tx) =>
            createAuditWriter(tx, createOutboxWriter(tx, { validators }), {
              buildAuditEvent,
            }),
        },
      });

      const authDeps = {
        authProvider: auth,
        accounts: {
          getAccountContext: (userId: string) =>
            Promise.resolve({
              accountStatus: "ACTIVE" as const,
              platformRoles:
                userId === ADMIN ? ["PLATFORM_ADMIN" as const] : [],
            }),
        },
      };
      const scope = {
        reservations: {
          findParties: async (id: string) => {
            const [row] = await prisma.$queryRawUnsafe<
              {
                id: string;
                ngo_organization_id: string;
                donor_organization_id: string;
              }[]
            >(
              "SELECT id, ngo_organization_id, donor_organization_id FROM reservation.reservation WHERE id = $1::uuid",
              id,
            );
            return row === undefined
              ? null
              : {
                  reservationId: row.id,
                  ngoOrganizationId: row.ngo_organization_id,
                  donorOrganizationId: row.donor_organization_id,
                };
          },
        },
        organizations: {
          checkMembership: (organizationId: string, userId: string) =>
            Promise.resolve({
              active: members.get(userId) === organizationId,
              role: null,
            } as never),
        },
        // Denied audits go through the real unit of work so they are scanned with the rest.
        audit: {
          record: (entry: AuditEntry) =>
            uow.run((ctx) => ctx.audit.record(entry)),
        },
      };

      const verifier = new InMemoryServiceIdentityVerifier(() => SERVICE_NOW);
      verifier.issue("good", {
        caller: "fulfillment-service",
        audience: "reservation-service",
        scopes: [INTERNAL_SCOPES.readSnapshot],
        expiresAt: 5_000,
      });

      const noShowDeps = () => ({
        unitOfWork: uow,
        pickupWindowMinutes: PICKUP_WINDOW_MINUTES,
        now: () => clock.now,
      });
      const appealDeps = () => ({
        unitOfWork: uow,
        noShowAppealWindowHours: 24,
        now: () => clock.now,
      });
      const reader = new ReservationRepository(prisma);

      const logger = createLogger({
        service: "reservation-service",
        level: "error",
        write: () => undefined,
      });
      const app = express();
      app.use(correlationIdMiddleware());
      app.use(
        createReservationsRouter({
          auth: authDeps,
          reserve: createReserve({
            unitOfWork: uow,
            donation: donationClient,
            organization: orgClient,
            matching: matchingClient,
          }),
        }),
      );
      app.use(
        createAcceptRouter({
          auth: authDeps,
          scope,
          accept: createAccept({ unitOfWork: uow }),
        }),
      );
      app.use(
        createDonorApprovalRouter({
          auth: authDeps,
          scope,
          donorApproval: createDonorApproval({
            unitOfWork: uow,
            consentPolicyVersion: "privacy-test-v1",
          }),
        }),
      );
      app.use(
        createCancelRouter({
          auth: authDeps,
          scope,
          cancel: createCancel({ unitOfWork: uow }),
        }),
      );
      app.use(
        createNoShowRouter({
          auth: authDeps,
          scope,
          noShow: (input) => createNoShow(noShowDeps())(input),
        }),
      );
      app.use(
        createNoShowAppealRouter({
          auth: authDeps,
          scope,
          submitAppeal: (input) => createSubmitAppeal(appealDeps())(input),
          resolveAppeal: (input) => createResolveAppeal(appealDeps())(input),
        }),
      );
      // read.router declares the literal "no-show-patterns" before "/:id"; history has its own path.
      app.use(
        createHistoryRouter({
          auth: authDeps,
          scope,
          readStatusHistory: createReadStatusHistory({
            reader: new StatusHistoryRepository(prisma),
            limits: PATTERN_LIMITS,
          }),
        }),
      );
      app.use(
        createReadRouter({
          auth: authDeps,
          scope,
          listReservations: createListReservations({
            reader,
            limits: PATTERN_LIMITS,
          }),
          readReservation: createReadReservation({ reader }),
          listNoShowPatterns: createListNoShowPatterns({
            reader: new NoShowRepository(prisma),
            limits: PATTERN_LIMITS,
          }),
        }),
      );
      app.use(
        createInternalRouter({
          internalAuth: createInternalAuth({ verifier }),
          readActiveReservation: createReadActiveReservation({
            reader,
            access: PLATFORM_ADMIN_BYPASS,
          }),
        }),
      );
      app.use(errorHandler(logger));
      server = await new Promise<Server>((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
      });
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      await runScenarios();
    });

    after(async () => {
      server?.closeAllConnections();
      await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
      await pg?.end();
      await prisma?.$disconnect();
    });

    // ---- drivers --------------------------------------------------------------------------------

    async function call(
      label: string,
      method: "GET" | "POST",
      path: string,
      user: string | null,
      options: {
        body?: unknown;
        headers?: Record<string, string>;
        serviceToken?: string;
      } = {},
    ): Promise<Recorded> {
      const token =
        options.serviceToken ??
        (user === null ? undefined : await auth.issueToken({ sub: user }));
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
          ...(options.body === undefined
            ? {}
            : { "content-type": "application/json" }),
          ...options.headers,
        },
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      });
      const text = await res.text();
      const recorded: Recorded = {
        label,
        status: res.status,
        cacheControl: res.headers.get("cache-control"),
        text,
        json: text === "" ? null : (JSON.parse(text) as unknown),
      };
      responses.push(recorded);
      return recorded;
    }

    interface Party {
      readonly id: string;
      readonly donationId: string;
      readonly ngoOrg: string;
      readonly donorOrg: string;
      readonly ngoUser: string;
      readonly donorUser: string;
      readonly deadline: Date;
    }

    /** Reserves through the real route. Deadline is one hour out so no-show and appeal clocks stay in window. */
    async function reserve(
      mode: "NGO_SELF_PICKUP" | "DELIVERY_PARTNER",
    ): Promise<Party> {
      const donationId = randomUUID();
      const ngoOrg = randomUUID();
      const donorOrg = randomUUID();
      const ngoUser = randomUUID();
      const donorUser = randomUUID();
      members.set(ngoUser, ngoOrg);
      members.set(donorUser, donorOrg);
      const deadline = new Date(Date.now() + HOUR);
      donationClient.set({
        donationId,
        donorOrganizationId: donorOrg,
        status: "PUBLISHED",
        collectionDeadline: deadline.toISOString(),
        quantity: 10,
        unit: "kg",
        aggregateVersion: 3,
      });
      orgClient.set({
        organizationId: ngoOrg,
        organizationType: "NGO",
        verificationStatus: "VERIFIED",
        callerMembership: { active: true, role: "NGO_ADMIN" },
        capabilityVersion: 1,
        serviceAreas: [],
        aggregateVersion: 1,
      });
      const res = await call(
        "reserve",
        "POST",
        "/api/v1/reservations",
        ngoUser,
        {
          body: { donationId, organizationId: ngoOrg, fulfillmentMode: mode },
          headers: { "idempotency-key": randomUUID() },
        },
      );
      assert.equal(res.status, 201, res.text);
      const id = (res.json as { id: string }).id;
      reservationIds.push(id);
      donationIds.push(donationId);
      return { id, donationId, ngoOrg, donorOrg, ngoUser, donorUser, deadline };
    }

    const afterPickupWindow = (p: Party): void => {
      clock.now = new Date(
        p.deadline.getTime() + (PICKUP_WINDOW_MINUTES + 1) * 60_000,
      );
    };

    const rejectedEvent = (reservationId: string, reason: string) =>
      ({
        eventId: randomUUID(),
        eventType: "ReservationRejectedByDonation",
        schemaVersion: 1,
        occurredAt: new Date().toISOString(),
        correlationId: randomUUID(),
        causationId: null,
        producer: "donation-service",
        aggregateId: reservationId,
        payload: { reservationId, reason },
      }) satisfies EventEnvelope;

    const projectionEvent = (
      type: string,
      donationId: string,
      aggregateVersion: number,
    ) =>
      ({
        eventId: randomUUID(),
        eventType: type,
        schemaVersion: 1,
        occurredAt: new Date().toISOString(),
        correlationId: randomUUID(),
        causationId: null,
        producer: "donation-service",
        aggregateId: donationId,
        payload: { aggregateVersion },
      }) satisfies EventEnvelope;

    async function runScenarios(): Promise<void> {
      const API = "/api/v1/reservations";
      const key = () => ({ "idempotency-key": randomUUID() });

      // S1: self-pickup, donor approves (consent + PickupDetailsAuthorized), then every read.
      const s1 = await reserve("NGO_SELF_PICKUP");
      await call(
        "donor-approval",
        "POST",
        `${API}/${s1.id}/donor-approval`,
        s1.donorUser,
        {
          body: { approved: true },
        },
      );
      await call("read (NGO)", "GET", `${API}/${s1.id}`, s1.ngoUser);
      await call("read (donor)", "GET", `${API}/${s1.id}`, s1.donorUser);
      await call("read (admin)", "GET", `${API}/${s1.id}`, ADMIN);
      await call("read (outsider 404)", "GET", `${API}/${s1.id}`, OUTSIDER);
      await call(
        "list (NGO)",
        "GET",
        `${API}?side=NGO&organizationId=${s1.ngoOrg}`,
        s1.ngoUser,
      );
      await call(
        "list (donor)",
        "GET",
        `${API}?side=DONOR&organizationId=${s1.donorOrg}&limit=1`,
        s1.donorUser,
      );
      await call("list (admin)", "GET", `${API}?limit=5`, ADMIN);
      await call(
        "history (NGO)",
        "GET",
        `${API}/${s1.id}/status-history`,
        s1.ngoUser,
      );
      await call(
        "patterns (admin)",
        "GET",
        `${API}/no-show-patterns?minCount=1`,
        ADMIN,
      );
      await call(
        "patterns (NGO 403)",
        "GET",
        `${API}/no-show-patterns`,
        s1.ngoUser,
      );
      await call(
        "internal active",
        "GET",
        `/internal/v1/reservations/${s1.donationId}/active`,
        null,
        { serviceToken: "good" },
      );
      await call(
        "internal active (none 404)",
        "GET",
        `/internal/v1/reservations/${randomUUID()}/active`,
        null,
        { serviceToken: "good" },
      );

      // S2: delivery. Accept, donor reports a no-show, NGO appeals, admin overturns.
      const s2 = await reserve("DELIVERY_PARTNER");
      await call("accept", "POST", `${API}/${s2.id}/accept`, s2.ngoUser, {
        headers: key(),
      });
      // While the reservation is active a second reserve of the same donation is refused (409).
      await call("reserve (donation taken)", "POST", API, s2.ngoUser, {
        body: {
          donationId: s2.donationId,
          organizationId: s2.ngoOrg,
          fulfillmentMode: "DELIVERY_PARTNER",
        },
        headers: key(),
      });
      afterPickupWindow(s2);
      await call("no-show", "POST", `${API}/${s2.id}/no-show`, s2.donorUser, {
        body: { reason: CANARY.noShow },
      });
      await call(
        "appeal",
        "POST",
        `${API}/${s2.id}/no-show/appeal`,
        s2.ngoUser,
        {
          body: { statement: CANARY.appeal },
        },
      );
      await call("resolve", "POST", `${API}/${s2.id}/no-show/resolve`, ADMIN, {
        body: { decision: "overturn" },
      });
      await call(
        "history (admin, no-show)",
        "GET",
        `${API}/${s2.id}/status-history`,
        ADMIN,
      );
      await call("read (no-show)", "GET", `${API}/${s2.id}`, s2.donorUser);
      await call(
        "patterns (admin, after no-show)",
        "GET",
        `${API}/no-show-patterns?minCount=1`,
        ADMIN,
      );
      // Error shapes: bad body, no token.
      await call("reserve (bad body)", "POST", API, s2.ngoUser, {
        body: { donationId: s2.donationId, quantity: 5 },
        headers: key(),
      });
      await call("reserve (no token)", "POST", API, null, {
        body: {},
        headers: key(),
      });

      // S3: NGO cancels with a reason, replay is refused.
      const s3 = await reserve("DELIVERY_PARTNER");
      await call("cancel", "POST", `${API}/${s3.id}/cancel`, s3.ngoUser, {
        body: { reason: CANARY.cancel },
      });
      await call(
        "cancel (replay)",
        "POST",
        `${API}/${s3.id}/cancel`,
        s3.ngoUser,
        {
          body: { reason: CANARY.cancel },
        },
      );
      await call(
        "history (cancelled)",
        "GET",
        `${API}/${s3.id}/status-history`,
        s3.donorUser,
      );

      // S4: donor declines a self-pickup reservation.
      const s4 = await reserve("NGO_SELF_PICKUP");
      await call(
        "donor-approval (denied)",
        "POST",
        `${API}/${s4.id}/donor-approval`,
        s4.donorUser,
        {
          body: { approved: false },
        },
      );
      await call(
        "history (denied)",
        "GET",
        `${API}/${s4.id}/status-history`,
        s4.ngoUser,
      );

      // S5: expiry sweep over this reservation only (shared database: other suites' rows are untouched).
      const s5 = await reserve("DELIVERY_PARTNER");
      const onlyS5: ExpiryUnitOfWork = {
        run: (work) =>
          uow.run((ctx) =>
            work({
              ...ctx,
              repositories: {
                reservations: {
                  lockExpiryCandidates: () => Promise.resolve([s5.id]),
                  findById: (access, id) =>
                    ctx.repositories.reservations.findById(access, id),
                  expire: (access, id) =>
                    ctx.repositories.reservations.expire(access, id),
                },
                statusHistory: ctx.repositories.statusHistory,
              },
            }),
          ),
      };
      sweep = await runExpirySweep({
        unitOfWork: onlyS5,
        policy: { expiryPollIntervalMs: 1_000 },
        now: () => new Date(s5.deadline.getTime() + 60_000),
      });
      await call("read (expired)", "GET", `${API}/${s5.id}`, s5.ngoUser);
      await call(
        "history (expired)",
        "GET",
        `${API}/${s5.id}/status-history`,
        s5.donorUser,
      );

      // S6: consumed events. Rejection by the donation service (audit) and projection updates.
      const s6 = await reserve("DELIVERY_PARTNER");
      const rejected = rejectedEvent(s6.id, CANARY.rejected);
      const rejectedUow = uow as unknown as Pick<
        UnitOfWork<DonationRejectedRepositories, ReservationTx>,
        "run"
      >;
      consumedOutcomes.push(
        await consumeDonationRejected(rejectedUow, rejected),
      );
      consumedOutcomes.push(
        await consumeDonationRejected(rejectedUow, rejected),
      );
      const projectionUow = uow as unknown as Pick<
        UnitOfWork<DonationProjectionRepositories, ReservationTx>,
        "run"
      >;
      for (const [type, version] of [
        ["DonationUpdated", 4],
        ["DonationCancelled", 5],
        ["DonationExpired", 6],
      ] as const) {
        consumedOutcomes.push(
          await consumeDonationProjection(
            projectionUow,
            projectionEvent(type, s6.donationId, version),
          ),
        );
      }
      await call(
        "history (rejected)",
        "GET",
        `${API}/${s6.id}/status-history`,
        s6.ngoUser,
      );
      await call("read (rejected)", "GET", `${API}/${s6.id}`, s6.ngoUser);
    }

    // ---- readers of what the run emitted ---------------------------------------------------------

    async function emittedEvents(): Promise<
      { eventType: string; payload: unknown; headers: unknown }[]
    > {
      const patterns = [...reservationIds, ...donationIds].map(
        (id) => `%${id}%`,
      );
      const result = await pg.query(
        "SELECT event_type, payload, headers FROM reservation.outbox WHERE payload::text LIKE ANY($1::text[])",
        [patterns],
      );
      return (
        result.rows as {
          event_type: string;
          payload: unknown;
          headers: unknown;
        }[]
      ).map((r) => ({
        eventType: r.event_type,
        payload: r.payload,
        headers: r.headers,
      }));
    }

    async function auditRows(): Promise<Record<string, unknown>[]> {
      const result = await pg.query(
        "SELECT * FROM reservation.audit_event WHERE resource = ANY($1::text[])",
        [reservationIds.map((id) => `reservation:${id}`)],
      );
      return result.rows as Record<string, unknown>[];
    }

    // ---- tests -----------------------------------------------------------------------------------

    test("every scenario ran and produced the expected outcomes", async () => {
      const ok = (label: string): Recorded => {
        const found = responses.find((r) => r.label === label);
        assert.ok(found, `missing ${label}`);
        return found;
      };
      for (const label of [
        "reserve",
        "donor-approval",
        "read (NGO)",
        "list (admin)",
        "history (NGO)",
        "patterns (admin)",
        "internal active",
        "accept",
        "no-show",
        "appeal",
        "resolve",
        "cancel",
        "donor-approval (denied)",
      ]) {
        assert.ok(
          ok(label).status >= 200 && ok(label).status < 300,
          `${label}: ${String(ok(label).status)} ${ok(label).text}`,
        );
      }
      assert.equal(ok("read (outsider 404)").status, 404);
      assert.equal(ok("patterns (NGO 403)").status, 403);
      assert.equal(ok("reserve (donation taken)").status, 409);
      assert.equal(ok("reserve (bad body)").status, 400);
      assert.equal(ok("reserve (no token)").status, 401);
      assert.equal(ok("cancel (replay)").status, 409);
      assert.equal(
        sweep.expired,
        1,
        "the expiry sweep expired the reservation",
      );
      assert.deepEqual(consumedOutcomes, [
        "APPLIED",
        "DUPLICATE",
        "APPLIED",
        "APPLIED",
        "APPLIED",
      ]);
      const types = new Set((await emittedEvents()).map((e) => e.eventType));
      for (const expected of [
        "DonationReserved",
        "ReservationAccepted",
        "PickupDetailsAuthorized",
        "ReservationCancelled",
        "ReservationExpired",
        "AuditEventRecorded",
      ]) {
        assert.ok(types.has(expected), `no ${expected} event was emitted`);
      }
      const actions = new Set((await auditRows()).map((r) => r["action"]));
      for (const expected of [
        "reservation.create",
        "reservation.accept",
        "reservation.donor_approval",
        "reservation.cancel",
        "reservation.expire",
        "reservation.no_show",
        "reservation.appeal",
        "reservation.appeal_resolve",
        "reservation.reject",
        "access.denied",
      ]) {
        assert.ok(actions.has(expected), `no ${expected} audit row`);
      }
    });

    test("AC-020, PRV-001: the guard finds nothing in any response body", () => {
      assert.ok(
        responses.length > 30,
        `only ${String(responses.length)} fixtures`,
      );
      for (const r of responses) {
        assert.deepEqual(
          findPrivateData(r.json),
          [],
          `${r.label}: private data in the response`,
        );
      }
    });

    test("PRV-004: every successful response is Cache-Control: no-store", () => {
      for (const r of responses.filter((x) => x.status < 300)) {
        assert.equal(r.cacheControl, "no-store", r.label);
      }
    });

    test("EVT-006, PRV-003: the guard finds nothing in any emitted event envelope, payload or header", async () => {
      const events = await emittedEvents();
      assert.ok(events.length > 10, `only ${String(events.length)} events`);
      for (const e of events) {
        assert.deepEqual(
          findPrivateData(e.payload),
          [],
          `${e.eventType} payload`,
        );
        assert.deepEqual(
          findPrivateData(e.headers),
          [],
          `${e.eventType} headers`,
        );
      }
      // No notification-facing event carries address or contact vocabulary at all.
      const text = JSON.stringify(events);
      assert.doesNotMatch(text, /address|phone|e-?mail|contact/i);
    });

    test("NFR-004: the guard finds nothing in any audit row, and audit carries no address or contact", async () => {
      const rows = await auditRows();
      assert.ok(rows.length > 10, `only ${String(rows.length)} audit rows`);
      for (const row of rows) {
        assert.deepEqual(
          findPrivateData(row),
          [],
          `audit ${String(row["action"])}`,
        );
      }
      assert.doesNotMatch(
        JSON.stringify(rows),
        /address|phone|e-?mail|contact/i,
      );
    });

    test("free-text reasons and statements are absent from events and audit", async () => {
      const emitted = JSON.stringify([
        await emittedEvents(),
        await auditRows(),
      ]);
      for (const canary of Object.values(CANARY)) {
        assert.ok(
          !emitted.includes(canary),
          `${canary} leaked into events or audit`,
        );
      }
    });

    test("free-text reasons appear only in the status-history reads; the appeal statement in no response", async () => {
      const histories = responses.filter((r) => r.label.startsWith("history"));
      assert.ok(histories.length >= 5);
      for (const canary of HISTORY_CANARIES) {
        assert.ok(
          histories.some((r) => r.text.includes(canary)),
          `${canary} is missing from the status-history reads`,
        );
      }
      for (const r of responses.filter((x) => !x.label.startsWith("history"))) {
        for (const canary of Object.values(CANARY)) {
          assert.ok(!r.text.includes(canary), `${r.label} exposes ${canary}`);
        }
      }
      for (const r of histories) {
        assert.ok(
          !r.text.includes(CANARY.appeal),
          `${r.label} exposes the appeal statement`,
        );
      }
    });

    test("the free text is stored (so the absence checks above are meaningful)", async () => {
      const stored = await queryOne<{
        appeal_statement: string;
        reason: string;
      }>(
        pg,
        "SELECT appeal_statement, reason FROM reservation.no_show_record WHERE appeal_statement = $1",
        [CANARY.appeal],
      );
      assert.equal(stored?.appeal_statement, CANARY.appeal);
      assert.equal(stored?.reason, CANARY.noShow);
    });

    test("PRV-003: consent record exists for every donor approval grant", async () => {
      const row = await queryOne<{ n: string }>(
        pg,
        "SELECT count(*) AS n FROM reservation.consent_record WHERE reservation_id = ANY($1::uuid[])",
        [reservationIds],
      );
      assert.ok(Number(row?.n) >= 1);
      assert.equal(
        responses.find((r) => r.label === "donor-approval")?.status,
        200,
      );
    });
  },
);
