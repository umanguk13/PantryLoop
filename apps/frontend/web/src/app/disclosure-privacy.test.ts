/* eslint-disable no-restricted-globals -- this test observes browser storage to prove nothing private is written to it; it never stores app data */
// Validates: Requirements 6.8, 29.3, 29.5
//
// A Disclosure_Response (Cache-Control: no-store, private address and contact content) is read
// through the real ApiClient and shown by a routed test component inside the real Shell. Afterwards
// none of its private values may appear in the router URL, query string, fragment, history state,
// document title, any shared service, Telemetry events, console output, browser storage or the
// Shell's live region. A negative control proves the detector reports a leak when one exists.
import {
  ApplicationInitStatus,
  Component,
  inject,
  isSignal,
  signal,
} from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Location } from "@angular/common";
import { Router, type Route } from "@angular/router";
import {
  API_CLIENT,
  DISCLOSURE_REDACTED,
  isDisclosureResponse,
  type ApiResponse,
} from "@pantryloop/frontend/core/api";
import {
  AUTH_ADAPTER,
  OUTCOME_HANDLER,
  ReturnRouteStore,
  SessionScope,
  DefaultAuthAdapter,
} from "@pantryloop/frontend/core/auth";
import { I18N_CATALOG_FETCH } from "@pantryloop/frontend/core/i18n";
import {
  TELEMETRY,
  createRedactingTelemetry,
} from "@pantryloop/frontend/core/platform";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";
import {
  MOCK_VALID_EMAIL,
  MOCK_VALID_PASSWORD,
  createMockGateway,
  type MockGateway,
} from "@pantryloop/frontend/shared/testing";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { initAngularTestEnvironment } from "../test-setup.ts";
import { diskCatalogFetch } from "../test-support/disk-catalog-fetch.ts";
import { AppComponent } from "./app.component.ts";
import { createAppConfig } from "./app.config.ts";
import { ErrorNoticeService } from "./errors/error-notice.service.ts";

const runtimeConfig: RuntimeConfig = {
  apiBaseUrl: "https://api.example.test",
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
};

/** Private values of the fixture. Synthetic, distinctive, and unlikely to occur elsewhere. */
const PRIVATE = {
  address: "Plot 4417 Sentinel Lane, Navrangpura, Ahmedabad 380009",
  addressLine: "Plot 4417 Sentinel Lane",
  latitude: 23.02581173,
  longitude: 72.58734071,
  contactName: "Zorvath Quillfeather",
  phone: "+919876500123",
  email: "zorvath.quillfeather@sentinel.example",
} as const;

/** Substrings searched for everywhere. Both coordinates are searched as the digits of the number. */
const SENTINELS: readonly string[] = [
  PRIVATE.address,
  PRIVATE.addressLine,
  "Sentinel Lane",
  String(PRIVATE.latitude),
  String(PRIVATE.longitude),
  PRIVATE.contactName,
  "Quillfeather",
  PRIVATE.phone,
  PRIVATE.email,
];

const DISCLOSURE_PATH = "/fulfillment/disclosures/grant-1";
const DENIED_PATH = "/fulfillment/disclosures/denied";

interface DisclosureBody {
  readonly grantId: string;
  readonly address: string;
  readonly coordinates: { readonly lat: number; readonly lng: number };
  readonly contact: {
    readonly name: string;
    readonly phone: string;
    readonly email: string;
  };
}

/** Local Disclosure_Response fixture: a `no-store` reply with private address and contact data. */
function disclosureFixture(): Response {
  const body: DisclosureBody = {
    grantId: "grant-1",
    address: PRIVATE.address,
    coordinates: { lat: PRIVATE.latitude, lng: PRIVATE.longitude },
    contact: {
      name: PRIVATE.contactName,
      phone: PRIVATE.phone,
      email: PRIVATE.email,
    },
  };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-correlation-id": "gw-corr-disclosure",
    },
  });
}

// --------------------------------------------------------------------- the detector

