// Validates: Requirements 17.1, 17.2, 17.7, 6.7, 6.4
// Full outcome table: each guard x each AuthState x each membership/role/status situation, as both
// canActivate and canMatch. Expected outcomes are written out by hand, not derived from the
// predicates, so a change in guard behaviour fails here.
import "@angular/compiler";
import { Component } from "@angular/core";
import { getTestBed, TestBed } from "@angular/core/testing";
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from "@angular/platform-browser/testing";
import { provideRouter, Router, type Routes } from "@angular/router";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import type {
  AuthState,
  Membership,
  PlatformRole,
  RequestContext,
} from "@pantryloop/frontend/shared/models";
import { PLATFORM_ROLES } from "@pantryloop/frontend/shared/models";
import { AUTH_ADAPTER, type AuthAdapter } from "./auth-adapter.ts";
import { ReturnRouteStore } from "./return-route.ts";
import {
  activeOrganizationGuard,
  authGuard,
  guestGuard,
  organizationStatusGuard,
  roleGuard,
  type DualGuard,
} from "./route-guards.ts";

@Component({ selector: "pl-matrix-page", template: "" })
class PageComponent {}

type OrgStatus = Membership["organizationStatus"];
const STATUSES: readonly OrgStatus[] = [
  "PENDING",
  "VERIFIED",
  "REJECTED",
  "SUSPENDED",
];

const member = (
  role: PlatformRole,
  organizationStatus: OrgStatus = "VERIFIED",
  organizationId = "org-1",
): Membership => ({
  organizationId,
  organizationType: role.startsWith("DONOR")
    ? "DONOR"
    : role.startsWith("DELIVERY")
      ? "DELIVERY_PARTNER"
      : "NGO",
  role,
  organizationStatus,
});
const ctx = (
  memberships: Membership[],
  activeOrganizationId?: string,
): RequestContext =>
  activeOrganizationId === undefined
    ? { userId: "u-1", memberships }
    : { userId: "u-1", memberships, activeOrganizationId };

/** Guards in the table. `key` names the route; `data` is the route data the guard reads. */
interface GuardCase {
  readonly key: string;
  readonly guard: DualGuard;
  readonly data?: Record<string, unknown>;
}
const GUARDS: readonly GuardCase[] = [
  { key: "auth", guard: authGuard },
  { key: "guest", guard: guestGuard },
  { key: "role", guard: roleGuard("NGO_ADMIN") },
  { key: "org", guard: activeOrganizationGuard },
  { key: "status", guard: organizationStatusGuard },
];

const ROUTES: Routes = [
  { path: "login", component: PageComponent, canActivate: [guestGuard] },
  { path: "forbidden", component: PageComponent },
  ...GUARDS.flatMap(({ key, guard, data }): Routes => [
    {
      path: `act-${key}`,
      component: PageComponent,
      canActivate: [guard],
      ...(data ? { data } : {}),
    },
    {
      path: `match-${key}`,
      canMatch: [guard],
      component: PageComponent,
      ...(data ? { data } : {}),
    },
  ]),
  ...STATUSES.flatMap((required): Routes => [
    {
      path: `act-status-${required}`,
      component: PageComponent,
      canActivate: [organizationStatusGuard],
      data: { requiredOrganizationStatus: required },
    },
    {
      path: `match-status-${required}`,
      canMatch: [organizationStatusGuard],
      component: PageComponent,
      data: { requiredOrganizationStatus: required },
    },
  ]),
  {
    path: "act-role-multi",
    component: PageComponent,
    canActivate: [roleGuard(["NGO_ADMIN", "NGO_STAFF"])],
  },
  {
    path: "match-role-multi",
    canMatch: [roleGuard(["NGO_ADMIN", "NGO_STAFF"])],
    component: PageComponent,
  },
  { path: "**", component: PageComponent },
];

/** Minimal adapter: the guards read only `authState` and `context`. */
class StubAdapter {
  readonly state = new BehaviorSubject<AuthState>("initializing");
  readonly ctx = new BehaviorSubject<RequestContext | null>(null);
  readonly authState = this.state.asObservable();
  readonly context = this.ctx.asObservable();
}

type Outcome = "allow" | "login" | "home" | "forbidden" | "unmatched";

