import { propertyParameters } from "@pantryloop/frontend-test-tools/property";
import fc from "fast-check";
import { describe, expect, test } from "vitest";

import {
  CLIENT_FAILURE_CODES,
  ERROR_CODE_KINDS,
  normalizeHttpError,
  normalizeNonEnvelopeFailure,
  type NonEnvelopeFailureKind,
} from "./error-normalizer.ts";

const SERVER_CODES = Object.keys(ERROR_CODE_KINDS);
const CLIENT_CODES: readonly string[] = Object.values(CLIENT_FAILURE_CODES);

const statusArb = fc.option(fc.integer({ min: -10, max: 700 }), {
  nil: undefined,
});
const headerArb = fc.option(
  fc.oneof(fc.string(), fc.constantFrom("corr-1", "a.b_c-9")),
  { nil: undefined },
);

const isEnvelope = (body: unknown): boolean => {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return false;
  const error = (body as Record<string, unknown>)["error"];
  if (typeof error !== "object" || error === null || Array.isArray(error))
    return false;
  const e = error as Record<string, unknown>;
  return (
    typeof e["code"] === "string" &&
    e["code"] !== "" &&
    typeof e["message"] === "string"
  );
};

const codeArb = fc.oneof(fc.constantFrom(...SERVER_CODES), fc.string());

/** Partial or absent envelopes, some carrying a real server code that must not be adopted. */
const partialEnvelopeArb = fc.oneof(
  fc.record({ error: fc.record({ code: codeArb }) }),
  fc.record({ error: fc.record({ message: fc.string() }) }),
  fc.record({
    error: fc.record({ code: fc.constant(""), message: fc.string() }),
  }),
  fc.record({
    error: fc.record({
      code: fc.oneof(fc.integer(), fc.constant(null), fc.boolean()),
      message: fc.string(),
    }),
  }),
  fc.record({
    error: fc.record({
      code: codeArb,
      message: fc.oneof(fc.integer(), fc.constant(null)),
    }),
  }),
  fc.record({
    error: fc.oneof(
      fc.string(),
      fc.integer(),
      fc.constant(null),
      fc.array(fc.string()),
    ),
  }),
  fc.record({ code: codeArb, message: fc.string() }),
);

const contractBodyArb = fc
  .oneof(
    fc.constant(undefined),
    fc.constant(null),
    fc.jsonValue(),
    fc.string(),
    fc.integer(),
    partialEnvelopeArb,
  )
  .filter((body) => !isEnvelope(body));

describe("Error_Normalizer non-HTTP failures", () => {
  test("Feature: pl-001-frontend-foundation, Property 2: Non-HTTP failures classify without a response body", () => {
    // Validates: Requirement 19.2
    fc.assert(
      fc.property(
        fc.constantFrom<NonEnvelopeFailureKind>(
          "network",
          "cancelled",
          "timeout",
        ),
        statusArb,
        headerArb,
        (kind, status, header) => {
          const result = normalizeNonEnvelopeFailure({
            kind,
            status,
            correlationIdHeader: header,
          });
          return (
            result.kind === kind &&
            result.code === CLIENT_FAILURE_CODES[kind] &&
            !SERVER_CODES.includes(result.code)
          );
        },
      ),
      propertyParameters(),
    );
  });

  test("Feature: pl-001-frontend-foundation, Property 2: bodies not matching the envelope classify as contract with a client code", () => {
    // Validates: Requirement 19.2
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 599 }),
        contractBodyArb,
        headerArb,
        (status, body, header) => {
          const result = normalizeHttpError({
            status,
            body,
            correlationIdHeader: header,
          });
          return (
            result.kind === "contract" &&
            result.code === CLIENT_FAILURE_CODES.contract &&
            CLIENT_CODES.includes(result.code) &&
            result.details === undefined &&
            result.issues === undefined
          );
        },
      ),
      propertyParameters(),
    );
  });

  test("a partial envelope carrying a stable server code does not adopt that code", () => {
    const result = normalizeHttpError({
      status: 403,
      body: { error: { code: "FORBIDDEN" } },
    });
    expect(result.kind).toBe("contract");
    expect(result.code).toBe("CLIENT_CONTRACT_VIOLATION");
  });
});
