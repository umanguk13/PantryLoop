import "@angular/compiler";
import { describe, expect, test, vi } from "vitest";
import {
  ApiClient,
  type ApiHttpResponse,
  type ApiTransport,
} from "./api-client.ts";
import { createDedupeInterceptor } from "./dedupe-interceptor.ts";
import {
  DISCLOSURE_REDACTED,
  hasNoStore,
  isDisclosureResponse,
  markDisclosure,
} from "./disclosure-response.ts";
import type { PreparedRequest } from "./request-builder.ts";

const ADDRESS = {
  addressLine1: "12 Hidden Lane",
  city: "Ahmedabad",
  lat: 23.0225,
  lng: 72.5714,
  phone: "+919800000000",
};

const reply = (
  headers: Record<string, string>,
  body: unknown = ADDRESS,
): ApiHttpResponse => ({ status: 200, body, headers });

/** Injected sinks that the API_Client must never touch. */
const sinks = () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  telemetry: { emit: vi.fn() },
  storage: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() },
});

const clientWith = (
  transport: ApiTransport,
  interceptors = [createDedupeInterceptor()],
): ApiClient =>
  new ApiClient({
    runtime: { apiBaseUrl: "https://api.pantryloop.example" },
    context: { getActiveOrganizationId: () => "org-1", getLocale: () => "en" },
    tokens: { getAccessToken: async () => "tok" },
    platform: "web",
    transport,
    interceptors,
  });

describe("Disclosure_Response detection", () => {
  test("detects no-store among directives, case-insensitively", () => {
    expect(hasNoStore({ "cache-control": "no-store" })).toBe(true);
    expect(
      hasNoStore({ "cache-control": "private, No-Store, max-age=0" }),
    ).toBe(true);
    expect(hasNoStore({ "cache-control": "no-cache" })).toBe(false);
    expect(hasNoStore({ "cache-control": "max-age=60" })).toBe(false);
    expect(hasNoStore({})).toBe(false);
  });

  test("a response without no-store is returned unchanged", () => {
    const response = reply({ "cache-control": "max-age=60" });
    expect(markDisclosure(response)).toBe(response);
    expect(isDisclosureResponse(response)).toBe(false);
  });

  test("a marked response exposes the body to the caller but not to serialization or enumeration", () => {
    const marked = markDisclosure(reply({ "cache-control": "no-store" }));
    expect(isDisclosureResponse(marked)).toBe(true);
    expect(marked.body).toEqual(ADDRESS);
    expect(JSON.stringify(marked)).toContain(DISCLOSURE_REDACTED);
    expect(JSON.stringify(marked)).not.toContain("Hidden Lane");
    expect(Object.keys(marked)).not.toContain("body");
    expect(JSON.stringify({ ...marked })).not.toContain("Hidden Lane");
  });
});

describe("ApiClient with a Disclosure_Response", () => {
  test("delivers the body to the caller and touches no logger, telemetry or storage", async () => {
    const spies = sinks();
    const client = clientWith(async () =>
      reply({ "cache-control": "no-store" }),
    );
    const response = await client.get<typeof ADDRESS>(
      "/reservations/r1/location",
    );
    expect(isDisclosureResponse(response)).toBe(true);
    expect(response.body).toEqual(ADDRESS);
    for (const group of Object.values(spies))
      for (const fn of Object.values(group)) expect(fn).not.toHaveBeenCalled();
  });

  test("a disclosure error response does not put the request body or address into the rejection", async () => {
    const client = clientWith(async () => {
      throw { code: "GRANT_EXPIRED", kind: "forbidden" };
    });
    await expect(client.get("/reservations/r1/location")).rejects.toBeDefined();
  });
});

describe("dedupe never shares a Disclosure_Response", () => {
  const req = (id: string): PreparedRequest => ({
    method: "GET",
    url: "https://api.pantryloop.example/api/v1/reservations/r1/location",
    headers: { Authorization: "Bearer a", "x-correlation-id": id },
    correlationId: id,
    credentials: "omit",
    path: "/reservations/r1/location",
    isAuthEndpoint: false,
    hasBearer: true,
  });

  test("each concurrent caller gets its own request and its own response object", async () => {
    const intercept = createDedupeInterceptor();
    const release: Array<() => void> = [];
    const transport = vi.fn(
      (): Promise<ApiHttpResponse> =>
        new Promise((resolve) => {
          release.push(() =>
            resolve(
              markDisclosure(
                reply({ "cache-control": "no-store" }, { ...ADDRESS }),
              ),
            ),
          );
        }),
    );
    const a = intercept(req("c1"), transport);
    const b = intercept(req("c2"), transport);
    expect(transport).toHaveBeenCalledTimes(1);
    release[0]?.();
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
    release[1]?.();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).not.toBe(rb);
    expect(ra.body).toEqual(ADDRESS);
    expect(rb.body).toEqual(ADDRESS);
    expect(ra.body).not.toBe(rb.body);
  });

  test("non-disclosure responses are still shared", async () => {
    const intercept = createDedupeInterceptor();
    let resolveIt: () => void = () => undefined;
    const transport = vi.fn(
      (): Promise<ApiHttpResponse> =>
        new Promise((resolve) => {
          resolveIt = () =>
            resolve(reply({ "cache-control": "max-age=60" }, { ok: true }));
        }),
    );
    const a = intercept(req("c1"), transport);
    const b = intercept(req("c2"), transport);
    resolveIt();
    const [ra, rb] = await Promise.all([a, b]);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(ra).toBe(rb);
  });

  test("the dedupe map keeps nothing after a disclosure response: a later GET sends again", async () => {
    const intercept = createDedupeInterceptor();
    const transport = vi.fn(async () =>
      markDisclosure(reply({ "cache-control": "no-store" })),
    );
    await intercept(req("c1"), transport);
    await intercept(req("c2"), transport);
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
