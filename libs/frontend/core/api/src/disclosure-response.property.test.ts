// Feature: pl-001-frontend-foundation, Property 8: No-store responses never reach a storage or logging call
// **Validates: Requirements 18.8, 29.4**
import "@angular/compiler";
import {
  fc,
  propertyParameters,
} from "@pantryloop/frontend-test-tools/property";
import {
  afterEach,
  beforeEach,
  expect,
  test,
  vi,
  type MockInstance,
} from "vitest";
import { ApiClient, type ApiHttpResponse } from "./api-client.ts";
import { createDedupeInterceptor } from "./dedupe-interceptor.ts";
import { idempotencyExempt } from "./idempotency.ts";
import { isDisclosureResponse } from "./disclosure-response.ts";

type AnyFn = (...args: never[]) => unknown;
const spies: MockInstance<AnyFn>[] = [];
const restorers: (() => void)[] = [];

const track = (spy: unknown): void => {
  spies.push(spy as MockInstance<AnyFn>);
};

/** Spy on a method if the host provides it. */
const spyMethod = (target: object | undefined, name: string): void => {
  if (!target) return;
  const record = target as Record<string, unknown>;
  if (typeof record[name] !== "function") return;
  track(vi.spyOn(record as Record<string, AnyFn>, name));
};

beforeEach(() => {
  for (const name of [
    "log",
    "info",
    "warn",
    "error",
    "debug",
    "trace",
    "dir",
    "table",
  ])
    spyMethod(console, name);
  const g = globalThis as Record<string, unknown>;
  const storageProto = (g["Storage"] as { prototype?: object } | undefined)
    ?.prototype;
  for (const name of ["setItem", "removeItem", "clear"])
    spyMethod(storageProto, name);
  for (const store of ["localStorage", "sessionStorage"]) {
    for (const name of ["setItem", "removeItem", "clear"])
      spyMethod(g[store] as object | undefined, name);
  }
  const idb = g["indexedDB"] as object | undefined;
  for (const name of ["open", "deleteDatabase"]) spyMethod(idb, name);
  const caches = g["caches"] as object | undefined;
  for (const name of ["open", "match", "delete"]) spyMethod(caches, name);
  const doc = g["document"] as Document | undefined;
  if (doc) {
    const cookieSetter = vi.fn();
    const original = Object.getOwnPropertyDescriptor(
      Document.prototype,
      "cookie",
    );
    Object.defineProperty(doc, "cookie", {
      configurable: true,
      get: () => "",
      set: cookieSetter,
    });
    spies.push(cookieSetter as unknown as MockInstance<AnyFn>);
    restorers.push(() => {
      Reflect.deleteProperty(doc, "cookie");
      if (original)
        Object.defineProperty(Document.prototype, "cookie", original);
    });
  }
});

afterEach(() => {
  for (const restore of restorers.splice(0)) restore();
  vi.restoreAllMocks();
  spies.length = 0;
});

// Address-like and token-like content, plus arbitrary text.
const sensitiveText = fc.oneof(
  fc.string(),
  fc.constantFrom(
    "12 Hidden Lane, Ahmedabad 380001",
    "Bearer eyJhbGciOi.eyJzdWIiOiIx.sig",
    "sb-refresh-token-abc123",
    "+919800000000",
    "donor@example.org",
    "23.0225,72.5714",
  ),
  fc
    .tuple(
      fc.string(),
      fc.constantFrom("address", "token", "phone", "lat"),
      fc.string(),
    )
    .map(([a, b, c]) => `${a}${b}${c}`),
);

const bodyArb = fc.oneof(
  sensitiveText,
  fc.dictionary(
    fc.constantFrom(
      "addressLine1",
      "city",
      "token",
      "accessToken",
      "phone",
      "lat",
      "lng",
      "x",
    ),
    sensitiveText,
  ),
  fc.array(sensitiveText, { maxLength: 5 }),
  fc.record({
    nested: fc.record({ addressLine1: sensitiveText, token: sensitiveText }),
  }),
);

const noStoreHeader = fc.constantFrom(
  "no-store",
  "No-Store",
  "private, no-store",
  "no-store, max-age=0",
  "NO-STORE, private",
);

const clientFor = (
  response: ApiHttpResponse,
  logger: Record<string, ReturnType<typeof vi.fn>>,
  telemetry: { emit: ReturnType<typeof vi.fn> },
): ApiClient =>
  new ApiClient({
    runtime: { apiBaseUrl: "https://api.pantryloop.example" },
    context: { getActiveOrganizationId: () => "org-1", getLocale: () => "en" },
    tokens: { getAccessToken: async () => "tok" },
    platform: "web",
    transport: async () => response,
    interceptors: [createDedupeInterceptor()],
    // Injected ports: extra properties are ignored by ApiClient if it has no such ports.
    ...({ logger, telemetry } as object),
  });

test("Property 8: a no-store response body never reaches console, storage, cookie, cache, logger or telemetry calls", async () => {
  await fc.assert(
    fc.asyncProperty(
      bodyArb,
      noStoreHeader,
      fc.constantFrom("GET", "POST"),
      async (body, cacheControl, method) => {
        for (const spy of spies) spy.mockClear();
        const logger = {
          debug: vi.fn(),
          info: vi.fn(),
          warn: vi.fn(),
          error: vi.fn(),
        };
        const telemetry = { emit: vi.fn() };
        const client = clientFor(
          { status: 200, body, headers: { "cache-control": cacheControl } },
          logger,
          telemetry,
        );

        const response =
          method === "GET"
            ? await client.get("/reservations/r1/location")
            : await client.post(
                "/reservations/r1/location",
                {},
                idempotencyExempt("property test"),
              );

        expect(isDisclosureResponse(response)).toBe(true);
        expect(response.body).toEqual(body);
        for (const spy of spies) expect(spy).not.toHaveBeenCalled();
        for (const fn of [...Object.values(logger), telemetry.emit])
          expect(fn).not.toHaveBeenCalled();
      },
    ),
    propertyParameters(),
  );
});
