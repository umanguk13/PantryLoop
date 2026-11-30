import { BehaviorSubject, Subject } from "rxjs";
import { describe, expect, test, vi } from "vitest";
import type { Membership } from "@pantryloop/frontend/shared/models";
import type { SessionEvent } from "./auth-adapter.ts";
import {
  OutcomeHandler,
  type ObservedApiOutcome,
  type OutcomeAdapter,
} from "./api-outcome-handler.ts";
import { ReturnRouteStore } from "./return-route.ts";

// Validates: Requirements 17.3, 17.4, 17.5, 17.6

const membership = (organizationId: string): Membership => ({
  organizationId,
  organizationType: "NGO",
  role: "NGO_ADMIN",
  organizationStatus: "VERIFIED",
});

const outcome = (over: Partial<ObservedApiOutcome>): ObservedApiOutcome => ({
  kind: "forbidden",
  code: "FORBIDDEN",
  status: 403,
  requestClass: "read",
  isAuthEndpoint: false,
  ...over,
});

function setup(
  options: { withHandleUnauthenticated?: boolean; url?: string } = {},
) {
  const active = new BehaviorSubject<Membership | null>(membership("org-1"));
  const events = new Subject<SessionEvent>();
  const handleUnauthenticated = vi.fn(async () => undefined);
  const logout = vi.fn(async () => undefined);
  const adapter: OutcomeAdapter = {
    activeOrganization: active,
    sessionEvents: events,
    logout,
    ...(options.withHandleUnauthenticated === false
      ? {}
      : { handleUnauthenticated }),
  };
  const navigate = vi.fn(async () => true);
  const returnRoute = new ReturnRouteStore();
  const handler = new OutcomeHandler({
    adapter,
    loginPath: "/login",
    currentUrl: () => options.url ?? "/ngo/donations?tab=open",
    navigate,
    returnRoute,
  });
  return {
    handler,
    active,
    events,
    handleUnauthenticated,
    logout,
    navigate,
    returnRoute,
  };
}

describe("OutcomeHandler", () => {
  test("unauthenticated: keeps the route, ends the session, then navigates to login", async () => {
    const s = setup();
    const order: string[] = [];
    s.handleUnauthenticated.mockImplementation(async () => {
      order.push("end");
    });
    s.navigate.mockImplementation(async () => {
      order.push("navigate");
      return true;
    });
    await s.handler.handle(
      outcome({
        kind: "unauthenticated",
        code: "UNAUTHENTICATED",
        status: 401,
      }),
    );
    expect(order).toEqual(["end", "navigate"]);
    expect(s.navigate).toHaveBeenCalledWith("/login");
    expect(s.returnRoute.route()).toBe("/ngo/donations?tab=open");
  });

  test("unauthenticated from the login route does not store a return route", async () => {
    const s = setup({ url: "/login" });
    await s.handler.handle(outcome({ kind: "unauthenticated" }));
    expect(s.returnRoute.route()).toBeNull();
    expect(s.navigate).toHaveBeenCalledWith("/login");
  });

  test("concurrent unauthenticated outcomes end the session and navigate once", async () => {
    const s = setup();
    await Promise.all(
      [1, 2, 3].map(() =>
        s.handler.handle(outcome({ kind: "unauthenticated" })),
      ),
    );
    expect(s.handleUnauthenticated).toHaveBeenCalledTimes(1);
    expect(s.navigate).toHaveBeenCalledTimes(1);
  });

  test("falls back to logout when the adapter has no handleUnauthenticated, and still navigates if ending fails", async () => {
    const s = setup({ withHandleUnauthenticated: false });
    s.logout.mockRejectedValue(new Error("boom"));
    await s.handler.handle(outcome({ kind: "unauthenticated" }));
    expect(s.logout).toHaveBeenCalledTimes(1);
    expect(s.navigate).toHaveBeenCalledWith("/login");
  });

  test("forbidden: sets the in-place state, no redirect, no session action, only a reference id", async () => {
    const s = setup();
    await s.handler.handle(
      outcome({ kind: "forbidden", correlationId: "c-9" }),
    );
    expect(s.handler.forbidden()).toEqual({ correlationId: "c-9" });
    expect(s.navigate).not.toHaveBeenCalled();
    expect(s.handleUnauthenticated).not.toHaveBeenCalled();
    expect(s.handler.writesBlocked()).toBe(false);
    s.handler.clearForbidden();
    expect(s.handler.forbidden()).toBeNull();
  });

  test("forbidden clears when the organization is switched", async () => {
    const s = setup();
    await s.handler.handle(outcome({ kind: "forbidden" }));
    s.events.next({ type: "organizationSwitched", organizationId: "org-2" });
    expect(s.handler.forbidden()).toBeNull();
  });

  test("organizationSuspended: blocks writes only while the suspended organization is active", async () => {
    const s = setup();
    await s.handler.handle(
      outcome({
        kind: "organizationSuspended",
        code: "ORGANIZATION_SUSPENDED",
      }),
    );
    expect(s.handler.organizationSuspended()).toBe(true);
    expect(s.handler.writesBlocked()).toBe(true);
    s.active.next(membership("org-2"));
    expect(s.handler.writesBlocked()).toBe(false);
    s.active.next(membership("org-1"));
    expect(s.handler.writesBlocked()).toBe(true);
    expect(s.navigate).not.toHaveBeenCalled();
    expect(s.handleUnauthenticated).not.toHaveBeenCalled();
  });

  test("organizationSuspended fails closed when no active organization is known", async () => {
    const s = setup();
    s.active.next(null);
    await s.handler.handle(outcome({ kind: "organizationSuspended" }));
    expect(s.handler.writesBlocked()).toBe(true);
  });

  test("authProviderUnavailable: retryable state, session kept, retry clears it", async () => {
    const s = setup();
    await s.handler.handle(
      outcome({
        kind: "authProviderUnavailable",
        code: "AUTH_PROVIDER_UNAVAILABLE",
        status: 503,
        correlationId: "c-3",
      }),
    );
    expect(s.handler.serviceUnavailable()).toEqual({ correlationId: "c-3" });
    expect(s.navigate).not.toHaveBeenCalled();
    expect(s.handleUnauthenticated).not.toHaveBeenCalled();
    expect(s.logout).not.toHaveBeenCalled();
    s.handler.clearServiceUnavailable();
    expect(s.handler.serviceUnavailable()).toBeNull();
  });

  test("sessionEnded clears every state", async () => {
    const s = setup();
    await s.handler.handle(outcome({ kind: "forbidden" }));
    await s.handler.handle(outcome({ kind: "organizationSuspended" }));
    await s.handler.handle(outcome({ kind: "authProviderUnavailable" }));
    s.events.next({ type: "sessionEnded", reason: "unauthenticatedResponse" });
    expect(s.handler.forbidden()).toBeNull();
    expect(s.handler.serviceUnavailable()).toBeNull();
    expect(s.handler.writesBlocked()).toBe(false);
  });

  test("dispose stops reacting to the adapter", async () => {
    const s = setup();
    await s.handler.handle(outcome({ kind: "forbidden" }));
    s.handler.dispose();
    s.events.next({ type: "sessionEnded", reason: "signedOut" });
    expect(s.handler.forbidden()).not.toBeNull();
  });
});
