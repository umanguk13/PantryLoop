import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { RequestContext } from "@pantryloop/frontend/shared/models";
import {
  DefaultAuthAdapter,
  type AuthConfig,
  type AuthContextResult,
  type AuthContextSource,
  type SessionEvent,
  type SessionFailureCode,
  type SessionStrategy,
  type SessionStrategyResult,
} from "./index.ts";

// Validates: Requirements 16.6, 16.7, 16.9, 16.1, 15.2
// Gap-filling lifecycle tests. Complements default-auth-adapter.test.ts (single-flight, refresh
// failure, logout), refresh-replay.integration.test.ts and api-auth-context-source.test.ts.

const NOW = Date.parse("2025-01-01T00:00:00.000Z");
const LIFETIME_MS = 3_600_000;
const CONFIG: AuthConfig = {
  refreshSafetyMarginSeconds: 60,
  refreshRetryDelaySeconds: 30,
};
const CREDENTIALS = {
  email: "user@example.test",
  password: "not-a-real-password",
};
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

/** Strategy double with scriptable restore and renew, an optional renew gate and a call log. */
class Strategy implements SessionStrategy {
  readonly kind = "web-cookie" as const;
  readonly suspendsRenewalInBackground = false;
  renewCalls = 0;
  restoreCalls = 0;
  clearCalls = 0;
  signOutCalls = 0;
  signOutRejects = false;
  clearRejects = false;
  restoreResult: SessionStrategyResult = this.grant("restored-secret-token");
  renewResults: SessionStrategyResult[] = [];
  renewGate: Promise<void> | undefined;
  grant(token: string): SessionStrategyResult {
    return {
      ok: true,
      grant: {
        accessToken: token,
        expiresAt: new Date(Date.now() + LIFETIME_MS).toISOString(),
      },
    };
  }
  async signIn() {
    return this.grant("login-secret-token");
  }
  async restore() {
    this.restoreCalls += 1;
    return this.restoreResult;
  }
  async renew() {
    this.renewCalls += 1;
    if (this.renewGate !== undefined) await this.renewGate;
    return (
      this.renewResults.shift() ??
      this.grant(`renewed-secret-token-${this.renewCalls}`)
    );
  }
  async signOut() {
    this.signOutCalls += 1;
    if (this.signOutRejects) throw new Error("offline");
  }
  async clearCredentials() {
    this.clearCalls += 1;
    if (this.clearRejects) throw new Error("storage unavailable");
  }
  async securityLevel() {
    return "httpOnlyCookie" as const;
  }
}

function source(
  load: AuthContextResult = { ok: true, context: CONTEXT },
): AuthContextSource {
  return {
    load: async () => load,
    switchOrganization: async (_token, organizationId) => ({
      ok: true,
      context: { ...CONTEXT, activeOrganizationId: organizationId },
    }),
  };
}

const fail = (code: SessionFailureCode): SessionStrategyResult => ({
  ok: false,
  code,
});

function build(
  strategy: Strategy,
  contextSource: AuthContextSource = source(),
) {
  const log: string[] = [];
  const events: SessionEvent[] = [];
  const onSessionCleared = vi.fn(async (reason: string) => {
    log.push(`hook:${reason}`);
  });
  const adapter = new DefaultAuthAdapter({
    strategy,
    config: CONFIG,
    contextSource,
    onSessionCleared,
  });
  adapter.sessionEvents.subscribe((event) => {
    events.push(event);
    log.push(`event:${event.type}`);
  });
  return { adapter, events, log, onSessionCleared };
}

