import { firstValueFrom, take, toArray } from "rxjs";
import { describe, expect, test } from "vitest";
import type { RequestContext } from "@pantryloop/frontend/shared/models";
import type { SessionEvent } from "../auth-adapter.ts";
import { createFakeAuthAdapter } from "./index.ts";

// Validates: Requirements 30.2

const NGO_CONTEXT: RequestContext = {
  userId: "user-1",
  activeOrganizationId: "org-1",
  memberships: [
    {
      organizationId: "org-1",
      organizationType: "NGO",
      role: "NGO_ADMIN",
      organizationStatus: "VERIFIED",
    },
    {
      organizationId: "org-2",
      organizationType: "NGO",
      role: "NGO_STAFF",
      organizationStatus: "VERIFIED",
    },
  ],
};

const ACCOUNT = {
  credentials: { email: "ngo@example.test", password: "pw" },
  context: NGO_CONTEXT,
};

describe("fake AuthAdapter", () => {
  test("starts initializing with no token", async () => {
    const auth = createFakeAuthAdapter();
    expect(await firstValueFrom(auth.authState)).toBe("initializing");
    expect(await auth.getAccessToken()).toBeNull();
  });

  test("login with known credentials authenticates and sets the active organization", async () => {
    const auth = createFakeAuthAdapter({ accounts: [ACCOUNT] });
    expect(await auth.login(ACCOUNT.credentials)).toEqual({ ok: true });
    expect(auth.currentState).toBe("authenticated");
    expect(auth.currentActiveOrganization?.organizationId).toBe("org-1");
    expect(await auth.getAccessToken()).toBe("fake-access-token-1");
  });

  test("login with unknown credentials fails and stays unauthenticated-ready", async () => {
    const auth = createFakeAuthAdapter({ accounts: [ACCOUNT] });
    expect(
      await auth.login({ email: "x@example.test", password: "bad" }),
    ).toEqual({
      ok: false,
      code: "INVALID_CREDENTIALS",
    });
    expect(auth.currentState).toBe("initializing");
  });

  test("restoreSession without a session transitions to unauthenticated with a reason", async () => {
    const auth = createFakeAuthAdapter();
    const events = firstValueFrom(auth.sessionEvents.pipe(take(1), toArray()));
    expect(await auth.restoreSession()).toEqual({
      ok: false,
      code: "NO_SESSION",
    });
    const [event] = await events;
    expect(event).toEqual({
      type: "stateChanged",
      state: "unauthenticated",
      reason: "noSession",
    });
  });

  test("restoreSession with a restorable context authenticates", async () => {
    const auth = createFakeAuthAdapter({ restorable: NGO_CONTEXT });
    expect(await auth.restoreSession()).toEqual({ ok: true });
    expect(auth.currentContext).toEqual(NGO_CONTEXT);
  });

  test("refresh rotates the token, and a failed refresh requires re-authentication", async () => {
    const auth = createFakeAuthAdapter({ restorable: NGO_CONTEXT });
    await auth.restoreSession();
    await auth.refresh();
    expect(await auth.getAccessToken()).toBe("fake-access-token-2");
    auth.failNextRefresh = true;
    const events: SessionEvent[] = [];
    auth.sessionEvents.subscribe((e) => events.push(e));
    expect(await auth.refresh()).toEqual({ ok: false, code: "REFRESH_FAILED" });
    expect(events).toEqual([
      {
        type: "stateChanged",
        state: "reauthRequired",
        reason: "refreshFailed",
      },
    ]);
    expect(await auth.getAccessToken()).toBeNull();
  });

  test("switchOrganization accepts a membership and refuses a foreign organization", async () => {
    const auth = createFakeAuthAdapter({ restorable: NGO_CONTEXT });
    await auth.restoreSession();
    expect(await auth.switchOrganization("org-2")).toEqual({ ok: true });
    expect(auth.currentActiveOrganization?.organizationId).toBe("org-2");
    expect(await auth.switchOrganization("org-999")).toEqual({
      ok: false,
      code: "FORBIDDEN",
    });
    expect(auth.currentActiveOrganization?.organizationId).toBe("org-2");
  });

  test("logout and expireSession clear the context and the token", async () => {
    const auth = createFakeAuthAdapter({ restorable: NGO_CONTEXT });
    await auth.restoreSession();
    auth.expireSession();
    expect(auth.currentState).toBe("reauthRequired");
    expect(auth.currentContext).toBeNull();
    await auth.restoreSession();
    await auth.logout();
    expect(auth.currentState).toBe("unauthenticated");
    expect(await auth.getAccessToken()).toBeNull();
    expect(auth.calls).toEqual([
      "restoreSession",
      "restoreSession",
      "logout",
      "getAccessToken",
    ]);
  });
});
