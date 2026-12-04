import { Injector } from "@angular/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import fc from "fast-check";
import type { RequestContext } from "@pantryloop/frontend/shared/models";
import {
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
  createFakePlatformPorts,
  createMockGateway,
  type MockGateway,
} from "@pantryloop/frontend/shared/testing";
import {
  AUTH_ADAPTER,
  AUTH_CONFIG,
  AUTH_CONTEXT_SOURCE,
  AUTH_ENDPOINT_PATHS,
  AUTH_REFRESH_LOCK_NAME,
  DefaultAuthAdapter,
  MIN_REFRESH_DELAY_MS,
  ON_SESSION_CLEARED,
  SESSION_STRATEGY,
  WebCookieSessionStrategy,
  isValidSessionEvent,
  provideAuthAdapter,
  type AuthConfig,
  type AuthContextSource,
  type AuthTransport,
  type AuthTransportRequest,
  type RefreshLock,
  type SessionEvent,
  type SessionFailureCode,
  type SessionStrategy,
  type SessionStrategyResult,
} from "./index.ts";

// Validates: Requirements 16.6, 16.7, 16.8, 15.6

const NOW = Date.parse("2025-01-01T00:00:00.000Z");
/** The fixture token expires one hour after `NOW`. */
const LIFETIME_MS = 3_600_000;
const CONFIG: AuthConfig = {
  refreshSafetyMarginSeconds: 60,
  refreshRetryDelaySeconds: 30,
};
const CREDENTIALS = { email: MOCK_VALID_EMAIL, password: MOCK_VALID_PASSWORD };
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

function contextSource(): AuthContextSource & { loads: number } {
  const source = {
    loads: 0,
    async load() {
      source.loads += 1;
      return { ok: true as const, context: CONTEXT };
    },
    async switchOrganization(_token: string, organizationId: string) {
      return {
        ok: true as const,
        context: { ...CONTEXT, activeOrganizationId: organizationId },
      };
    },
  };
  return source;
}

/** Real web strategy over the shared mock gateway, with every request recorded. */
function gatewayTransport(gateway: MockGateway): AuthTransport & {
  readonly sent: AuthTransportRequest[];
  /** When set, `send` waits for this promise so calls overlap. */
  hold: Promise<void> | undefined;
} {
  const transport = {
    sent: [] as AuthTransportRequest[],
    hold: undefined as Promise<void> | undefined,
    async send(request: AuthTransportRequest) {
      transport.sent.push(request);
      if (transport.hold !== undefined) await transport.hold;
      const response = gateway.handle({
        method: request.method,
        path: request.path,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
      });
      return { status: response.status, body: response.body };
    },
  };
  return transport;
}

const refreshCalls = (sent: readonly AuthTransportRequest[]): number =>
  sent.filter((r) => r.path === AUTH_ENDPOINT_PATHS.refresh).length;

function recordEvents(adapter: DefaultAuthAdapter): SessionEvent[] {
  const events: SessionEvent[] = [];
  adapter.sessionEvents.subscribe((e) => events.push(e));
  return events;
}

function webAdapter(
  overrides: Partial<ConstructorParameters<typeof DefaultAuthAdapter>[0]> = {},
) {
  const gateway = createMockGateway();
  const transport = gatewayTransport(gateway);
  const adapter = new DefaultAuthAdapter({
    strategy: new WebCookieSessionStrategy(transport),
    config: CONFIG,
    contextSource: contextSource(),
    ...overrides,
  });
  return { adapter, gateway, transport };
}

