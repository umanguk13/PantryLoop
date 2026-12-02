import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createLogger, getCorrelationId } from "@pantryloop/backend-common";
import type { EventEnvelope } from "@pantryloop/contracts";
import {
  CONSUMED_EVENT_TYPES,
  createConsumedEventHandler,
  createFulfillmentConsumer,
} from "../../src/messaging/runtime.ts";

const id = "9ee7e15d-8665-4e27-a9c1-a74fa60b13ed";
const reservation = {
  reservationId: id,
  donationId: id,
  ngoOrganizationId: id,
  aggregateVersion: 1,
};
const payloads: Record<string, Record<string, unknown>> = {
  ReservationAccepted: {
    ...reservation,
    donorOrganizationId: id,
    fulfillmentMode: "NGO_SELF_PICKUP",
  },
  PickupDetailsAuthorized: { ...reservation, consentPolicyVersion: "v1" },
  ReservationCancelled: {
    ...reservation,
    donorOrganizationId: id,
    cancelledBy: "NGO",
    noShow: false,
  },
  ReservationExpired: { ...reservation, priorStatus: "ACCEPTED" },
  OrganizationSuspended: {
    organizationId: id,
    aggregateVersion: 1,
    previousStatus: "VERIFIED",
  },
  MembershipChanged: {
    organizationId: id,
    userId: id,
    role: "NGO_STAFF",
    action: "REMOVED",
  },
  DonationPaused: {
    donationId: id,
    aggregateVersion: 1,
    pauseKind: "DONOR",
    reservable: false,
  },
  DonationCancelled: {
    donationId: id,
    donorOrganizationId: id,
    aggregateVersion: 1,
    reasonCode: "CANCELLED",
  },
};

function event(type: string, payload: Record<string, unknown>): EventEnvelope {
  return {
    eventId: randomUUID(),
    eventType: type,
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    correlationId: "corr",
    causationId: null,
    producer: "reservation-service",
    aggregateId: id,
    payload,
  };
}

test("valid inbound events reach the transactional handler and invalid payloads throw", async () => {
  const seen: EventEnvelope[] = [];
  const handler = createConsumedEventHandler(async (value) => {
    seen.push(value);
  });
  for (const type of CONSUMED_EVENT_TYPES) {
    const input = event(type, payloads[type] ?? {});
    await handler(input);
    assert.equal(seen.at(-1), input);
    await assert.rejects(() =>
      handler(event(type, { ...payloads[type], address: "private" })),
    );
    await assert.rejects(() => handler(event(type, {})));
  }
  await assert.rejects(() => handler(event("Unknown", {})));
  assert.equal(seen.length, 8);
});

test("handler failures propagate for bounded broker retry and dead-lettering", async () => {
  const handler = createConsumedEventHandler(async () => {
    throw new Error("failed");
  });
  await assert.rejects(
    () =>
      handler(
        event("ReservationAccepted", payloads["ReservationAccepted"] ?? {}),
      ),
    /failed/,
  );
});

test("pickup authorization accepts only an optional UUID consent reference", async () => {
  const handler = createConsumedEventHandler(() => Promise.resolve());
  const payload = payloads["PickupDetailsAuthorized"] ?? {};
  await handler(
    event("PickupDetailsAuthorized", { ...payload, consentRecordId: id }),
  );
  await assert.rejects(() =>
    handler(
      event("PickupDetailsAuthorized", {
        ...payload,
        consentRecordId: "invalid",
      }),
    ),
  );
});

test("AMQP consumer retries transient failures and dead-letters exhausted delivery", async () => {
  let callback: ((message: unknown) => void) | undefined;
  let finish: ((result: string) => void) | undefined;
  const channel = {
    prefetch: () => Promise.resolve(),
    consume: async (_queue: string, handler: (message: unknown) => void) => {
      callback = handler;
      return { consumerTag: "test" };
    },
    ack: () => finish?.("ack"),
    nack: (_message: unknown, _all: boolean, requeue: boolean) =>
      finish?.(requeue ? "requeue" : "dead-letter"),
    cancel: () => Promise.resolve(),
    close: () => Promise.resolve(),
  };
  let attempts = 0;
  let fail = false;
  const consumer = createFulfillmentConsumer({
    connection: {
      createConfirmChannel: async () => channel,
    } as unknown as Parameters<
      typeof createFulfillmentConsumer
    >[0]["connection"],
    publisher: { publish: () => Promise.resolve() },
    logger: createLogger({ service: "test", level: "silent" }),
    maxAttempts: 3,
    sleep: () => Promise.resolve(),
    consume: async () => {
      attempts++;
      assert.equal(getCorrelationId(), "header-correlation");
      if (fail || attempts < 3) throw new Error("transient");
    },
  });
  await consumer.start();
  const deliver = async () => {
    const result = new Promise<string>((resolve) => {
      finish = resolve;
    });
    callback?.({
      content: Buffer.from(
        JSON.stringify(
          event("ReservationAccepted", payloads["ReservationAccepted"] ?? {}),
        ),
      ),
      properties: { headers: { correlationId: "header-correlation" } },
    });
    return result;
  };
  assert.equal(await deliver(), "ack");
  assert.equal(attempts, 3);
  fail = true;
  assert.equal(await deliver(), "dead-letter");
  assert.equal(attempts, 6);
  await consumer.stop();
});
