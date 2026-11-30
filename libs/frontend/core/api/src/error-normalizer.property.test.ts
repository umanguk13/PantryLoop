// Feature: pl-001-frontend-foundation, Property 1: Error classification is total and sound
// **Validates: Requirements 19.1, 19.3**
import { assertProperty, fc } from "@pantryloop/frontend-test-tools/property";
import { expect, test } from "vitest";
import { ERROR_CODE_KINDS, normalizeHttpError } from "./error-normalizer.ts";

const STABLE_CODES = Object.keys(ERROR_CODE_KINDS);

const envelope = (code: string) => ({ error: { code, message: "m" } });
const statusArb = fc.integer({ min: 100, max: 599 });

test("Feature: pl-001-frontend-foundation, Property 1: stable codes map to distinct kinds, code preserved", () => {
  expect(STABLE_CODES).toHaveLength(13);
  expect(new Set(Object.values(ERROR_CODE_KINDS)).size).toBe(13);
  assertProperty(
    fc.property(fc.constantFrom(...STABLE_CODES), statusArb, (code, status) => {
      const result = normalizeHttpError({ status, body: envelope(code) });
      return result.kind === ERROR_CODE_KINDS[code] && result.code === code;
    }),
  );
});

test("Feature: pl-001-frontend-foundation, Property 1: other codes are unknown with code preserved, never throw", () => {
  assertProperty(
    fc.property(
      fc.string({ minLength: 1 }).filter((c) => !STABLE_CODES.includes(c)),
      statusArb,
      (code, status) => {
        const result = normalizeHttpError({ status, body: envelope(code) });
        return result.kind === "unknown" && result.code === code;
      },
    ),
  );
  // Prototype-chain names must not be mistaken for stable codes.
  for (const code of [
    "__proto__",
    "constructor",
    "toString",
    "hasOwnProperty",
  ]) {
    const result = normalizeHttpError({ status: 500, body: envelope(code) });
    expect(result.kind).toBe("unknown");
    expect(result.code).toBe(code);
  }
});

test("Feature: pl-001-frontend-foundation, Property 1: arbitrary input never throws", () => {
  assertProperty(
    fc.property(fc.anything(), fc.anything(), (status, body) => {
      const result = normalizeHttpError({ status: status as number, body });
      return typeof result.kind === "string" && typeof result.code === "string";
    }),
  );
});

test("Feature: pl-001-frontend-foundation, Property 1: Retry-After seconds surface on RATE_LIMITED", () => {
  assertProperty(
    fc.property(fc.integer({ min: 0, max: 86_400 }), (seconds) => {
      const result = normalizeHttpError({
        status: 429,
        body: envelope("RATE_LIMITED"),
        retryAfterHeader: String(seconds),
      });
      return (
        result.kind === "rateLimited" && result.retryAfterSeconds === seconds
      );
    }),
  );
});