/** Strategy double whose results and clock-relative expiry the test scripts. */
class ScriptedStrategy implements SessionStrategy {
  readonly kind = "capacitor-keychain" as const;
  renewCalls = 0;
  clearCalls = 0;
  signOutCalls = 0;
  signOutRejects = false;
  renewResults: SessionStrategyResult[] = [];
  constructor(
    readonly suspendsRenewalInBackground: boolean,
    private readonly lifetimeMs: number = LIFETIME_MS,
  ) {}
  grant(token: string): SessionStrategyResult {
    return {
      ok: true,
      grant: {
        accessToken: token,
        expiresAt: new Date(Date.now() + this.lifetimeMs).toISOString(),
      },
    };
  }
  async signIn() {
    return this.grant("token-0");
  }
  async restore() {
    return this.grant("token-restored");
  }
  async renew() {
    this.renewCalls += 1;
    return this.renewResults.shift() ?? this.grant(`token-${this.renewCalls}`);
  }
  async signOut() {
    this.signOutCalls += 1;
    if (this.signOutRejects) throw new Error("offline");
  }
  async clearCredentials() {
    this.clearCalls += 1;
  }
  async securityLevel() {
    return "osKeystore" as const;
  }
}

const fail = (code: SessionFailureCode): SessionStrategyResult => ({
  ok: false,
  code,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("authoritative context reload after organization self-service", () => {
  test("a reload cannot repopulate the old tenant while an organization switch is still pending", async () => {
    const source = contextSource();
    const { adapter } = webAdapter({ contextSource: source });
    await adapter.login(CREDENTIALS);
    let releaseRead!: () => void;
    let releaseSwitch!: () => void;
    const readHeld = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const switchHeld = new Promise<void>((resolve) => {
      releaseSwitch = resolve;
    });
    vi.spyOn(source, "load").mockImplementation(async () => {
      await readHeld;
      return { ok: true, context: CONTEXT };
    });
    vi.spyOn(source, "switchOrganization").mockImplementation(async () => {
      await switchHeld;
      return {
        ok: true,
        context: { ...CONTEXT, activeOrganizationId: "org-2" },
      };
    });
    const read = adapter.reloadContext();
    await Promise.resolve();
    const switching = adapter.switchOrganization("org-2");
    releaseRead();
    expect(await read).toEqual({ ok: false, code: "CONTEXT_CHANGED" });
    expect(await adapter.reloadContext()).toEqual({
      ok: false,
      code: "CONTEXT_CHANGED",
    });
    releaseSwitch();
    expect(await switching).toEqual({ ok: true });
    adapter.dispose();
  });
  test("reloads memberships without renewing credentials and permits the new organization", async () => {
    const source = contextSource();
    const { adapter, transport } = webAdapter({ contextSource: source });
    await adapter.login(CREDENTIALS);
    const updated = {
      ...CONTEXT,
      memberships: [
        ...CONTEXT.memberships,
        {
          organizationId: "org-new",
          organizationType: "DONOR" as const,
          role: "DONOR_ADMIN" as const,
          organizationStatus: "PENDING" as const,
        },
      ],
    };
    vi.spyOn(source, "load").mockResolvedValue({ ok: true, context: updated });
    vi.spyOn(source, "switchOrganization").mockResolvedValue({
      ok: true,
      context: { ...updated, activeOrganizationId: "org-new" },
    });
    expect(await adapter.reloadContext()).toEqual({ ok: true });
    expect(refreshCalls(transport.sent)).toBe(0);
    expect(await adapter.switchOrganization("org-new")).toEqual({ ok: true });
    adapter.dispose();
  });
  test("role revocation clears session-scoped data before publishing downgraded context", async () => {
    const source = contextSource();
    const clear = vi.fn(async () => undefined);
    const { adapter } = webAdapter({
      contextSource: source,
      onOrganizationChanged: clear,
    });
    await adapter.login(CREDENTIALS);
    vi.spyOn(source, "load").mockResolvedValue({
      ok: true,
      context: { ...CONTEXT, memberships: [] },
    });
    expect(await adapter.reloadContext()).toEqual({ ok: true });
    expect(clear).toHaveBeenCalledOnce();
    expect(await adapter.switchOrganization("org-1")).toEqual({
      ok: false,
      code: "FORBIDDEN",
    });
    adapter.dispose();
  });
  test("revoking a membership-free platform role clears scoped review data", async () => {
    const source = contextSource();
    const load = vi.spyOn(source, "load").mockResolvedValue({
      ok: true,
      context: {
        userId: CONTEXT.userId,
        memberships: [],
        platformRoles: ["PLATFORM_ADMIN"],
      },
    });
    const clear = vi.fn(async () => undefined);
    const { adapter } = webAdapter({
      contextSource: source,
      onOrganizationChanged: clear,
    });
    await adapter.login(CREDENTIALS);
    load.mockResolvedValue({
      ok: true,
      context: { userId: CONTEXT.userId, memberships: [] },
    });
    expect(await adapter.reloadContext()).toEqual({ ok: true });
    expect(clear).toHaveBeenCalledOnce();
    adapter.dispose();
  });
  test("a late reload cannot restore context after logout or overwrite a completed switch", async () => {
    for (const action of ["logout", "switch"] as const) {
      const source = contextSource();
      const { adapter } = webAdapter({ contextSource: source });
      await adapter.login(CREDENTIALS);
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const load = vi.spyOn(source, "load").mockImplementation(async () => {
        await held;
        return { ok: true, context: CONTEXT };
      });
      const flight = adapter.reloadContext();
      await Promise.resolve();
      expect(load).toHaveBeenCalled();
      if (action === "logout") await adapter.logout();
      else await adapter.switchOrganization("org-2");
      release();
      expect(await flight).toMatchObject({ ok: false });
      expect(await adapter.switchOrganization("org-1")).toEqual(
        action === "logout" ? { ok: false, code: "NO_SESSION" } : { ok: true },
      );
      adapter.dispose();
    }
  });
});

describe("single-flight refresh (Requirement 16.6)", () => {
  test("concurrent refresh calls share one gateway call and one result", async () => {
    const { adapter, transport } = webAdapter();
    await adapter.login(CREDENTIALS);
    let release: () => void = () => undefined;
    transport.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = [adapter.refresh(), adapter.refresh(), adapter.refresh()];
    release();
    const results = await Promise.all(calls);
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(refreshCalls(transport.sent)).toBe(1);
    expect(await adapter.getAccessToken()).toBe("fixture-access-token-2");
    adapter.dispose();
  });

  test("property: any number of concurrent callers produces exactly one transport call", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 25 }), async (callers) => {
        const { adapter, transport } = webAdapter();
        await adapter.login(CREDENTIALS);
        let release: () => void = () => undefined;
        transport.hold = new Promise<void>((resolve) => {
          release = resolve;
        });
        const pending = Array.from({ length: callers }, () =>
          adapter.refresh(),
        );
        release();
        const results = await Promise.all(pending);
        adapter.dispose();
        return refreshCalls(transport.sent) === 1 && results.every((r) => r.ok);
      }),
      { numRuns: 100 },
    );
  });

  test("a refresh after the first settled makes a new call", async () => {
    const { adapter, transport } = webAdapter();
    await adapter.login(CREDENTIALS);
    await adapter.refresh();
    await adapter.refresh();
    expect(refreshCalls(transport.sent)).toBe(2);
    adapter.dispose();
  });

  test("getAccessToken during a refresh returns the new token", async () => {
    const { adapter, transport } = webAdapter();
    await adapter.login(CREDENTIALS);
    expect(await adapter.getAccessToken()).toBe("fixture-access-token");
    let release: () => void = () => undefined;
    transport.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    void adapter.refresh();
    const token = adapter.getAccessToken();
    release();
    expect(await token).toBe("fixture-access-token-2");
    adapter.dispose();
  });

  test("refresh without a session fails with NO_SESSION and calls nothing", async () => {
    const { adapter, transport } = webAdapter();
    expect(await adapter.refresh()).toEqual({ ok: false, code: "NO_SESSION" });
    expect(transport.sent).toEqual([]);
  });

  test("states while refreshing: authenticated, refreshing, authenticated", async () => {
    const { adapter } = webAdapter();
    await adapter.login(CREDENTIALS);
    const events = recordEvents(adapter);
    await adapter.refresh();
    expect(events).toEqual([
      { type: "stateChanged", state: "refreshing" },
      { type: "stateChanged", state: "authenticated" },
    ]);
    adapter.dispose();
  });
});

