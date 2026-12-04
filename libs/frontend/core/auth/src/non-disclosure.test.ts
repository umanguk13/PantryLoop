import "@angular/compiler";
import {
  Component,
  Injector,
  createComponent,
  inject,
  type EnvironmentInjector,
} from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import { Router, provideRouter } from "@angular/router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  API_ACCESS_TOKEN_SOURCE,
  API_CLIENT,
  API_CLIENT_PLATFORM,
  API_OUTCOME_BUS,
  API_REQUEST_CONTEXT,
  API_RUNTIME_CONFIG,
  API_TOKEN_REFRESHER,
  API_WRITE_BLOCKER,
  createSubmission,
  provideApiClient,
  type ApiClient,
  type ApiOutcome,
} from "@pantryloop/frontend/core/api";
import { isApiError, type ApiError } from "@pantryloop/frontend/shared/models";
import {
  ERROR_FIXTURES,
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
  createMockGateway,
  type MockGateway,
  type StableErrorCode,
} from "@pantryloop/frontend/shared/testing";
import {
  FORBIDDEN_DESCRIPTION_KEY,
  FORBIDDEN_TITLE_KEY,
  ForbiddenStateComponent,
} from "@pantryloop/frontend/shared/ui";
import {
  ApiAuthContextSource,
  AUTH_ADAPTER,
  AUTH_CONFIG,
  AUTH_CONTEXT_SOURCE,
  DefaultAuthAdapter,
  OUTCOME_HANDLER,
  ReturnRouteStore,
  SESSION_STRATEGY,
  WebCookieSessionStrategy,
  provideApiOutcomeBinding,
  provideAuthTokenRefresher,
  provideOutcomeHandler,
  provideWriteBlocker,
  type AuthTransport,
  type SessionEvent,
} from "./index.ts";

// Validates: Requirements 6.4, 17.4
//
// Non-disclosure of resource existence. Integration contract section 7: a caller who is not allowed
// to see a resource of another organization gets `403 FORBIDDEN`, and "FORBIDDEN responses never
// distinguish 'the resource does not exist' from 'you may not see it'". So both cases below are
// answered by the Gateway with the same `FORBIDDEN` fixture, and the user must see the same thing.
// Real DefaultAuthAdapter, ApiClient, OutcomeHandler and router over the shared mock gateway, with
// the shared/ui ForbiddenStateComponent rendered from the handler state.

const BASE = "https://api.pantryloop.example";
const NOW = Date.parse("2025-01-01T00:00:00.000Z");

const OTHER_ORG_RESOURCE = "/reservations/res-7f3a-owned-by-org-2";
const MISSING_RESOURCE = "/reservations/res-0000-never-created";

let gateway: MockGateway;
let destroy: (() => void) | undefined;

beforeEach(() => {
  gateway = createMockGateway();
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, name) => {
        headers[name] = value;
      });
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      const reply = gateway.handle({
        method: init?.method ?? "GET",
        path: new URL(url).pathname,
        headers,
        body,
      });
      return new Response(
        reply.body === undefined ? null : JSON.stringify(reply.body),
        {
          status: reply.status,
          headers: {
            "content-type": "application/json",
            "x-correlation-id": "gw-corr-1",
          },
        },
      );
    },
  );
});