function currentContext(adapter: DefaultAuthAdapter): RequestContext | null {
  let value: RequestContext | null = null;
  adapter.context.subscribe((c) => (value = c)).unsubscribe();
  return value;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("concurrent refresh that fails (Requirements 16.6, 16.7)", () => {
  test.each<SessionFailureCode>(["REFRESH_REJECTED", "REFRESH_REUSED"])(
    "%s: one renewal serves every caller, and the session ends exactly once",
    async (code) => {
      const strategy = new Strategy();
      const { adapter, events, onSessionCleared } = build(strategy);
      await adapter.login(CREDENTIALS);
      events.length = 0;
      let release: () => void = () => undefined;
      strategy.renewGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      strategy.renewResults.push(fail(code));

      const callers = [
        adapter.refresh(),
        adapter.refresh(),
        adapter.refresh(),
        adapter.refresh(),
      ];
      release();
      const results = await Promise.all(callers);

      expect(results).toEqual(callers.map(() => ({ ok: false, code })));
      expect(strategy.renewCalls).toBe(1);
      expect(strategy.clearCalls).toBe(1);
      expect(onSessionCleared).toHaveBeenCalledTimes(1);
      expect(events.filter((e) => e.type === "sessionEnded")).toHaveLength(1);
      expect(adapter.currentState).toBe("unauthenticated");
      expect(currentContext(adapter)).toBeNull();
      expect(await adapter.getAccessToken()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test("a failed shared refresh does not poison the next session: login and refresh work again", async () => {
    const strategy = new Strategy();
    const { adapter } = build(strategy);
    await adapter.login(CREDENTIALS);
    strategy.renewResults.push(fail("REFRESH_REUSED"));
    await adapter.refresh();
    expect(await adapter.login(CREDENTIALS)).toEqual({ ok: true });
    expect(await adapter.refresh()).toEqual({ ok: true });
    expect(strategy.renewCalls).toBe(2);
    expect(adapter.currentState).toBe("authenticated");
    adapter.dispose();
  });

  test("the hook runs after credentials are cleared and before any state or session event is emitted", async () => {
    const strategy = new Strategy();
    const { adapter, log } = build(strategy);
    await adapter.login(CREDENTIALS);
    log.length = 0;
    strategy.renewResults.push(fail("REFRESH_REJECTED"));
    await adapter.refresh();
    expect(log).toEqual([
      "event:stateChanged", // refreshing
      "hook:refreshFailed",
      "event:stateChanged", // unauthenticated
      "event:sessionEnded",
    ]);
    expect(strategy.clearCalls).toBe(1);
  });

  test("a platform credential store that throws on clear still ends the session", async () => {
    const strategy = new Strategy();
    strategy.clearRejects = true;
    const { adapter, events, onSessionCleared } = build(strategy);
    await adapter.login(CREDENTIALS);
    strategy.renewResults.push(fail("REFRESH_REUSED"));
    await adapter.refresh();
    expect(adapter.currentState).toBe("unauthenticated");
    expect(onSessionCleared).toHaveBeenCalledExactlyOnceWith("refreshFailed");
    expect(events.at(-1)).toEqual({
      type: "sessionEnded",
      reason: "refreshFailed",
    });
  });
});

describe("restoreSession success (Requirement 15.2)", () => {
  test("loads the context, authenticates, schedules a proactive refresh and calls no renewal", async () => {
    const strategy = new Strategy();
    const { adapter, events } = build(strategy);
    expect(await adapter.restoreSession()).toEqual({ ok: true });
    expect(adapter.currentState).toBe("authenticated");
    expect(await adapter.getAccessToken()).toBe("restored-secret-token");
    expect(currentContext(adapter)).toEqual(CONTEXT);
    let active: string | undefined;
    adapter.activeOrganization
      .subscribe((m) => (active = m?.organizationId))
      .unsubscribe();
    expect(active).toBe("org-1");
    expect(strategy.restoreCalls).toBe(1);
    expect(strategy.renewCalls).toBe(0);
    expect(events).toEqual([{ type: "stateChanged", state: "authenticated" }]);

    await vi.advanceTimersByTimeAsync(
      LIFETIME_MS - CONFIG.refreshSafetyMarginSeconds * 1_000,
    );
    expect(strategy.renewCalls).toBe(1);
    adapter.dispose();
  });
});

describe("restoreSession failure variants", () => {
  test.each<SessionFailureCode>([
    "NO_SESSION",
    "REFRESH_REJECTED",
    "REFRESH_REUSED",
  ])(
    "strategy failure %s ends the session and clears the credential",
    async (code) => {
      const strategy = new Strategy();
      strategy.restoreResult = fail(code);
      const { adapter, events, onSessionCleared } = build(strategy);
      expect(await adapter.restoreSession()).toEqual({ ok: false, code });
      expect(adapter.currentState).toBe("unauthenticated");
      expect(strategy.clearCalls).toBe(1);
      expect(onSessionCleared).toHaveBeenCalledExactlyOnceWith("noSession");
      expect(events).toEqual([
        { type: "stateChanged", state: "unauthenticated", reason: "noSession" },
        { type: "sessionEnded", reason: "noSession" },
      ]);
      expect(await adapter.getAccessToken()).toBeNull();
      expect(currentContext(adapter)).toBeNull();
    },
  );

  test.each<SessionFailureCode>(["NETWORK_ERROR", "UNEXPECTED"])(
    "transient strategy failure %s requires re-authentication and keeps the credential",
    async (code) => {
      const strategy = new Strategy();
      strategy.restoreResult = fail(code);
      const { adapter, events, onSessionCleared } = build(strategy);
      expect(await adapter.restoreSession()).toEqual({ ok: false, code });
      expect(adapter.currentState).toBe("reauthRequired");
      expect(strategy.clearCalls).toBe(0);
      expect(onSessionCleared).not.toHaveBeenCalled();
      expect(events).toEqual([
        {
          type: "stateChanged",
          state: "reauthRequired",
          reason: "refreshFailed",
        },
      ]);
      expect(await adapter.getAccessToken()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test("a context load with no answer keeps the credential and requires re-authentication", async () => {
    const strategy = new Strategy();
    const { adapter, events, onSessionCleared } = build(
      strategy,
      source({ ok: false, code: "NETWORK_ERROR" }),
    );
    expect(await adapter.restoreSession()).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
    expect(adapter.currentState).toBe("reauthRequired");
    expect(strategy.signOutCalls).toBe(0);
    expect(strategy.clearCalls).toBe(0);
    expect(onSessionCleared).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === "sessionEnded")).toBe(false);
    expect(await adapter.getAccessToken()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(["UNAUTHENTICATED", "INVALID_RESPONSE", "UNEXPECTED"])(
    "a context load rejected with %s signs out, clears the credential and ends the session",
    async (code) => {
      const strategy = new Strategy();
      const { adapter, events, onSessionCleared } = build(
        strategy,
        source({ ok: false, code }),
      );
      expect(await adapter.restoreSession()).toEqual({ ok: false, code });
      expect(adapter.currentState).toBe("unauthenticated");
      expect(strategy.signOutCalls).toBe(1);
      expect(strategy.clearCalls).toBe(1);
      expect(onSessionCleared).toHaveBeenCalledExactlyOnceWith("noSession");
      expect(events.at(-1)).toEqual({
        type: "sessionEnded",
        reason: "noSession",
      });
      expect(await adapter.getAccessToken()).toBeNull();
      expect(currentContext(adapter)).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe("logout (Requirement 16.9)", () => {
  test("clears everything even when both the logout call and the credential clear fail", async () => {
    const strategy = new Strategy();
    strategy.signOutRejects = true;
    strategy.clearRejects = true;
    const { adapter, events, onSessionCleared } = build(strategy);
    await adapter.login(CREDENTIALS);
    events.length = 0;
    await expect(adapter.logout()).resolves.toBeUndefined();
    expect(strategy.signOutCalls).toBe(1);
    expect(adapter.currentState).toBe("unauthenticated");
    expect(await adapter.getAccessToken()).toBeNull();
    expect(currentContext(adapter)).toBeNull();
    expect(onSessionCleared).toHaveBeenCalledExactlyOnceWith("signedOut");
    expect(events).toEqual([
      { type: "stateChanged", state: "unauthenticated", reason: "signedOut" },
      { type: "sessionEnded", reason: "signedOut" },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("clears everything when the logout call fails and the hook throws", async () => {
    const strategy = new Strategy();
    strategy.signOutRejects = true;
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: source(),
      onSessionCleared: () => {
        throw new Error("subscriber bug");
      },
    });
    await adapter.login(CREDENTIALS);
    await expect(adapter.logout()).resolves.toBeUndefined();
    expect(adapter.currentState).toBe("unauthenticated");
    expect(await adapter.getAccessToken()).toBeNull();
  });

  test("logout while refresh is in flight: the pending refresh resolves NO_SESSION and nothing is restored", async () => {
    const strategy = new Strategy();
    const { adapter } = build(strategy);
    await adapter.login(CREDENTIALS);
    let release: () => void = () => undefined;
    strategy.renewGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = adapter.refresh();
    await adapter.logout();
    release();
    expect(await pending).toEqual({ ok: false, code: "NO_SESSION" });
    expect(adapter.currentState).toBe("unauthenticated");
    expect(await adapter.getAccessToken()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("no token in emitted events (Requirement 16.1)", () => {
  test("session events, results and failure codes never contain an access token", async () => {
    const strategy = new Strategy();
    const { adapter, events } = build(strategy);
    const results: unknown[] = [];

    results.push(await adapter.restoreSession());
    results.push(await adapter.refresh());
    results.push(await adapter.switchOrganization("org-2"));
    strategy.renewResults.push(fail("NETWORK_ERROR"));
    results.push(await adapter.refresh());
    strategy.renewResults.push(fail("REFRESH_REUSED"));
    results.push(await adapter.refresh());
    results.push(await adapter.login(CREDENTIALS));
    await adapter.logout();

    const tokens: string[] = [];
    for (const token of [
      "restored-secret-token",
      "login-secret-token",
      "renewed-secret-token",
    ]) {
      tokens.push(token);
    }
    const serialized = JSON.stringify({ events, results });
    for (const token of tokens) expect(serialized).not.toContain(token);
    expect(serialized).not.toContain("secret");
    expect(events.some((e) => e.type === "sessionEnded")).toBe(true);
    adapter.dispose();
  });
});
