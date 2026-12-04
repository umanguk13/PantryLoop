import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  buildForwardHeaders,
  isTrustedContextHeader,
} from "../src/middleware/downstream-proxy.ts";

const context = {
  userId: "user-1",
  activeOrganizationId: "org-1",
  roles: ["NGO_ADMIN", "NGO_STAFF"],
};

describe("buildForwardHeaders", () => {
  test("discards client-supplied trusted headers and sets them from the context", () => {
    const headers = buildForwardHeaders({
      inbound: {
        "x-user-id": "attacker",
        "X-Active-Organization-Id": "evil-org",
        "x-user-roles": "PLATFORM_ADMIN",
        "x-user-email": "a@b.c",
        "x-auth-token": "t",
      },
      context,
      correlationId: "cid-1",
    });
    assert.equal(headers.get("x-user-id"), "user-1");
    assert.equal(headers.get("x-active-organization-id"), "org-1");
    assert.equal(headers.get("x-user-roles"), "NGO_ADMIN,NGO_STAFF");
    assert.equal(headers.get("x-user-email"), null);
    assert.equal(headers.get("x-auth-token"), null);
  });

  test("anonymous callers get no trusted headers, even when the client sends them", () => {
    const headers = buildForwardHeaders({
      inbound: { "x-user-id": "attacker", "x-user-roles": "PLATFORM_ADMIN" },
      context: undefined,
      correlationId: "cid-1",
    });
    assert.equal(headers.get("x-user-id"), null);
    assert.equal(headers.get("x-user-roles"), null);
    assert.equal(headers.get("x-active-organization-id"), null);
  });

  test("omits the active organization header when none is active", () => {
    const headers = buildForwardHeaders({
      inbound: { "x-active-organization-id": "evil-org" },
      context: { ...context, activeOrganizationId: undefined },
      correlationId: "cid-1",
    });
    assert.equal(headers.get("x-active-organization-id"), null);
  });

  test("passes authorization, idempotency-key and accept-language unchanged; drops others", () => {
    const headers = buildForwardHeaders({
      inbound: {
        authorization: "Bearer abc",
        "idempotency-key": "k-1",
        "accept-language": "gu-IN,en;q=0.5",
        cookie: "secret=1",
        "x-correlation-id": "client-cid",
      },
      context,
      correlationId: "gateway-cid",
    });
    assert.equal(headers.get("authorization"), "Bearer abc");
    assert.equal(headers.get("idempotency-key"), "k-1");
    assert.equal(headers.get("accept-language"), "gu-IN,en;q=0.5");
    assert.equal(headers.get("cookie"), null);
    assert.equal(headers.get("x-correlation-id"), "gateway-cid");
  });

  test("isTrustedContextHeader is case-insensitive", () => {
    assert.equal(isTrustedContextHeader("X-User-Id"), true);
    assert.equal(isTrustedContextHeader("accept"), false);
  });
});