function setup(stub: StubAdapter) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(ROUTES),
      // Test double: only the two members the guards read are implemented.
      { provide: AUTH_ADAPTER, useValue: stub as unknown as AuthAdapter },
    ],
  });
  return {
    router: TestBed.inject(Router),
    store: TestBed.inject(ReturnRouteStore),
  };
}

function observed(router: Router, requested: string): Outcome {
  if (router.url === "/login") return "login";
  if (router.url === "/forbidden") return "forbidden";
  if (router.url === "/") return "home";
  expect(router.url).toBe(requested);
  return router.routerState.snapshot.root.firstChild?.routeConfig?.path === "**"
    ? "unmatched"
    : "allow";
}

async function run(
  state: AuthState,
  context: RequestContext | null,
  path: string,
): Promise<{ outcome: Outcome; store: ReturnRouteStore }> {
  const stub = new StubAdapter();
  stub.ctx.next(context);
  const { router, store } = setup(stub);
  const url = `/${path}`;
  if (state === "initializing") {
    const navigation = router.navigateByUrl(url);
    await Promise.resolve();
    await Promise.resolve();
    // Still waiting: nothing decided and nothing remembered while the adapter initializes.
    expect(router.url).toBe("/");
    expect(store.route()).toBeNull();
    stub.state.next("authenticated");
    await navigation;
  } else {
    stub.state.next(state);
    await router.navigateByUrl(url);
  }
  return { outcome: observed(router, url), store };
}

beforeAll(() => {
  getTestBed().initTestEnvironment(
    BrowserTestingModule,
    platformBrowserTesting(),
  );
});
afterEach(() => TestBed.resetTestingModule());

const SIGNED_OUT: readonly AuthState[] = ["unauthenticated", "reauthRequired"];
const SIGNED_IN: readonly AuthState[] = ["authenticated", "refreshing"];

/** Situation name, context, and whether [auth, role NGO_ADMIN, active organization, status VERIFIED] allow. */
const SITUATIONS: ReadonlyArray<
  readonly [
    string,
    RequestContext | null,
    readonly [boolean, boolean, boolean, boolean],
  ]
> = [
  [
    "verified NGO_ADMIN, active",
    ctx([member("NGO_ADMIN")], "org-1"),
    [true, true, true, true],
  ],
  [
    "suspended NGO_ADMIN, active",
    ctx([member("NGO_ADMIN", "SUSPENDED")], "org-1"),
    [true, true, true, false],
  ],
  [
    "pending NGO_STAFF, active",
    ctx([member("NGO_STAFF", "PENDING")], "org-1"),
    [true, false, true, false],
  ],
  [
    "verified DONOR_ADMIN, active",
    ctx([member("DONOR_ADMIN")], "org-1"),
    [true, false, true, true],
  ],
  ["no memberships", ctx([]), [true, false, false, false]],
  [
    "two memberships, none active",
    ctx([member("NGO_STAFF"), member("NGO_ADMIN", "VERIFIED", "org-2")]),
    [true, true, false, false],
  ],
  [
    "active organization not in memberships",
    ctx([member("NGO_ADMIN")], "org-9"),
    [true, false, false, false],
  ],
  ["no context", null, [true, false, false, false]],
];
const COLUMN: Record<string, number> = { auth: 0, role: 1, org: 2, status: 3 };

describe("guards x AuthState (signed out and initializing)", () => {
  for (const mode of ["act", "match"] as const) {
    describe(mode === "act" ? "canActivate" : "canMatch", () => {
      for (const { key } of GUARDS) {
        test.each(SIGNED_OUT)(
          `${key} / %s: guest passes, every other guard goes to login and remembers the path`,
          async (state) => {
            const { outcome, store } = await run(state, null, `${mode}-${key}`);
            if (key === "guest") {
              expect(outcome).toBe("allow");
              expect(store.route()).toBeNull();
            } else {
              expect(outcome).toBe("login");
              expect(store.route()).toBe(`/${mode}-${key}`);
            }
          },
        );

        test(`${key} / initializing: waits, then decides on the settled state`, async () => {
          const allowed = ctx([member("NGO_ADMIN")], "org-1");
          const { outcome } = await run(
            "initializing",
            allowed,
            `${mode}-${key}`,
          );
          expect(outcome).toBe(key === "guest" ? "home" : "allow");
        });
      }
    });
  }
});

