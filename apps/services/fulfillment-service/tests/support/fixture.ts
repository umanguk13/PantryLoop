import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import {
  InMemoryServiceIdentityVerifier,
  type AuthProvider,
} from "@pantryloop/backend-common";
import { z } from "zod";
import type { EventEnvelope } from "@pantryloop/contracts";
import { createApp } from "../../src/app.ts";
import { serviceConfigSchema } from "../../src/config/config.ts";
import { createObservability } from "../../src/observability/observability.ts";
import {
  FulfillmentService,
  type CommandBody,
  type CommandName,
} from "../../src/modules/fulfillment/application/fulfillment-service.ts";
import { consumeFulfillmentEvent } from "../../src/modules/fulfillment/application/consume-events.ts";
import { StubOwnerClients } from "../../src/modules/fulfillment/infrastructure/clients/index.ts";
import type { Actor } from "../../src/modules/fulfillment/infrastructure/clients/ports.ts";
import { createPrismaClient } from "../../src/modules/fulfillment/infrastructure/prisma/client.ts";
import { InMemoryEvidenceStorage } from "../../src/modules/fulfillment/infrastructure/storage/in-memory-storage.ts";
import { createFulfillmentRouters } from "../../src/modules/fulfillment/presentation/routers.ts";
import type { FulfillmentPolicyConfig } from "../../src/modules/fulfillment/infrastructure/policy/policy-config.ts";
import { connect, runtimeUrl, migrationUrl } from "../integration/db.ts";