/** The text forms in which a value could appear: raw, URL-encoded and decoded where possible. */
function variantsOf(sentinel: string): string[] {
  return [
    sentinel,
    sentinel.toLowerCase(),
    encodeURIComponent(sentinel),
    encodeURIComponent(sentinel).toLowerCase(),
    sentinel.replace(/ /g, "+"),
    sentinel.replace(/ /g, "%20"),
  ];
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

/** Sentinel values found in `text`, either directly or after URL-decoding. */
function leaksIn(text: string): string[] {
  const haystacks = [text, text.toLowerCase(), safeDecode(text)];
  return SENTINELS.filter((sentinel) =>
    variantsOf(sentinel).some((variant) =>
      haystacks.some((haystack) => haystack.includes(variant)),
    ),
  );
}

const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Text of everything a service holds in memory that a component could read: its own signals
 * (evaluated), and plain objects, arrays, maps and sets reachable from them. Class instances other
 * than the service itself are not entered, so routers, injectors and clients are not walked.
 */
function memoryOf(service: object): string {
  const parts: string[] = [];
  const seen = new WeakSet<object>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 6) return;
    if (typeof value === "string") {
      parts.push(value);
      return;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      parts.push(String(value));
      return;
    }
    if (isSignal(value)) {
      visit(value(), depth + 1);
      return;
    }
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1));
    } else if (value instanceof Map) {
      value.forEach((item, key) => {
        visit(key, depth + 1);
        visit(item, depth + 1);
      });
    } else if (value instanceof Set) {
      value.forEach((item) => visit(item, depth + 1));
    } else if (isPlain(value)) {
      for (const [key, item] of Object.entries(value)) {
        parts.push(key);
        visit(item, depth + 1);
      }
    }
  };
  for (const [key, item] of Object.entries(service)) {
    parts.push(key);
    visit(item, 0);
  }
  return parts.join("\n");
}

// ------------------------------------------------------------------ test components

/** Test-only page: reads the Disclosure_Response and shows it. The body stays in this component. */
@Component({
  selector: "pl-disclosure-test",
  standalone: true,
  template: `
    <h1>Pickup details</h1>
    @if (view(); as v) {
      <p class="address">{{ v.address }}</p>
      <p class="coordinates">
        {{ v.coordinates.lat }}, {{ v.coordinates.lng }}
      </p>
      <p class="contact">
        {{ v.contact.name }} {{ v.contact.phone }} {{ v.contact.email }}
      </p>
    }
    <button type="button" class="reload" (click)="load()">Reload</button>
  `,
})
class DisclosureTestComponent {
  private readonly client = inject(API_CLIENT);
  protected readonly view = signal<DisclosureBody | null>(null);
  lastResponse: ApiResponse<DisclosureBody> | undefined;

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    const response = await this.client.get<DisclosureBody>(DISCLOSURE_PATH);
    this.lastResponse = response;
    this.view.set(response.body);
  }
}

@Component({
  selector: "pl-disclosure-control",
  standalone: true,
  template: `<h1>Control</h1>`,
})
class ControlComponent {}

// ------------------------------------------------------------------------ harness

let gateway: MockGateway;
const consoleCalls: string[] = [];
const storageCalls: string[] = [];
const telemetryEvents: string[] = [];

beforeAll(() => {
  initAngularTestEnvironment();
});

beforeEach(() => {
  // The fixture token expires at 2025-01-01T01:00Z. Pin the clock so no refresh fires at once.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2025-01-01T00:00:00.000Z"));
  gateway = createMockGateway();
  consoleCalls.length = 0;
  storageCalls.length = 0;
  telemetryEvents.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const path = new URL(url).pathname;
      if (path === `/api/v1${DISCLOSURE_PATH}`) return disclosureFixture();
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, name) => {
        headers[name] = value;
      });
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      if (path === `/api/v1${DENIED_PATH}`) gateway.failNext("FORBIDDEN");
      const reply = gateway.handle({
        method: init?.method ?? "GET",
        path,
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
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(
        args
          .map((arg) => {
            try {
              return typeof arg === "string" ? arg : JSON.stringify(arg);
            } catch {
              return String(arg);
            }
          })
          .join(" "),
      );
    });
  }
  for (const method of ["setItem", "removeItem"] as const) {
    const original = Storage.prototype[method].bind(localStorage) as (
      ...args: string[]
    ) => void;
    vi.spyOn(Storage.prototype, method).mockImplementation(
      (...args: string[]) => {
        storageCalls.push(`${method} ${args.join(" ")}`);
        original(...args);
      },
    );
  }
  // IndexedDB and Cache Storage are absent in jsdom. Where present they are watched too.
  if (typeof indexedDB !== "undefined") {
    vi.spyOn(indexedDB, "open").mockImplementation(() => {
      storageCalls.push("indexedDB.open");
      throw new Error("indexedDB must not be used");
    });
  }
  if (typeof caches !== "undefined") {
    for (const method of ["open", "put"] as const) {
      vi.spyOn(caches, method as "open").mockImplementation(() => {
        storageCalls.push(`caches.${method}`);
        throw new Error("Cache Storage must not be used");
      });
    }
  }
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
  document.title = "";
});