describe("guards x signed-in AuthState x membership situation", () => {
  for (const mode of ["act", "match"] as const) {
    describe(mode === "act" ? "canActivate" : "canMatch", () => {
      for (const state of SIGNED_IN) {
        for (const [name, context, allows] of SITUATIONS) {
          for (const key of ["auth", "role", "org", "status"] as const) {
            test(`${state} / ${name} / ${key}`, async () => {
              const { outcome, store } = await run(
                state,
                context,
                `${mode}-${key}`,
              );
              const expected: Outcome = allows[COLUMN[key] ?? 0]!
                ? "allow"
                : mode === "act"
                  ? "forbidden"
                  : "unmatched";
              expect(outcome).toBe(expected);
              expect(store.route()).toBeNull();
            });
          }
          test(`${state} / ${name} / guest: signed-in user is sent home`, async () => {
            const { outcome } = await run(state, context, `${mode}-guest`);
            expect(outcome).toBe("home");
          });
        }
      }
    });
  }
});

describe("roleGuard x every platform role", () => {
  for (const mode of ["act", "match"] as const) {
    test.each(PLATFORM_ROLES)(
      `${mode}: %s against NGO_ADMIN and a two-role list`,
      async (role) => {
        const context = ctx([member(role)], "org-1");
        const denied: Outcome = mode === "act" ? "forbidden" : "unmatched";
        const single = await run("authenticated", context, `${mode}-role`);
        expect(single.outcome).toBe(role === "NGO_ADMIN" ? "allow" : denied);
        TestBed.resetTestingModule();
        const multi = await run("authenticated", context, `${mode}-role-multi`);
        expect(multi.outcome).toBe(
          role === "NGO_ADMIN" || role === "NGO_STAFF" ? "allow" : denied,
        );
      },
    );
  }
});

describe("organizationStatusGuard x required status x actual status", () => {
  for (const mode of ["act", "match"] as const) {
    for (const required of STATUSES) {
      test.each(STATUSES)(
        `${mode}: requires ${required}, organization is %s`,
        async (actual) => {
          const { outcome } = await run(
            "authenticated",
            ctx([member("NGO_ADMIN", actual)], "org-1"),
            `${mode}-status-${required}`,
          );
          expect(outcome).toBe(
            actual === required
              ? "allow"
              : mode === "act"
                ? "forbidden"
                : "unmatched",
          );
        },
      );
    }
  }
});

describe("denial never reveals which rule denied (Requirement 6.4)", () => {
  test("every canActivate denial, whatever the rule, lands on the same bare forbidden URL", async () => {
    const urls = new Set<string>();
    const states = new Set<string>();
    for (const path of [
      "act-role",
      "act-status",
      "act-role-multi",
      "act-status-PENDING",
    ]) {
      const stub = new StubAdapter();
      stub.ctx.next(ctx([member("DONOR_STAFF", "SUSPENDED")], "org-1"));
      stub.state.next("authenticated");
      const { router } = setup(stub);
      await router.navigateByUrl(`/${path}`);
      urls.add(router.url);
      // The redirect carries no hint of the rule or the requested path (Requirement 6.8).
      states.add(
        JSON.stringify(window.history.state ?? null).replace(
          /"navigationId":\d+/,
          "",
        ),
      );
      TestBed.resetTestingModule();
    }
    expect([...urls]).toEqual(["/forbidden"]);
    expect(states.size).toBe(1);
    expect([...states].join("")).not.toContain("act-");
  });

  test("a canMatch role denial is indistinguishable from a path that does not exist", async () => {
    const stub = new StubAdapter();
    stub.ctx.next(ctx([member("DONOR_STAFF")], "org-1"));
    stub.state.next("authenticated");
    const { router, store } = setup(stub);
    await router.navigateByUrl("/match-role");
    const denied = {
      matched: router.routerState.snapshot.root.firstChild?.routeConfig?.path,
      pending: store.route(),
    };
    await router.navigateByUrl("/no-such-route");
    const missing = {
      matched: router.routerState.snapshot.root.firstChild?.routeConfig?.path,
      pending: store.route(),
    };
    expect(denied).toEqual(missing);
    expect(denied.matched).toBe("**");
  });
});