afterEach(() => {
  destroy?.();
  destroy = undefined;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const strategyTransport = (): AuthTransport => ({
  async send(request) {
    const response = gateway.handle({
      method: request.method,
      path: request.path,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
    });
    return { status: response.status, body: response.body };
  },
});

/** Page host: shows the in-place forbidden state while the handler reports a forbidden outcome. */
@Component({
  selector: "pl-test-host",
  standalone: true,
  imports: [ForbiddenStateComponent],
  template: `@if (handler.forbidden() !== null) {
    <pl-forbidden-state />
  }`,
})
class HostComponent {
  protected readonly handler = inject(OUTCOME_HANDLER);
}

async function compose() {
  const app = await createApplication({
    providers: [
      provideRouter([{ path: "**", children: [] }]),
      provideApiClient(),
      { provide: API_RUNTIME_CONFIG, useValue: { apiBaseUrl: BASE } },
      {
        provide: API_REQUEST_CONTEXT,
        useValue: {
          getActiveOrganizationId: () => null,
          getLocale: () => "en",
        },
      },
      { provide: API_CLIENT_PLATFORM, useValue: "web" },
      {
        provide: SESSION_STRATEGY,
        useFactory: () => new WebCookieSessionStrategy(strategyTransport()),
      },
      {
        provide: AUTH_CONFIG,
        useValue: {
          refreshSafetyMarginSeconds: 60,
          refreshRetryDelaySeconds: 30,
        },
      },
      {
        provide: AUTH_CONTEXT_SOURCE,
        useFactory: () => {
          const injector = inject(Injector);
          return new ApiAuthContextSource({
            api: {
              get: (path) => injector.get(API_CLIENT).get(path),
              post: (path, body, idempotency) =>
                injector.get(API_CLIENT).post(path, body, idempotency),
            },
            newSubmission: () => createSubmission(),
          });
        },
      },
      {
        provide: AUTH_ADAPTER,
        useFactory: () =>
          new DefaultAuthAdapter({
            strategy: inject(SESSION_STRATEGY),
            config: inject(AUTH_CONFIG),
            contextSource: inject(AUTH_CONTEXT_SOURCE),
            now: () => NOW,
          }),
      },
      {
        provide: API_ACCESS_TOKEN_SOURCE,
        useFactory: () => inject(AUTH_ADAPTER),
      },
      provideAuthTokenRefresher(API_TOKEN_REFRESHER),
      provideOutcomeHandler(),
      provideApiOutcomeBinding(API_OUTCOME_BUS),
      provideWriteBlocker(API_WRITE_BLOCKER),
    ],
  });
  const adapter = app.injector.get(AUTH_ADAPTER) as DefaultAuthAdapter;
  destroy = () => {
    adapter.dispose();
    app.destroy();
  };
  expect(
    await adapter.login({
      email: MOCK_VALID_EMAIL,
      password: MOCK_VALID_PASSWORD,
    }),
  ).toEqual({ ok: true });
  const events: SessionEvent[] = [];
  adapter.sessionEvents.subscribe((e) => events.push(e));
  const outcomes: ApiOutcome[] = [];
  app.injector.get(API_OUTCOME_BUS).outcomes.subscribe((o) => outcomes.push(o));
  return {
    adapter,
    client: app.injector.get(API_CLIENT) as ApiClient,
    router: app.injector.get(Router),
    handler: app.injector.get(OUTCOME_HANDLER),
    returnRoute: app.injector.get(ReturnRouteStore),
    injector: app.injector as EnvironmentInjector,
    events,
    outcomes,
  };
}

/** What the user can observe after one failed read of `resource`. */
interface UserVisible {
  readonly errorKind: string | undefined;
  readonly errorCode: string | undefined;
  readonly errorI18nKey: string | undefined;
  readonly errorStatus: number | undefined;
  readonly errorDetails: unknown;
  readonly forbiddenState: unknown;
  readonly publishedOutcomes: readonly string[];
  readonly url: string;
  readonly authState: string;
  readonly sessionEnded: boolean;
  readonly returnRoute: string | null;
  readonly writesBlocked: boolean;
  readonly html: string;
  readonly text: string;
}

async function observe(
  code: StableErrorCode,
  resource: string,
  routeBefore: string,
): Promise<UserVisible> {
  const env = await compose();
  await env.router.navigateByUrl(routeBefore);
  gateway.failNext(code);
  const error: unknown = await env.client.get(resource).then(
    () => undefined,
    (e: unknown) => e,
  );
  const apiError: ApiError | undefined = isApiError(error) ? error : undefined;

  const host = document.createElement("div");
  document.body.append(host);
  const ref = createComponent(HostComponent, {
    environmentInjector: env.injector,
    hostElement: host,
  });
  ref.changeDetectorRef.detectChanges();
  const html = host.innerHTML.replace(/pl-state-\d+/g, "pl-state-N");
  const text = (host.textContent ?? "").replace(/\s+/g, " ").trim();
  ref.destroy();

  const visible: UserVisible = {
    errorKind: apiError?.kind,
    errorCode: apiError?.code,
    errorI18nKey: apiError?.i18nKey,
    errorStatus: apiError?.status,
    errorDetails: apiError?.details,
    forbiddenState: env.handler.forbidden(),
    publishedOutcomes: env.outcomes.map((o) => o.kind),
    url: env.router.url,
    authState: env.adapter.currentState,
    sessionEnded: env.events.some((e) => e.type === "sessionEnded"),
    returnRoute: env.returnRoute.route(),
    writesBlocked: env.handler.writesBlocked(),
    html,
    text,
  };
  destroy?.();
  destroy = undefined;
  return visible;
}

/** Words that would reveal existence, ownership or another tenant. */
const DISCLOSING =
  /exist|not found|missing|no such|belong|owner|owned|another|other organi|org-2|tenant|member/i;

describe("cross-tenant resource and nonexistent resource look identical (Requirements 6.4, 17.4)", () => {
  test("both are answered by the same FORBIDDEN response (contract section 7), whatever the resource", () => {
    const first = gateway.handle({
      method: "GET",
      path: `/api/v1${OTHER_ORG_RESOURCE}`,
      headers: { authorization: "Bearer t" },
    });
    gateway.failNext("FORBIDDEN");
    const crossTenant = gateway.handle({
      method: "GET",
      path: `/api/v1${OTHER_ORG_RESOURCE}`,
    });
    gateway.failNext("FORBIDDEN");
    const nonexistent = gateway.handle({
      method: "GET",
      path: `/api/v1${MISSING_RESOURCE}`,
    });
    expect(first.status).toBe(404); // sanity: an unrouted path without a queued fixture is not special-cased
    expect(crossTenant).toEqual(nonexistent);
    expect(crossTenant.status).toBe(403);
    expect(JSON.stringify(crossTenant)).not.toMatch(DISCLOSING);
    expect(JSON.stringify(crossTenant)).not.toContain("res-");
  });

  test("the user-visible outcome is the same: state, navigation, session, error, DOM, i18n keys", async () => {
    const crossTenant = await observe(
      "FORBIDDEN",
      OTHER_ORG_RESOURCE,
      "/ngo/reservations",
    );
    const nonexistent = await observe(
      "FORBIDDEN",
      MISSING_RESOURCE,
      "/ngo/reservations",
    );

    expect(crossTenant).toEqual(nonexistent);

    // And what they share is the in-place forbidden state, not a redirect or a sign-out.
    expect(crossTenant.errorKind).toBe("forbidden");
    expect(crossTenant.errorCode).toBe("FORBIDDEN");
    expect(crossTenant.errorStatus).toBe(403);
    expect(crossTenant.publishedOutcomes).toEqual(["forbidden"]);
    expect(crossTenant.forbiddenState).toEqual({
      correlationId: "fixture-correlation-id",
    });
    expect(crossTenant.url).toBe("/ngo/reservations");
    expect(crossTenant.authState).toBe("authenticated");
    expect(crossTenant.sessionEnded).toBe(false);
    expect(crossTenant.returnRoute).toBeNull();
    expect(crossTenant.writesBlocked).toBe(false);
  });

  test("the rendered state uses the shared forbidden i18n keys and says nothing about the resource", async () => {
    const view = await observe(
      "FORBIDDEN",
      OTHER_ORG_RESOURCE,
      "/ngo/reservations",
    );
    // UI_TRANSLATE defaults to returning the key, so the text is the key pair.
    expect(view.text).toBe(
      `${FORBIDDEN_TITLE_KEY} ${FORBIDDEN_DESCRIPTION_KEY}`,
    );
    expect(view.html).toContain('role="alert"');
    for (const key of [FORBIDDEN_TITLE_KEY, FORBIDDEN_DESCRIPTION_KEY])
      expect(key).not.toMatch(DISCLOSING);
    expect(view.html).not.toMatch(DISCLOSING);
    expect(view.html).not.toContain("res-");
    expect(view.url).not.toContain("res-");
  });

  test("the error the page receives carries no resource id, path or ownership hint", async () => {
    for (const resource of [OTHER_ORG_RESOURCE, MISSING_RESOURCE]) {
      const view = await observe("FORBIDDEN", resource, "/ngo/reservations");
      expect(JSON.stringify(view)).not.toContain("res-");
      expect(
        `${view.errorI18nKey ?? ""} ${JSON.stringify(view.errorDetails ?? null)}`,
      ).not.toMatch(DISCLOSING);
    }
  });

  test("the FORBIDDEN fixture message and envelope are generic", () => {
    const envelope = ERROR_FIXTURES.FORBIDDEN.response;
    expect(envelope.status).toBe(403);
    expect(JSON.stringify(envelope.body)).not.toMatch(DISCLOSING);
  });

  test("a second denied read leaves the same state, and navigating away clears it", async () => {
    const env = await compose();
    await env.router.navigateByUrl("/ngo/reservations");
    for (const resource of [OTHER_ORG_RESOURCE, MISSING_RESOURCE]) {
      gateway.failNext("FORBIDDEN");
      await env.client.get(resource).catch(() => undefined);
    }
    expect(env.handler.forbidden()).toEqual({
      correlationId: "fixture-correlation-id",
    });
    env.handler.clearForbidden();
    expect(env.handler.forbidden()).toBeNull();
  });
});

describe("a Gateway NOT_FOUND is a different outcome and never a cross-tenant answer", () => {
  // The contract never answers a cross-tenant request with 404, so the client does not need to
  // equate the two. This pins what the client does with a 404 so a change is noticed: no
  // forbidden state, no redirect, no sign-out, nothing published. The page renders its own
  // not-found state from the typed error (covered by the Shell tests, task 25.6).
  test("NOT_FOUND publishes no outcome, sets no forbidden state, and keeps the user in place", async () => {
    const view = await observe(
      "NOT_FOUND",
      MISSING_RESOURCE,
      "/ngo/reservations",
    );
    expect(view.errorKind).toBe("notFound");
    expect(view.errorCode).toBe("NOT_FOUND");
    expect(view.publishedOutcomes).toEqual([]);
    expect(view.forbiddenState).toBeNull();
    expect(view.text).toBe("");
    expect(view.url).toBe("/ngo/reservations");
    expect(view.authState).toBe("authenticated");
    expect(view.sessionEnded).toBe(false);
    expect(view.returnRoute).toBeNull();
    expect(JSON.stringify(view)).not.toContain("res-");
  });

  test("the NOT_FOUND message does not mention ownership or organizations", () => {
    expect(JSON.stringify(ERROR_FIXTURES.NOT_FOUND.response.body)).not.toMatch(
      /belong|owner|owned|another|other organi|tenant|member|forbidden|permission/i,
    );
  });
});