describe("refresh failure ends the session (Requirement 16.7)", () => {
  test.each<[string, SessionFailureCode]>([
    ["rejected", "REFRESH_REJECTED"],
    ["reused", "REFRESH_REUSED"],
  ])(
    "a %s refresh clears state, runs the hook, then emits stateChanged and sessionEnded",
    async (_name, code) => {
      const strategy = new ScriptedStrategy(false);
      const seenByHook: {
        context: RequestContext | null;
        token: string | null;
      }[] = [];
      const ref: { adapter?: DefaultAuthAdapter } = {};
      const onSessionCleared = vi.fn(async () => {
        const current = ref.adapter;
        if (current === undefined) return;
        let context: RequestContext | null = CONTEXT;
        current.context.subscribe((c) => (context = c)).unsubscribe();
        seenByHook.push({ context, token: await current.getAccessToken() });
      });
      const adapter = new DefaultAuthAdapter({
        strategy,
        config: CONFIG,
        contextSource: contextSource(),
        onSessionCleared,
      });
      ref.adapter = adapter;
      await adapter.login(CREDENTIALS);
      const events = recordEvents(adapter);
      strategy.renewResults.push(fail(code));

      expect(await adapter.refresh()).toEqual({ ok: false, code });

      expect(adapter.currentState).toBe("unauthenticated");
      expect(await adapter.getAccessToken()).toBeNull();
      expect(strategy.clearCalls).toBe(1);
      expect(onSessionCleared).toHaveBeenCalledExactlyOnceWith("refreshFailed");
      expect(seenByHook).toEqual([{ context: null, token: null }]);
      expect(events).toEqual([
        { type: "stateChanged", state: "refreshing" },
        {
          type: "stateChanged",
          state: "unauthenticated",
          reason: "refreshFailed",
        },
        { type: "sessionEnded", reason: "refreshFailed" },
      ]);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test("against the gateway: a 401 on refresh ends the session", async () => {
    const { adapter, gateway } = webAdapter();
    await adapter.login(CREDENTIALS);
    gateway.failNext("UNAUTHENTICATED");
    expect(await adapter.refresh()).toEqual({
      ok: false,
      code: "REFRESH_REJECTED",
    });
    expect(adapter.currentState).toBe("unauthenticated");
    expect(await adapter.refresh()).toEqual({ ok: false, code: "NO_SESSION" });
  });

  test("a throwing session-cleared hook does not stop the session from ending", async () => {
    const strategy = new ScriptedStrategy(false);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
      onSessionCleared: () => {
        throw new Error("subscriber bug");
      },
    });
    await adapter.login(CREDENTIALS);
    const events = recordEvents(adapter);
    strategy.renewResults.push(fail("REFRESH_REJECTED"));
    await adapter.refresh();
    expect(adapter.currentState).toBe("unauthenticated");
    expect(events.at(-1)).toEqual({
      type: "sessionEnded",
      reason: "refreshFailed",
    });
  });

  test("a transient failure with a valid token keeps the session and retries after the configured delay", async () => {
    const strategy = new ScriptedStrategy(false);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
    });
    await adapter.login(CREDENTIALS);
    const events = recordEvents(adapter);
    strategy.renewResults.push(fail("NETWORK_ERROR"));
    expect(await adapter.refresh()).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
    expect(adapter.currentState).toBe("authenticated");
    expect(strategy.clearCalls).toBe(0);
    expect(events.some((e) => e.type === "sessionEnded")).toBe(false);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(strategy.renewCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(strategy.renewCalls).toBe(2);
    adapter.dispose();
  });

  test("a transient failure after the token expired requires re-authentication and keeps the credential", async () => {
    const strategy = new ScriptedStrategy(false, 120_000);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
    });
    await adapter.login(CREDENTIALS);
    const events = recordEvents(adapter);
    vi.setSystemTime(NOW + 130_000);
    strategy.renewResults.push(fail("NETWORK_ERROR"));
    await adapter.refresh();
    expect(adapter.currentState).toBe("reauthRequired");
    expect(await adapter.getAccessToken()).toBeNull();
    expect(strategy.clearCalls).toBe(0);
    expect(events).toContainEqual({
      type: "stateChanged",
      state: "reauthRequired",
      reason: "refreshFailed",
    });
    expect(events.some((e) => e.type === "sessionEnded")).toBe(false);
    expect(await adapter.login(CREDENTIALS)).toEqual({ ok: true });
    expect(adapter.currentState).toBe("authenticated");
    adapter.dispose();
  });

  test("a result for a session that ended during the renewal is discarded", async () => {
    const { adapter, transport } = webAdapter();
    await adapter.login(CREDENTIALS);
    let release: () => void = () => undefined;
    transport.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = adapter.refresh();
    transport.hold = undefined;
    await adapter.logout();
    release();
    expect(await pending).toEqual({ ok: false, code: "NO_SESSION" });
    expect(adapter.currentState).toBe("unauthenticated");
    expect(await adapter.getAccessToken()).toBeNull();
  });

  test("logout clears everything and emits sessionEnded even when sign-out fails", async () => {
    const strategy = new ScriptedStrategy(false);
    strategy.signOutRejects = true;
    const onSessionCleared = vi.fn();
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
      onSessionCleared,
    });
    await adapter.login(CREDENTIALS);
    const events = recordEvents(adapter);
    await expect(adapter.logout()).resolves.toBeUndefined();
    expect(adapter.currentState).toBe("unauthenticated");
    expect(await adapter.getAccessToken()).toBeNull();
    expect(onSessionCleared).toHaveBeenCalledWith("signedOut");
    expect(events).toEqual([
      { type: "stateChanged", state: "unauthenticated", reason: "signedOut" },
      { type: "sessionEnded", reason: "signedOut" },
    ]);
  });
});

