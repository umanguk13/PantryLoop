import { describe, expect, test } from "vitest";
import {
  API_ERROR_KINDS,
  isApiError,
} from "@pantryloop/frontend/shared/models";
import {
  ERROR_FIXTURES,
  STABLE_ERROR_CODES,
} from "@pantryloop/frontend/shared/testing";

import {
  CLIENT_FAILURE_CODES,
  ERROR_CODE_KINDS,
  normalizeHttpError,
  normalizeNonEnvelopeFailure,
  parseRetryAfter,
  sanitizeDetails,
} from "./error-normalizer.ts";

const envelope = (
  code: string,
  details?: unknown,
  correlationId: string | null = "corr-1",
) => ({
  error: {
    code,
    message: "server text",
    ...(correlationId === null ? {} : { correlationId }),
    ...(details === undefined ? {} : { details }),
  },
});

describe("stable code mapping (19.1, 19.3)", () => {
  test("every stable code maps to a distinct kind with i18n key and exact code", () => {
    const kinds = new Set<string>();
    for (const code of STABLE_ERROR_CODES) {
      const error = normalizeHttpError({ status: 400, body: envelope(code) });
      expect(error.code).toBe(code);
      expect(error.kind).not.toBe("unknown");
      expect(error.i18nKey).toBe(`ui.errors.${error.kind}`);
      expect(isApiError(error)).toBe(true);
      kinds.add(error.kind);
    }
    expect(kinds.size).toBe(STABLE_ERROR_CODES.length);
    expect(Object.keys(ERROR_CODE_KINDS).sort()).toEqual(
      [...STABLE_ERROR_CODES].sort(),
    );
  });

  test("maps BAD_REQUEST to badRequest and INTERNAL_ERROR to internal", () => {
    expect(
      normalizeHttpError({ status: 400, body: envelope("BAD_REQUEST") }).kind,
    ).toBe("badRequest");
    expect(
      normalizeHttpError({ status: 500, body: envelope("INTERNAL_ERROR") })
        .kind,
    ).toBe("internal");
  });

  test("works on the Contract_Fixture bodies", () => {
    for (const code of STABLE_ERROR_CODES) {
      const fixture = ERROR_FIXTURES[code];
      const error = normalizeHttpError({
        status: fixture.response.status,
        body: fixture.response.body,
      });
      expect(error.code).toBe(code);
      expect(error.status).toBe(fixture.response.status);
    }
  });

  test("unknown codes keep the code verbatim, including prototype-like names", () => {
    for (const code of [
      "SOMETHING_NEW",
      "toString",
      "__proto__",
      "constructor",
      "forbidden",
    ]) {
      const error = normalizeHttpError({ status: 418, body: envelope(code) });
      expect(error.kind).toBe("unknown");
      expect(error.code).toBe(code);
      expect(error.i18nKey).toBe("ui.errors.unknown");
    }
  });

  test("every produced kind has an i18n key and is a known kind", () => {
    expect(API_ERROR_KINDS).toContain(
      normalizeHttpError({ status: 500, body: envelope("X") }).kind,
    );
  });

  test("carries status, body correlation ID, falls back to header, never to an invalid value", () => {
    expect(
      normalizeHttpError({ status: 404, body: envelope("NOT_FOUND") }),
    ).toMatchObject({ status: 404, correlationId: "corr-1" });
    expect(
      normalizeHttpError({
        status: 404,
        body: envelope("NOT_FOUND", undefined, null),
        correlationIdHeader: "hdr-9",
      }).correlationId,
    ).toBe("hdr-9");
    expect(
      normalizeHttpError({
        status: 404,
        body: envelope("NOT_FOUND", undefined, "bad id!"),
        correlationIdHeader: "bad id!",
      }).correlationId,
    ).toBeUndefined();
  });

  test("retryable is true only for transient kinds", () => {
    const retryable = (code: string): boolean =>
      normalizeHttpError({ status: 500, body: envelope(code) }).retryable;
    for (const code of [
      "RATE_LIMITED",
      "UPSTREAM_UNAVAILABLE",
      "UPSTREAM_TIMEOUT",
      "AUTH_PROVIDER_UNAVAILABLE",
    ]) {
      expect(retryable(code)).toBe(true);
    }
    for (const code of [
      "FORBIDDEN",
      "VALIDATION_FAILED",
      "INTERNAL_ERROR",
      "NOT_FOUND",
      "UNKNOWN_X",
    ]) {
      expect(retryable(code)).toBe(false);
    }
  });
});

