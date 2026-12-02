import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createReservationTenantScope,
  type ReservationActingAs,
} from "../../src/modules/reservation/domain/tenant-scope.ts";

test("factory carries the supplied identity fields for each actingAs (SEC-003)", () => {
  for (const actingAs of [
    "NGO",
    "DONOR",
    "PLATFORM_ADMIN",
  ] as const satisfies readonly ReservationActingAs[]) {
    const scope = createReservationTenantScope({
      reservationId: "r-1",
      callerUserId: "u-1",
      actingAs,
      organizationId: "o-1",
    });
    assert.equal(scope.reservationId, "r-1");
    assert.equal(scope.callerUserId, "u-1");
    assert.equal(scope.actingAs, actingAs);
    assert.equal(scope.organizationId, "o-1");
  }
});

test("scope is frozen and copies only the declared fields", () => {
  const input = {
    reservationId: "r-1",
    callerUserId: "u-1",
    actingAs: "NGO" as const,
    organizationId: "o-1",
    injected: "x",
  };
  const scope = createReservationTenantScope(input);
  assert.ok(Object.isFrozen(scope));
  assert.equal("injected" in scope, false);
  assert.throws(() => {
    (scope as { organizationId: string }).organizationId = "o-2";
  }, TypeError);
  input.organizationId = "o-9";
  assert.equal(scope.organizationId, "o-1");
});