describe("proactive refresh timer (Requirement 16.8)", () => {
  test("fires at expiry minus the configured margin and reschedules", async () => {
    const strategy = new ScriptedStrategy(false);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
    });
    await adapter.login(CREDENTIALS);
    const fireAt = LIFETIME_MS - CONFIG.refreshSafetyMarginSeconds * 1_000;
    await vi.advanceTimersByTimeAsync(fireAt - 1);
    expect(strategy.renewCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(strategy.renewCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(fireAt);
    expect(strategy.renewCalls).toBe(2);
    adapter.dispose();
  });

  test("uses the margin from AUTH_CONFIG", async () => {
    const strategy = new ScriptedStrategy(false);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: { ...CONFIG, refreshSafetyMarginSeconds: 600 },
      contextSource: contextSource(),
    });
    await adapter.login(CREDENTIALS);
    await vi.advanceTimersByTimeAsync(LIFETIME_MS - 600_000 - 1);
    expect(strategy.renewCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(strategy.renewCalls).toBe(1);
    adapter.dispose();
  });

  test("a margin longer than the token lifetime is floored so it cannot loop", async () => {
    const strategy = new ScriptedStrategy(false, 30_000);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
    });
    await adapter.login(CREDENTIALS);
    await vi.advanceTimersByTimeAsync(MIN_REFRESH_DELAY_MS - 1);
    expect(strategy.renewCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(strategy.renewCalls).toBe(1);
    adapter.dispose();
  });

  test("a session end cancels the timer", async () => {
    const strategy = new ScriptedStrategy(false);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
    });
    await adapter.login(CREDENTIALS);
    expect(vi.getTimerCount()).toBe(1);
    await adapter.logout();
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each([
    { refreshSafetyMarginSeconds: -1, refreshRetryDelaySeconds: 30 },
    { refreshSafetyMarginSeconds: Number.NaN, refreshRetryDelaySeconds: 30 },
    { refreshSafetyMarginSeconds: 60, refreshRetryDelaySeconds: 0 },
  ])("rejects an unusable AUTH_CONFIG %j", (config) => {
    expect(
      () =>
        new DefaultAuthAdapter({
          strategy: new ScriptedStrategy(false),
          config,
          contextSource: contextSource(),
        }),
    ).toThrow(RangeError);
  });
});