describe("non-HTTP failures (19.2)", () => {
  test.each(["network", "timeout", "cancelled", "contract"] as const)(
    "%s",
    (kind) => {
      const error = normalizeNonEnvelopeFailure({ kind });
      expect(error).toMatchObject({
        kind,
        code: CLIENT_FAILURE_CODES[kind],
        i18nKey: `ui.errors.${kind}`,
      });
      expect(error.status).toBeUndefined();
      expect(isApiError(error)).toBe(true);
    },
  );

  test("network and timeout are retryable, cancelled and contract are not", () => {
    expect(normalizeNonEnvelopeFailure({ kind: "network" }).retryable).toBe(
      true,
    );
    expect(normalizeNonEnvelopeFailure({ kind: "timeout" }).retryable).toBe(
      true,
    );
    expect(normalizeNonEnvelopeFailure({ kind: "cancelled" }).retryable).toBe(
      false,
    );
    expect(normalizeNonEnvelopeFailure({ kind: "contract" }).retryable).toBe(
      false,
    );
  });

  test("bodies that are not the envelope become contract without a fabricated code", () => {
    const bodies: unknown[] = [
      undefined,
      null,
      "<html>502</html>",
      42,
      [],
      {},
      { error: null },
      { error: "oops" },
      { error: {} },
      { error: { code: 5, message: "m" } },
      { error: { code: "", message: "m" } },
      { error: { code: "FORBIDDEN" } },
      { code: "FORBIDDEN", message: "m" },
    ];
    for (const body of bodies) {
      const error = normalizeHttpError({
        status: 502,
        body,
        correlationIdHeader: "hdr-1",
      });
      expect(error).toMatchObject({
        kind: "contract",
        code: CLIENT_FAILURE_CODES.contract,
        status: 502,
        correlationId: "hdr-1",
      });
    }
  });

  test("an invalid or missing HTTP status is omitted", () => {
    expect(
      normalizeHttpError({ status: Number.NaN, body: undefined }).status,
    ).toBeUndefined();
    expect(
      normalizeHttpError({ status: 0, body: undefined }).status,
    ).toBeUndefined();
  });

  test("never throws on hostile bodies", () => {
    const hostile = new Proxy(
      {},
      {
        get: () => {
          throw new Error("boom");
        },
        ownKeys: () => {
          throw new Error("boom");
        },
      },
    );
    expect(() =>
      normalizeHttpError({ status: 500, body: hostile }),
    ).not.toThrow();
    expect(normalizeHttpError({ status: 500, body: hostile }).kind).toBe(
      "contract",
    );
    const getter = {
      error: {
        code: "FORBIDDEN",
        message: "m",
        get details(): never {
          throw new Error("boom");
        },
      },
    };
    expect(normalizeHttpError({ status: 403, body: getter }).kind).toBe(
      "contract",
    );
  });
});

