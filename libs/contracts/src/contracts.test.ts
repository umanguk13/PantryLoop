import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findPrivateData,
  validateErrorEnvelope,
  validateEventEnvelope,
} from "./index.ts";

const validError = {
  error: {
    code: "RESERVATION_NOT_ALLOWED",
    message: "Not allowed.",
    correlationId: "req-123",
  },
};

const validEvent = () => ({
  eventId: "0b0c4f0e-3f7e-4f57-9d8e-1a2b3c4d5e6f",
  eventType: "FulfillmentPickedUp",
  schemaVersion: 1,
  occurredAt: "2026-11-24T10:15:00Z",
  correlationId: "req-123",
  causationId: null as string | null,
  producer: "fulfillment-service",
  aggregateId: "task-1",
  payload: { quantity: 12, unit: "kg" } as Record<string, unknown>,
});

test("error envelope: valid samples", () => {
  assert.equal(validateErrorEnvelope(validError).valid, true);
  const withDetails = {
    error: { ...validError.error, details: { field: "quantity" } },
  };
  assert.equal(validateErrorEnvelope(withDetails).valid, true);
});

test("error envelope: invalid samples", () => {
  const bad: unknown[] = [
    null,
    {},
    { error: { code: "lower_case", message: "x", correlationId: "c" } },
    { error: { code: "X", message: "", correlationId: "c" } },
    { error: { code: "X", message: "x" } },
    { error: { code: "X", message: "x", correlationId: "has space" } },
    { error: { ...validError.error, stack: "at foo" } },
    { ...validError, extra: 1 },
  ];
  for (const sample of bad)
    assert.equal(
      validateErrorEnvelope(sample).valid,
      false,
      JSON.stringify(sample),
    );
});

test("error envelope: details carrying contact data are rejected", () => {
  const result = validateErrorEnvelope({
    error: { ...validError.error, details: { phone: "x" } },
  });
  assert.equal(result.valid, false);
});

test("event envelope: valid samples", () => {
  assert.equal(validateEventEnvelope(validEvent()).valid, true);
  const caused = {
    ...validEvent(),
    causationId: "1b0c4f0e-3f7e-4f57-9d8e-1a2b3c4d5e6f",
  };
  assert.equal(validateEventEnvelope(caused).valid, true);
});

test("event envelope: invalid samples", () => {
  const mutate = (patch: Record<string, unknown>) => ({
    ...validEvent(),
    ...patch,
  });
  const bad: unknown[] = [
    null,
    "event",
    mutate({ eventId: "not-a-uuid" }),
    mutate({ eventType: "lowerCase" }),
    mutate({ schemaVersion: 0 }),
    mutate({ schemaVersion: "1" }),
    mutate({ occurredAt: "yesterday" }),
    mutate({ producer: "api-gateway" }),
    mutate({ aggregateId: "" }),
    mutate({ payload: "x" }),
    mutate({ unexpected: true }),
  ];
  for (const sample of bad)
    assert.equal(
      validateEventEnvelope(sample).valid,
      false,
      JSON.stringify(sample),
    );
  for (const field of Object.keys(validEvent())) {
    const missing: Record<string, unknown> = { ...validEvent() };
    delete missing[field];
    assert.equal(
      validateEventEnvelope(missing).valid,
      false,
      `missing ${field}`,
    );
  }
});

test("event envelope: payloads with private address or contact data are rejected", () => {
  const payloads: Record<string, unknown>[] = [
    { exactAddress: "12 MG Road" },
    { pickup: { address_line_1: "x" } },
    { contactPerson: "A" },
    { items: [{ phoneNumber: "1" }] },
    { donorEmail: "a@b.co" },
    { privateLatitude: 23.0 },
    { note: "mail me at someone@example.org" },
    { note: "+91 98765 43210" },
  ];
  for (const payload of payloads) {
    const result = validateEventEnvelope({ ...validEvent(), payload });
    assert.equal(result.valid, false, JSON.stringify(payload));
    assert.ok(!result.valid && result.privateData.length > 0);
  }
});

test("private data guard: ordinary payload fields pass", () => {
  assert.deepEqual(
    findPrivateData({
      reservationId: "r-1",
      quantity: 5,
      publicLabel: "Bakery",
      locality: "Navrangpura",
    }),
    [],
  );
});