describe("background suspension (Requirement 16.8, Capacitor)", () => {
  const FIRE_AT = LIFETIME_MS - CONFIG.refreshSafetyMarginSeconds * 1_000;

  test("no refresh fires while backgrounded; returning inside the margin refreshes at once", async () => {
    const { lifecycle } = createFakePlatformPorts();
    const strategy = new ScriptedStrategy(true);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
      lifecycle,
    });
    await adapter.login(CREDENTIALS);
    lifecycle.emit("background");
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(FIRE_AT + 10_000);
    expect(strategy.renewCalls).toBe(0);
    lifecycle.emit("foreground");
    await vi.advanceTimersByTimeAsync(0);
    expect(strategy.renewCalls).toBe(1);
    adapter.dispose();
  });

  test("returning before the margin reschedules for the remaining time", async () => {
    const { lifecycle } = createFakePlatformPorts();
    const strategy = new ScriptedStrategy(true);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
      lifecycle,
    });
    await adapter.login(CREDENTIALS);
    lifecycle.emit("pause");
    await vi.advanceTimersByTimeAsync(10_000);
    lifecycle.emit("resume");
    await vi.advanceTimersByTimeAsync(FIRE_AT - 10_000 - 1);
    expect(strategy.renewCalls).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(strategy.renewCalls).toBe(1);
    adapter.dispose();
  });

  test("a strategy that does not suspend ignores lifecycle events", async () => {
    const { lifecycle } = createFakePlatformPorts();
    const strategy = new ScriptedStrategy(false);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
      lifecycle,
    });
    await adapter.login(CREDENTIALS);
    lifecycle.emit("background");
    await vi.advanceTimersByTimeAsync(FIRE_AT);
    expect(strategy.renewCalls).toBe(1);
    adapter.dispose();
  });

  test("dispose stops reacting to lifecycle events", async () => {
    const { lifecycle } = createFakePlatformPorts();
    const strategy = new ScriptedStrategy(true);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: contextSource(),
      lifecycle,
    });
    await adapter.login(CREDENTIALS);
    adapter.dispose();
    lifecycle.emit("background");
    lifecycle.emit("foreground");
    await vi.advanceTimersByTimeAsync(0);
    expect(strategy.renewCalls).toBe(0);
  });
});

