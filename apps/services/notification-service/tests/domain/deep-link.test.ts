import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDeepLink } from "../../src/modules/notification/domain/deep-link.ts";
import type { NotificationTypeDefinition } from "../../src/modules/notification/domain/notification-type-catalog.ts";

const def = (
  deepLinkPattern: string,
  allowed: readonly string[],
): NotificationTypeDefinition => ({
  notificationType: "TEST",
  category: "SYSTEM",
  roleTarget: new Set(["DONOR_ADMIN"]),
  deepLinkPattern,
  allowedPlaceholderFields: new Set(allowed),
});

test("a valid placeholder map builds the link", () => {
  assert.equal(
    buildDeepLink(def("/reservations/{reservationId}", ["reservationId"]), {
      reservationId: "11111111-1111-4111-8111-111111111111",
    }),
    "/reservations/11111111-1111-4111-8111-111111111111",
  );
  assert.equal(
    buildDeepLink(def("/donations", ["donationId"]), {}),
    "/donations",
  );
});

test("a pattern placeholder outside the allow-list is rejected", () => {
  assert.deepEqual(
    buildDeepLink(def("/x/{other}", ["reservationId"]), { other: "a" }),
    { rejected: true, reason: "PLACEHOLDER_NOT_ALLOWED" },
  );
});

test("a free-text value in a path segment is rejected", () => {
  for (const value of ["has space", "a/b", "a?b", "", "x".repeat(129)]) {
    assert.deepEqual(
      buildDeepLink(def("/x/{id}", ["id"]), { id: value }),
      { rejected: true, reason: "PLACEHOLDER_VALUE_NOT_IDENTIFIER" },
      JSON.stringify(value),
    );
  }
});

test("a missing placeholder value is rejected", () => {
  assert.deepEqual(buildDeepLink(def("/x/{id}", ["id"]), {}), {
    rejected: true,
    reason: "PLACEHOLDER_VALUE_MISSING",
  });
});

test("query strings, fragments and relative patterns are rejected", () => {
  assert.deepEqual(buildDeepLink(def("/x?q={id}", ["id"]), { id: "a" }), {
    rejected: true,
    reason: "PATTERN_CARRIES_QUERY_OR_FRAGMENT",
  });
  assert.deepEqual(buildDeepLink(def("/x#f", ["id"]), { id: "a" }), {
    rejected: true,
    reason: "PATTERN_CARRIES_QUERY_OR_FRAGMENT",
  });
  assert.deepEqual(buildDeepLink(def("x/{id}", ["id"]), { id: "a" }), {
    rejected: true,
    reason: "PATTERN_NOT_ABSOLUTE",
  });
});

test("an uppercase or malformed literal segment is rejected", () => {
  assert.deepEqual(buildDeepLink(def("/X/{id}", ["id"]), { id: "a" }), {
    rejected: true,
    reason: "PLACEHOLDER_NOT_ALLOWED",
  });
});
