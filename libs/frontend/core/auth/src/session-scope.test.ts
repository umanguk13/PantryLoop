import "@angular/compiler";
import { Injectable, type DestroyRef } from "@angular/core";
import { getTestBed, TestBed } from "@angular/core/testing";
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from "@angular/platform-browser/testing";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { RequestContext } from "@pantryloop/frontend/shared/models";
import { AUTH_ADAPTER } from "./auth-adapter.ts";
import { AUTH_CONFIG } from "./auth-config.ts";
import { AUTH_CONTEXT_SOURCE } from "./auth-context-source.ts";
import { provideAuthAdapter } from "./auth-providers.ts";
import {
  ON_ORGANIZATION_CHANGED,
  ON_SESSION_CLEARED,
  registerSessionScoped,
  SessionScope,
  sessionScopedSignal,
} from "./session-scope.ts";
import { SESSION_STRATEGY } from "./session-strategy.ts";
import type { SessionStrategy } from "./session-strategy.ts";

class FakeDestroyRef {
  private readonly callbacks: Array<() => void> = [];
  onDestroy(callback: () => void): () => void {
    this.callbacks.push(callback);
    return () => undefined;
  }
  destroy(): void {
    this.callbacks.forEach((callback) => callback());
  }
}

const CONTEXT: RequestContext = {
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

beforeAll(() => {
  getTestBed().initTestEnvironment(
    BrowserTestingModule,
    platformBrowserTesting(),
  );
});
afterEach(() => TestBed.resetTestingModule());

describe("SessionScope", () => {
  test("clearAll runs every registered function with its reason and unregister removes one", async () => {
    const scope = new SessionScope();
    const a = vi.fn();
    const b = vi.fn();
    scope.register("a", a);
    const unregisterB = scope.register("b", b);
    expect(scope.registeredNames()).toEqual(["a", "b"]);
    unregisterB();
    unregisterB();
    expect(scope.registeredNames()).toEqual(["a"]);
    expect(await scope.clearAll("signOut")).toEqual({
      reason: "signOut",
      failed: [],
    });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
  });

  test("an error in one clear function does not stop the others and is reported by name only", async () => {
    const scope = new SessionScope();
    const after = vi.fn();
    scope.register("throws", () => {
      throw new Error("secret-address-1");
    });
    scope.register("rejects", async () => {
      throw new Error("secret-address-2");
    });
    scope.register("after", after);
    const report = await scope.clearAll("sessionEnded");
    expect(after).toHaveBeenCalledTimes(1);
    expect([...report.failed].sort()).toEqual(["rejects", "throws"]);
    expect(JSON.stringify(report)).not.toContain("secret");
  });

  test("sessionScopedSignal resets on clear and unregisters when the owner is destroyed", async () => {
    const scope = new SessionScope();
    const destroyRef = new FakeDestroyRef();
    const state = sessionScopedSignal<string | null>(null, "draft", {
      scope,
      destroyRef: destroyRef as unknown as DestroyRef,
    });
    state.set("org-1 data");
    await scope.clearAll("organizationChanged");
    expect(state()).toBeNull();
    expect(scope.registeredNames()).toEqual(["draft"]);
    destroyRef.destroy();
    expect(scope.registeredNames()).toEqual([]);
    state.set("kept");
    await scope.clearAll("signOut");
    expect(state()).toBe("kept");
  });

  test("registerSessionScoped resolves scope and DestroyRef from the injection context", () => {
    const scope = TestBed.inject(SessionScope);
    TestBed.runInInjectionContext(() =>
      registerSessionScoped("svc", () => undefined),
    );
    expect(scope.registeredNames()).toEqual(["svc"]);
    TestBed.resetTestingModule();
    expect(scope.registeredNames()).toEqual([]);
  });
});

describe("a DI-created service that holds session data (Requirement 12.3)", () => {
  // @holds-session-data test fixture: registers through sessionScopedSignal
  @Injectable({ providedIn: "root" })
  class ProfileHolder {
    readonly profile = sessionScopedSignal<string | null>(
      null,
      "profile-holder",
    );
  }

  test("appears in registeredNames and is cleared by clearAll", async () => {
    const scope = TestBed.inject(SessionScope);
    const holder = TestBed.inject(ProfileHolder);
    expect(scope.registeredNames()).toContain("profile-holder");
    holder.profile.set("user data");
    await scope.clearAll("signOut");
    expect(holder.profile()).toBeNull();
  });
});
describe("SessionScope wired into the auth adapter", () => {
  function setup() {
    const strategy: SessionStrategy = {
      kind: "web-cookie",
      suspendsRenewalInBackground: false,
      async signIn() {
        return grant();
      },
      async restore() {
        return grant();
      },
      async renew() {
        return grant();
      },
      async signOut() {
        return undefined;
      },
      async clearCredentials() {
        return undefined;
      },
      async securityLevel() {
        return "httpOnlyCookie";
      },
    } as unknown as SessionStrategy;
    function grant() {
      return {
        ok: true as const,
        grant: {
          accessToken: "t",
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      };
    }
    const order: string[] = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: SESSION_STRATEGY, useValue: strategy },
        {
          provide: AUTH_CONFIG,
          useValue: {
            refreshSafetyMarginSeconds: 60,
            refreshRetryDelaySeconds: 30,
          },
        },
        {
          provide: AUTH_CONTEXT_SOURCE,
          useValue: {
            async load() {
              return { ok: true as const, context: CONTEXT };
            },
            async switchOrganization(_t: string, organizationId: string) {
              order.push("fetch");
              return {
                ok: true as const,
                context: { ...CONTEXT, activeOrganizationId: organizationId },
              };
            },
          },
        },
        ...provideAuthAdapter(),
      ],
    });
    const scope = TestBed.inject(SessionScope);
    const cleared: string[] = [];
    scope.register("probe", () => {
      order.push("clear");
    });
    scope.register("reasonless", () => {
      cleared.push("x");
    });
    return { scope, order, cleared };
  }

  test("the default hooks are backed by the registry", () => {
    setup();
    expect(typeof TestBed.inject(ON_SESSION_CLEARED)).toBe("function");
    expect(typeof TestBed.inject(ON_ORGANIZATION_CHANGED)).toBe("function");
  });

  test("sign-out clears Session_Scoped_State", async () => {
    const { cleared } = setup();
    const adapter = TestBed.inject(AUTH_ADAPTER);
    await adapter.login({ email: "a", password: "b" });
    await adapter.logout();
    expect(cleared).toEqual(["x"]);
  });

  test("an organization change clears state before the new context is fetched", async () => {
    const { order, cleared } = setup();
    const adapter = TestBed.inject(AUTH_ADAPTER);
    await adapter.login({ email: "a", password: "b" });
    expect(await adapter.switchOrganization("org-2")).toEqual({ ok: true });
    expect(order).toEqual(["clear", "fetch"]);
    expect(cleared).toEqual(["x"]);
  });

  test("a forbidden organization clears nothing", async () => {
    const { order } = setup();
    const adapter = TestBed.inject(AUTH_ADAPTER);
    await adapter.login({ email: "a", password: "b" });
    expect(await adapter.switchOrganization("org-999")).toEqual({
      ok: false,
      code: "FORBIDDEN",
    });
    expect(order).toEqual([]);
  });
});