describe("cross-tab refresh lock (Requirements 16.6, 16.8)", () => {
  test("every renewal runs inside the named lock", async () => {
    const taken: string[] = [];
    const refreshLock: RefreshLock = {
      run: async (name, task) => {
        taken.push(name);
        return task();
      },
    };
    const { adapter, transport } = webAdapter({ refreshLock });
    await adapter.login(CREDENTIALS);
    expect(taken).toEqual([]);
    await adapter.refresh();
    expect(taken).toEqual([AUTH_REFRESH_LOCK_NAME]);
    expect(refreshCalls(transport.sent)).toBe(1);
    adapter.dispose();
  });

  test("a lock that throws ends in a stable UNEXPECTED failure, not a rejection", async () => {
    const refreshLock: RefreshLock = {
      run: () => Promise.reject(new Error("lock broke")),
    };
    const { adapter } = webAdapter({ refreshLock });
    await adapter.login(CREDENTIALS);
    await expect(adapter.refresh()).resolves.toEqual({
      ok: false,
      code: "UNEXPECTED",
    });
    adapter.dispose();
  });
});

describe("establishing a session", () => {
  test("login loads the context and authenticates; a bad password changes nothing", async () => {
    const { adapter } = webAdapter();
    expect(await adapter.login({ ...CREDENTIALS, password: "nope" })).toEqual({
      ok: false,
      code: "INVALID_CREDENTIALS",
    });
    expect(adapter.currentState).toBe("initializing");
    expect(await adapter.login(CREDENTIALS)).toEqual({ ok: true });
    expect(adapter.currentState).toBe("authenticated");
    let active: string | undefined;
    adapter.activeOrganization
      .subscribe((m) => (active = m?.organizationId))
      .unsubscribe();
    expect(active).toBe("org-1");
    adapter.dispose();
  });

  test("a failed context load signs out and ends the half-open session", async () => {
    const strategy = new ScriptedStrategy(false);
    const adapter = new DefaultAuthAdapter({
      strategy,
      config: CONFIG,
      contextSource: {
        load: async () => ({ ok: false, code: "UPSTREAM_UNAVAILABLE" }),
        switchOrganization: async () => ({
          ok: false,
          code: "UPSTREAM_UNAVAILABLE",
        }),
      },
    });
    expect(await adapter.login(CREDENTIALS)).toEqual({
      ok: false,
      code: "UPSTREAM_UNAVAILABLE",
    });
    expect(strategy.signOutCalls).toBe(1);
    expect(adapter.currentState).toBe("unauthenticated");
    expect(await adapter.getAccessToken()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("restoreSession: no session ends as unauthenticated, a transient error requires re-authentication", async () => {
    const { adapter, gateway } = webAdapter();
    gateway.failNext("UNAUTHENTICATED");
    expect(await adapter.restoreSession()).toEqual({
      ok: false,
      code: "NO_SESSION",
    });
    expect(adapter.currentState).toBe("unauthenticated");

    const second = webAdapter();
    second.gateway.failNext("UPSTREAM_UNAVAILABLE");
    expect(await second.adapter.restoreSession()).toEqual({
      ok: false,
      code: "NETWORK_ERROR",
    });
    expect(second.adapter.currentState).toBe("reauthRequired");

    const third = webAdapter();
    expect(await third.adapter.restoreSession()).toEqual({ ok: true });
    expect(third.adapter.currentState).toBe("authenticated");
    third.adapter.dispose();
  });

  test("switchOrganization fails closed for a foreign organization and updates the active one", async () => {
    const { adapter } = webAdapter();
    await adapter.login(CREDENTIALS);
    const events = recordEvents(adapter);
    expect(await adapter.switchOrganization("org-999")).toEqual({
      ok: false,
      code: "FORBIDDEN",
    });
    expect(await adapter.switchOrganization("org-2")).toEqual({ ok: true });
    let active: string | undefined;
    adapter.activeOrganization
      .subscribe((m) => (active = m?.organizationId))
      .unsubscribe();
    expect(active).toBe("org-2");
    expect(events).toEqual([
      { type: "organizationSwitched", organizationId: "org-2" },
    ]);
    adapter.dispose();
  });

  test("property: every emitted stateChanged event carries a reason exactly where required", async () => {
    const ops = [
      "login",
      "refresh",
      "logout",
      "restore",
      "failRefresh",
      "networkFail",
    ] as const;
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...ops), { maxLength: 10 }),
        async (sequence) => {
          const strategy = new ScriptedStrategy(false);
          const adapter = new DefaultAuthAdapter({
            strategy,
            config: CONFIG,
            contextSource: contextSource(),
          });
          const events = recordEvents(adapter);
          for (const op of sequence) {
            if (op === "login") await adapter.login(CREDENTIALS);
            else if (op === "refresh") await adapter.refresh();
            else if (op === "logout") await adapter.logout();
            else if (op === "restore") await adapter.restoreSession();
            else {
              strategy.renewResults.push(
                fail(
                  op === "failRefresh" ? "REFRESH_REJECTED" : "NETWORK_ERROR",
                ),
              );
              await adapter.refresh();
            }
          }
          adapter.dispose();
          return events.every(isValidSessionEvent);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("provideAuthAdapter", () => {
  test("builds a DefaultAuthAdapter from the injected strategy, config and hook", async () => {
    const strategy = new ScriptedStrategy(false);
    const onSessionCleared = vi.fn();
    const injector = Injector.create({
      providers: [
        { provide: SESSION_STRATEGY, useValue: strategy },
        { provide: AUTH_CONFIG, useValue: CONFIG },
        { provide: AUTH_CONTEXT_SOURCE, useValue: contextSource() },
        { provide: ON_SESSION_CLEARED, useValue: onSessionCleared },
        ...provideAuthAdapter(),
      ],
    });
    const adapter = injector.get(AUTH_ADAPTER);
    expect(adapter).toBeInstanceOf(DefaultAuthAdapter);
    await adapter.login(CREDENTIALS);
    await adapter.logout();
    expect(onSessionCleared).toHaveBeenCalledWith("signedOut");
  });
});