describe("Retry-After (19.4)", () => {
  const rate = (retryAfterHeader: string | null | undefined, now?: number) =>
    normalizeHttpError({
      status: 429,
      body: envelope("RATE_LIMITED"),
      retryAfterHeader,
      now,
    }).retryAfterSeconds;

  test("exposes delta-seconds on RATE_LIMITED", () => {
    expect(rate("7")).toBe(7);
    expect(rate(" 0 ")).toBe(0);
  });

  test("converts an HTTP-date relative to now", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(rate("Thu, 01 Jan 2026 00:00:30 GMT", now)).toBe(30);
    expect(rate("Wed, 31 Dec 2025 23:00:00 GMT", now)).toBe(0);
  });

  test("ignores missing, malformed, negative or fractional values and caps huge ones", () => {
    for (const value of [undefined, null, "", "soon", "-5", "1.5", "NaN"])
      expect(rate(value)).toBeUndefined();
    expect(parseRetryAfter("999999999")).toBe(86_400);
  });

  test("is not exposed on other kinds", () => {
    expect(
      normalizeHttpError({
        status: 503,
        body: envelope("UPSTREAM_UNAVAILABLE"),
        retryAfterHeader: "5",
      }).retryAfterSeconds,
    ).toBeUndefined();
  });
});

describe("unsafe details stripping (19.5)", () => {
  test("keeps string, number, boolean and string[] entries, drops everything else", () => {
    const details = {
      field: "name",
      max: 10,
      flag: true,
      tags: ["a", "b"],
      nested: { a: 1 },
      objects: [{ a: 1 }],
      mixed: ["a", 1],
      nothing: null,
      missing: undefined,
      inf: Number.POSITIVE_INFINITY,
      fn: "function () {}",
    };
    const error = normalizeHttpError({
      status: 400,
      body: envelope("BAD_REQUEST", details),
    });
    expect(error.details).toEqual({
      field: "name",
      max: 10,
      flag: true,
      tags: ["a", "b"],
      fn: "function () {}",
    });
  });

  test("omits details when nothing safe remains or details is not a plain object", () => {
    for (const details of [{ nested: {} }, {}, [], "text", 5, null]) {
      expect(
        normalizeHttpError({
          status: 400,
          body: envelope("BAD_REQUEST", details),
        }).details,
      ).toBeUndefined();
    }
  });

  test("a __proto__ key stays an own data property", () => {
    const parsed = JSON.parse('{"__proto__":"x","a":"y"}') as unknown;
    const safe = sanitizeDetails(parsed);
    expect(Object.getPrototypeOf(safe)).toBe(Object.prototype);
    expect(Object.keys(safe ?? {})).toEqual(["__proto__", "a"]);
  });

  test("VALIDATION_FAILED keeps issues reduced to { path, message } strings", () => {
    const details = {
      issues: [
        { path: "name", message: "required", extra: "dropped", stack: "x" },
        { path: "age", message: 5 },
        { path: "x" },
        "text",
        null,
        { path: "", message: "form level" },
      ],
      field: "x",
    };
    const error = normalizeHttpError({
      status: 400,
      body: envelope("VALIDATION_FAILED", details),
    });
    expect(error.issues).toEqual([
      { path: "name", message: "required" },
      { path: "", message: "form level" },
    ]);
    expect(error.details).toEqual({ field: "x" });
  });

  test("issues are dropped for every other code and never leak into details as objects", () => {
    const details = { issues: [{ path: "a", message: "b" }] };
    const error = normalizeHttpError({
      status: 400,
      body: envelope("BAD_REQUEST", details),
    });
    expect(error.issues).toBeUndefined();
    expect(error.details).toBeUndefined();
  });

  test("VALIDATION_FAILED without usable issues omits the field", () => {
    expect(
      normalizeHttpError({
        status: 400,
        body: envelope("VALIDATION_FAILED", { issues: "nope" }),
      }).issues,
    ).toBeUndefined();
    expect(
      normalizeHttpError({ status: 400, body: envelope("VALIDATION_FAILED") })
        .issues,
    ).toBeUndefined();
  });
});

describe("determinism (19.6)", () => {
  test("same input gives deeply equal output", () => {
    const input = {
      status: 429,
      body: envelope("RATE_LIMITED", { a: 1 }),
      retryAfterHeader: "3",
    };
    expect(normalizeHttpError(input)).toEqual(normalizeHttpError(input));
  });
});
