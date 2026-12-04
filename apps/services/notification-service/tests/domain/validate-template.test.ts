import assert from "node:assert/strict";
import { test } from "node:test";
import { findNotificationTypeDefinition } from "../../src/modules/notification/domain/notification-type-catalog.ts";
import type { NotificationTypeDefinition } from "../../src/modules/notification/domain/notification-type-catalog.ts";
import { validateTemplate } from "../../src/modules/notification/domain/validate-template.ts";

const accepted = findNotificationTypeDefinition("RESERVATION_ACCEPTED");

test("a template using only allow-listed placeholders is valid", () => {
  assert.ok(accepted);
  assert.deepEqual(
    validateTemplate(accepted, {
      titlePattern: "Reservation accepted",
      bodyPattern: "Reservation {reservationId} was accepted.",
    }),
    { valid: true },
  );
});

test("a placeholder outside the allow-list is rejected (FR-021)", () => {
  assert.ok(accepted);
  const result = validateTemplate(accepted, {
    titlePattern: "Reservation accepted",
    bodyPattern: "Call {contactPhone} now.",
  });
  assert.equal(result.valid, false);
  assert.ok(
    !result.valid &&
      result.reasons.includes("bodyPattern: PLACEHOLDER_NOT_ALLOWED"),
  );
});

test("a forbidden-field fixture is caught by the private-data guard (PRV-002)", () => {
  const unsafe: NotificationTypeDefinition = {
    notificationType: "TEST",
    category: "SYSTEM",
    roleTarget: new Set(["DONOR_ADMIN"]),
    deepLinkPattern: "/donations",
    allowedPlaceholderFields: new Set(["pickupAddress"]),
  };
  const result = validateTemplate(unsafe, {
    titlePattern: "At {pickupAddress}",
    bodyPattern: "x",
  });
  assert.equal(result.valid, false);
  assert.ok(
    !result.valid && result.reasons.includes("privateData: forbidden-key"),
  );
});

test("a literal email address in the body is rejected (PRV-002)", () => {
  assert.ok(accepted);
  const result = validateTemplate(accepted, {
    titlePattern: "Reservation accepted",
    bodyPattern: "Write to help@example.com for details.",
  });
  assert.equal(result.valid, false);
  assert.ok(
    !result.valid && result.reasons.includes("privateData: email-value"),
  );
});

test("empty, oversized and malformed patterns are rejected", () => {
  assert.ok(accepted);
  for (const [template, reason] of [
    [{ titlePattern: " ", bodyPattern: "x" }, "titlePattern: EMPTY"],
    [
      { titlePattern: "x".repeat(501), bodyPattern: "x" },
      "titlePattern: TOO_LONG",
    ],
    [
      { titlePattern: "{broken", bodyPattern: "x" },
      "titlePattern: MALFORMED_PLACEHOLDER",
    ],
  ] as const) {
    const result = validateTemplate(accepted, template);
    assert.equal(result.valid, false);
    assert.ok(!result.valid && result.reasons.includes(reason), reason);
  }
});

test("a deep-link pattern that cannot build is rejected (FR-024)", () => {
  const broken: NotificationTypeDefinition = {
    notificationType: "TEST",
    category: "SYSTEM",
    roleTarget: new Set(["DONOR_ADMIN"]),
    deepLinkPattern: "/x/{unlisted}",
    allowedPlaceholderFields: new Set(["donationId"]),
  };
  const result = validateTemplate(broken, {
    titlePattern: "t",
    bodyPattern: "b",
  });
  assert.equal(result.valid, false);
  assert.ok(
    !result.valid &&
      result.reasons.includes("deepLinkPattern: PLACEHOLDER_NOT_ALLOWED"),
  );
});