export async function fixture(
  mode: "NGO_SELF_PICKUP" | "DELIVERY_PARTNER" = "NGO_SELF_PICKUP",
  policyOverrides: Partial<FulfillmentPolicyConfig> = {},
) {
  assert.ok(runtimeUrl && migrationUrl);
  const cleanupUrl = migrationUrl;
  assert.ok(
    ["localhost", "127.0.0.1", "::1", "[::1]"].includes(
      new URL(runtimeUrl).hostname,
    ),
  );
  const prisma = createPrismaClient({ databaseUrl: runtimeUrl });
  const clients = new StubOwnerClients();
  const ids = {
    reservation: randomUUID(),
    donation: randomUUID(),
    ngo: randomUUID(),
    donor: randomUUID(),
    partner: randomUUID(),
    unrelated: randomUUID(),
  };
  const actors = {
    donor: { userId: randomUUID(), platformAdmin: false },
    ngo: { userId: randomUUID(), platformAdmin: false },
    operator: { userId: randomUUID(), platformAdmin: false },
    replacement: { userId: randomUUID(), platformAdmin: false },
    deliveryAdmin: { userId: randomUUID(), platformAdmin: false },
    admin: { userId: randomUUID(), platformAdmin: true },
    stranger: { userId: randomUUID(), platformAdmin: false },
  };
  for (const actor of Object.values(actors))
    clients.accounts.set(actor.userId, {
      active: true,
      platformAdmin: actor.platformAdmin,
    });
  for (const [actor, organizationId, role, organizationType] of [
    [actors.donor, ids.donor, "DONOR_ADMIN", "DONOR"],
    [actors.ngo, ids.ngo, "NGO_ADMIN", "NGO"],
    [actors.operator, ids.partner, "DELIVERY_OPERATOR", "DELIVERY_PARTNER"],
    [actors.replacement, ids.partner, "DELIVERY_OPERATOR", "DELIVERY_PARTNER"],
    [actors.deliveryAdmin, ids.partner, "DELIVERY_ADMIN", "DELIVERY_PARTNER"],
    [actors.stranger, ids.unrelated, "NGO_ADMIN", "NGO"],
  ] as const) {
    clients.membershipMap.set(actor.userId, [
      {
        organizationId,
        role,
        organizationType,
        status: "ACTIVE",
        organizationStatus: "VERIFIED",
      },
    ]);
  }
  clients.donations.set(ids.donation, {
    donationId: ids.donation,
    donorOrganizationId: ids.donor,
    quantity: "10",
    unitCode: "kg",
    aggregateVersion: 1,
  });
  clients.reservations.set(ids.donation, {
    reservationId: ids.reservation,
    donationId: ids.donation,
    donorOrganizationId: ids.donor,
    ngoOrganizationId: ids.ngo,
    fulfillmentMode: mode,
    status: "ACCEPTED",
    aggregateVersion: 3,
  });
  clients.pickups.set(ids.donation, {
    donationId: ids.donation,
    exactAddress: "Synthetic approved address",
    exactLat: 0,
    exactLng: 0,
    pickupInstructions: null,
  });
  clients.dropoffs.set(ids.ngo, {
    organizationId: ids.ngo,
    exactAddress: "Synthetic recipient address",
    exactLat: 0,
    exactLng: 0,
  });
  const config = serviceConfigSchema.parse({
    SERVICE_NAME: "fulfillment-service",
    PORT: 3005,
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    RATE_LIMIT_SENSITIVE_MAX: 10000,
    RATE_LIMIT_SENSITIVE_WINDOW_SECONDS: 60,
  });
  const { logger, metrics } = createObservability(config);
  const storage = new InMemoryEvidenceStorage();
  let now = new Date();
  const service = new FulfillmentService({
    prisma,
    clients,
    logger,
    otpSecret: "synthetic-only-test-secret-0123456789",
    now: () => now,
    storage,
    policy: {
      otp: { format: "NUMERIC_6", ttlSeconds: 300, maxAttempts: 3 },
      locationGrantTtlSeconds: 600,
      deliverySelfAssignmentEnabled: true,
      listDefaultLimit: 20,
      listMaxLimit: 100,
      evidence: {
        maxSizeBytes: 100000,
        allowedContentTypes: ["image/jpeg", "image/png"],
        signedUrlTtlSeconds: 60,
      },
      ...policyOverrides,
    },
  });
  const events: EventEnvelope[] = [];
  function event(
    eventType: string,
    payload: Record<string, unknown>,
    version = 1,
  ): EventEnvelope {
    const aggregateId = eventType.startsWith("Donation")
      ? ids.donation
      : eventType === "MembershipChanged" ||
          eventType === "OrganizationSuspended"
        ? ids.partner
        : ids.reservation;
    const producer = eventType.startsWith("Donation")
      ? "donation-service"
      : eventType === "MembershipChanged" ||
          eventType === "OrganizationSuspended"
        ? "organization-service"
        : "reservation-service";
    const result = {
      eventId: randomUUID(),
      eventType,
      schemaVersion: 1,
      occurredAt: now.toISOString(),
      producer,
      aggregateId,
      correlationId: randomUUID(),
      causationId: null,
      payload: { ...payload, aggregateVersion: version },
    };
    events.push(result);
    return result;
  }
  const accepted = () =>
    event("ReservationAccepted", {
      reservationId: ids.reservation,
      donationId: ids.donation,
      donorOrganizationId: ids.donor,
      ngoOrganizationId: ids.ngo,
      fulfillmentMode: mode,
    });
  const authorize = () =>
    consumeFulfillmentEvent(
      service,
      event(
        "PickupDetailsAuthorized",
        {
          reservationId: ids.reservation,
          donationId: ids.donation,
          ngoOrganizationId: ids.ngo,
          consentPolicyVersion: "synthetic-v1",
        },
        2,
      ),
    );
  let server: Server | undefined;
  async function http() {
    const auth: AuthProvider = {
      verifyAccessToken: async (token) =>
        Object.values(actors).some((a) => a.userId === token)
          ? {
              userId: token,
              provider: "supabase",
              claims: {},
              expiresAt: Math.floor(Date.now() / 1000) + 3600,
            }
          : { reason: "invalid" },
    };
    const verifier = new InMemoryServiceIdentityVerifier();
    verifier.issue("scoped-test-service", {
      caller: "impact-service",
      audience: "fulfillment-service",
      scopes: ["fulfillment:read-snapshot"],
      expiresAt: Date.now() + 60000,
    });
    const app = createApp({
      config,
      logger,
      metrics,
      checks: [],
      isShuttingDown: () => false,
      domainRouters: createFulfillmentRouters({
        service,
        config,
        auth,
        verifier,
      }),
    });
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return `http://127.0.0.1:${address.port}`;
  }
  const command = async (
    actor: Actor,
    id: string,
    name: CommandName,
    body: CommandBody = {},
    key = randomUUID(),
    task = false,
  ) => service.command(actor, id, name, body, key, randomUUID(), task);
  const create = async () => {
    await consumeFulfillmentEvent(service, accepted());
    return prisma.fulfillment.findUniqueOrThrow({
      where: { reservationId: ids.reservation },
      include: { deliveryTask: true },
    });
  };
  async function selfPickup() {
    const row = await create();
    await authorize();
    await command(actors.ngo, row.id, "collector", {
      collectorUserId: actors.ngo.userId,
    });
    const otp = await command(actors.ngo, row.id, "otp", { purpose: "PICKUP" });
    assert.equal(typeof otp["code"], "string");
    await command(actors.donor, row.id, "pickup-confirmation", {
      code: String(otp["code"]),
    });
    return row;
  }
  async function assign() {
    const row = await create();
    assert.ok(row.deliveryTask);
    await command(
      actors.admin,
      row.deliveryTask.id,
      "assign",
      { operatorUserId: actors.operator.userId, partnerOrgId: ids.partner },
      randomUUID(),
      true,
    );
    return { row, taskId: row.deliveryTask.id };
  }
  async function deliveryPickup() {
    const { row, taskId } = await assign();
    await command(actors.donor, row.id, "consents", {
      kind: "DONOR_PICKUP_CONSENT",
      policyVersion: "synthetic-v1",
    });
    await command(actors.ngo, row.id, "consents", {
      kind: "NGO_DROPOFF_CONSENT",
      policyVersion: "synthetic-v1",
    });
    await command(actors.operator, taskId, "accept", {}, randomUUID(), true);
    const otp = await command(actors.operator, row.id, "otp", {
      purpose: "PICKUP",
    });
    await command(actors.donor, row.id, "pickup-confirmation", {
      code: String(otp["code"]),
    });
    await command(actors.donor, row.id, "handover", { quantity: "10" });
    return { row, taskId };
  }
  async function cleanup() {
    const running = server;
    if (running) {
      running.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        running.close((error) => (error ? reject(error) : resolve())),
      );
    }
    await prisma.$disconnect();
    const db = await connect(cleanupUrl);
    try {
      await db.query("BEGIN");
      const rows = await db.query(
        "SELECT id FROM fulfillment.fulfillment WHERE reservation_id=$1",
        [ids.reservation],
      );
      const rowIds = rows.rows.map((r) => z.uuid().parse(r["id"]));
      if (rowIds.length) {
        await db.query(
          "DELETE FROM fulfillment.outbox WHERE payload->>'aggregateId'=ANY($1::text[]) OR payload->'payload'->>'resource'=ANY($1::text[])",
          [rowIds],
        );
        await db.query(
          "DELETE FROM fulfillment.audit_event WHERE resource=ANY($1::text[])",
          [rowIds],
        );
        for (const table of [
          "location_access_grant",
          "otp",
          "evidence_item",
          "incident",
          "quantity_adjustment",
          "fulfillment_status_history",
          "consent_record",
        ]) {
          await db.query(
            `DELETE FROM fulfillment.${table} WHERE fulfillment_id=ANY($1::uuid[])`,
            [rowIds],
          );
        }
        await db.query(
          "DELETE FROM fulfillment.assignment WHERE delivery_task_id IN (SELECT id FROM fulfillment.delivery_task WHERE fulfillment_id=ANY($1::uuid[]))",
          [rowIds],
        );
        await db.query(
          "DELETE FROM fulfillment.delivery_task WHERE fulfillment_id=ANY($1::uuid[])",
          [rowIds],
        );
        await db.query(
          "DELETE FROM fulfillment.fulfillment WHERE id=ANY($1::uuid[])",
          [rowIds],
        );
      }
      await db.query(
        "DELETE FROM fulfillment.idempotency_record WHERE user_id=ANY($1::uuid[])",
        [Object.values(actors).map((a) => a.userId)],
      );
      await db.query(
        "DELETE FROM fulfillment.pickup_authorization WHERE reservation_id=$1",
        [ids.reservation],
      );
      await db.query(
        "DELETE FROM fulfillment.source_event_checkpoint WHERE aggregate_id=ANY($1::uuid[])",
        [
          [
            ...Object.values(ids),
            ...Object.values(actors).map((a) => a.userId),
          ],
        ],
      );
      await db.query(
        "DELETE FROM fulfillment.inbox WHERE event_id=ANY($1::uuid[]) AND consumer='fulfillment-service'",
        [events.map((e) => e.eventId)],
      );
      await db.query("COMMIT");
    } finally {
      await db.end();
    }
  }
  return {
    service,
    prisma,
    clients,
    storage,
    ids,
    actors,
    config,
    events,
    event,
    accepted,
    authorize,
    create,
    command,
    selfPickup,
    assign,
    deliveryPickup,
    http,
    cleanup,
    advance: (milliseconds: number) => {
      now = new Date(now.getTime() + milliseconds);
    },
  };
}
export type Fixture = Awaited<ReturnType<typeof fixture>>;