/** The real app configuration, a real sign-in over the mock gateway, and two test-only routes. */
async function start() {
  TestBed.configureTestingModule({
    providers: [
      ...(createAppConfig(runtimeConfig).providers ?? []),
      { provide: I18N_CATALOG_FETCH, useValue: diskCatalogFetch },
      {
        provide: TELEMETRY,
        useValue: createRedactingTelemetry((event) => {
          telemetryEvents.push(JSON.stringify(event));
        }),
      },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const adapter = TestBed.inject(AUTH_ADAPTER) as DefaultAuthAdapter;
  const login = await adapter.login({
    email: MOCK_VALID_EMAIL,
    password: MOCK_VALID_PASSWORD,
  });
  expect(login).toEqual({ ok: true });

  const router = TestBed.inject(Router);
  const config = router.config.map((route): Route => ({ ...route }));
  const layout = config[0];
  if (layout?.children === undefined) throw new Error("layout route missing");
  config[0] = {
    ...layout,
    children: [
      {
        path: "disclosure-test",
        component: DisclosureTestComponent,
        data: { titleKey: "shell.loginTitle" },
      },
      {
        path: "disclosure-control/:value",
        component: ControlComponent,
        data: { titleKey: "shell.loginTitle" },
      },
      ...layout.children,
    ],
  };
  router.resetConfig(config);

  const fixture = TestBed.createComponent(AppComponent);
  const host = fixture.nativeElement as HTMLElement;
  document.body.append(host);
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
  };
  const go = async (url: string): Promise<void> => {
    await router.navigateByUrl(url);
    await settle();
  };
  return { adapter, router, fixture, host, go, settle };
}

type App = Awaited<ReturnType<typeof start>>;

/** Every observable surface, as name -> text. Used by the real checks and by the control. */
function surfaces(app: App): Record<string, string> {
  const outsidePage = app.host.cloneNode(true) as HTMLElement;
  outsidePage.querySelector("pl-disclosure-test")?.remove();
  const location = TestBed.inject(Location);
  return {
    "router.url": app.router.url,
    "router.serializeUrl": app.router.serializeUrl(
      app.router.parseUrl(app.router.url),
    ),
    "Location.path": location.path(true),
    "Location.state": JSON.stringify(location.getState() ?? null),
    "window.location.search": window.location.search,
    "window.location.hash": window.location.hash,
    "window.location.href": window.location.href,
    "window.history.state": JSON.stringify(window.history.state ?? null),
    "document.title": document.title,
    "Shell live region":
      app.host.querySelector(".pl-shell__live")?.textContent ?? "",
    "Shell DOM outside the page (text and attributes)": outsidePage.innerHTML,
    ErrorNoticeService: memoryOf(TestBed.inject(ErrorNoticeService)),
    OutcomeHandler: memoryOf(TestBed.inject(OUTCOME_HANDLER)),
    ReturnRouteStore: memoryOf(TestBed.inject(ReturnRouteStore)),
    SessionScope: memoryOf(TestBed.inject(SessionScope)),
    "Telemetry events": telemetryEvents.join("\n"),
    "console calls": consoleCalls.join("\n"),
    "Storage, IndexedDB and Cache Storage calls": storageCalls.join("\n"),
    "localStorage contents": JSON.stringify({ ...localStorage }),
    "sessionStorage contents": JSON.stringify({ ...sessionStorage }),
  };
}

/** Names of the surfaces that contain a sentinel. Empty means no leak. */
function leakedSurfaces(app: App): string[] {
  return Object.entries(surfaces(app))
    .filter(([, text]) => leaksIn(text).length > 0)
    .map(([name]) => name);
}

// ------------------------------------------------------------------------- tests

describe("detector", () => {
  test("finds raw, URL-encoded and lower-cased forms and ignores unrelated text", () => {
    expect(leaksIn(`/x/${encodeURIComponent(PRIVATE.address)}`)).not.toEqual(
      [],
    );
    expect(leaksIn(`?e=${encodeURIComponent(PRIVATE.email)}`)).not.toEqual([]);
    expect(leaksIn(PRIVATE.phone.toLowerCase())).not.toEqual([]);
    expect(leaksIn("/ngo/reservations Sign in | PantryLoop")).toEqual([]);
  });
});

describe("Disclosure_Response through the Shell (Requirements 6.8, 29.3, 29.5)", () => {
  test("the page shows the private values, and nothing else in the application holds them", async () => {
    const app = await start();
    await app.go("/disclosure-test");

    // The fixture reached the view, so the checks below are not vacuous.
    const page = app.host.querySelector("pl-disclosure-test");
    expect(page?.querySelector(".address")?.textContent).toContain(
      PRIVATE.address,
    );
    expect(page?.querySelector(".contact")?.textContent).toContain(
      PRIVATE.email,
    );
    expect(
      app.host.querySelector("pl-shell pl-disclosure-test"),
    ).not.toBeNull();
    expect(app.router.url).toBe("/disclosure-test");
    expect(document.title).toBe("Sign in | PantryLoop");

    expect(leakedSurfaces(app)).toEqual([]);

    // Interaction: reload the data, then a denied request that drives OutcomeHandler state.
    (page?.querySelector(".reload") as HTMLButtonElement).click();
    await app.settle();
    await TestBed.inject(API_CLIENT)
      .get(DENIED_PATH)
      .catch(() => undefined);
    await app.settle();
    expect(TestBed.inject(OUTCOME_HANDLER).forbidden()).not.toBeNull();
    expect(leakedSurfaces(app)).toEqual([]);

    // Navigation away and back, and to an unknown URL.
    await app.go("/");
    expect(app.host.querySelector("pl-disclosure-test")).toBeNull();
    expect(leakedSurfaces(app)).toEqual([]);
    await app.go("/disclosure-test");
    await app.go("/no-such-page");
    expect(leakedSurfaces(app)).toEqual([]);

    // Sign-out leaves nothing behind either.
    await app.adapter.logout();
    await app.settle();
    expect(leakedSurfaces(app)).toEqual([]);
  });

  test("the response object does not serialize its body, and the body stays readable by the caller", async () => {
    const app = await start();
    const response =
      await TestBed.inject(API_CLIENT).get<DisclosureBody>(DISCLOSURE_PATH);
    expect(isDisclosureResponse(response)).toBe(true);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect((response.body as DisclosureBody).address).toBe(PRIVATE.address);

    const serialized = [
      JSON.stringify(response),
      JSON.stringify({ ...response }),
      JSON.stringify(Object.entries(response)),
      JSON.stringify(Object.keys(response)),
      String(JSON.stringify([response])),
    ];
    for (const text of serialized) expect(leaksIn(text)).toEqual([]);
    expect(JSON.stringify(response)).toContain(DISCLOSURE_REDACTED);
    expect(leakedSurfaces(app)).toEqual([]);
  });

  test("the only Telemetry events are those the app records, and none carries a private value", async () => {
    const app = await start();
    await app.go("/disclosure-test");
    expect(telemetryEvents.join("\n")).not.toContain(PRIVATE.contactName);
    expect(leaksIn(telemetryEvents.join("\n"))).toEqual([]);
  });
});

describe("negative control: the detector reports a leak when one exists", () => {
  test("a private value placed in a route parameter is found in the router URL", async () => {
    const app = await start();
    await app.go(`/disclosure-control/${encodeURIComponent(PRIVATE.address)}`);
    const leaked = leakedSurfaces(app);
    expect(leaked).toContain("router.url");
    expect(leaked).toContain("Location.path");
  });

  test("a private value in the query string, fragment, history state, title, console and storage is found", async () => {
    const app = await start();
    await app.go(
      `/disclosure-test?email=${encodeURIComponent(PRIVATE.email)}#${encodeURIComponent(PRIVATE.phone)}`,
    );
    window.history.replaceState({ contact: PRIVATE.contactName }, "", "/");
    document.title = `${PRIVATE.addressLine} | PantryLoop`;
    console.warn("address", PRIVATE.address);
    localStorage.setItem("last", PRIVATE.email);
    TestBed.inject(ReturnRouteStore).set(
      `/x/${encodeURIComponent(PRIVATE.phone)}`,
    );
    telemetryEvents.push(JSON.stringify({ message: PRIVATE.email }));

    const leaked = leakedSurfaces(app);
    for (const name of [
      "router.url",
      "window.history.state",
      "document.title",
      "console calls",
      "Storage, IndexedDB and Cache Storage calls",
      "localStorage contents",
      "ReturnRouteStore",
      "Telemetry events",
    ]) {
      expect(leaked).toContain(name);
    }
  });

  test("a private value held by a service signal is found", async () => {
    const app = await start();
    TestBed.inject(ErrorNoticeService).show(
      PRIVATE.address,
      "/disclosure-test",
    );
    expect(leakedSurfaces(app)).toContain("ErrorNoticeService");
  });
});
