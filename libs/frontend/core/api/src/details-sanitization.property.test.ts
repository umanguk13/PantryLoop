// Feature: pl-001-frontend-foundation, Property 3: Unsafe error details never survive normalization
// **Validates: Requirements 19.5**
import { assertProperty, fc } from "@pantryloop/frontend-test-tools/property";
import { expect, test } from "vitest";
import { normalizeHttpError } from "./error-normalizer.ts";

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Independent oracle for "safe": string, boolean, finite number or array of strings.
const isSafe = (value: unknown): boolean =>
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value)) ||
  (Array.isArray(value) && value.every((entry) => typeof entry === "string"));

const expectedDetails = (
  details: unknown,
): Record<string, unknown> | undefined => {
  if (!isPlainRecord(details)) return undefined;
  const kept = Object.entries(details).filter(([, value]) => isSafe(value));
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
};

const expectedIssues = (
  details: unknown,
): { path: string; message: string }[] | undefined => {
  if (!isPlainRecord(details)) return undefined;
  const raw = details["issues"];
  if (!Array.isArray(raw)) return undefined;
  const kept = (raw as unknown[]).flatMap((entry) =>
    isPlainRecord(entry) &&
    typeof entry["path"] === "string" &&
    typeof entry["message"] === "string"
      ? [{ path: entry["path"], message: entry["message"] }]
      : [],
  );
  return kept.length === 0 ? undefined : kept;
};

// Arbitrary shapes: nested objects, arrays of objects, mixed arrays, function-like strings, nulls.
const anyValue = fc.anything({
  key: fc.oneof(
    fc.string(),
    fc.constantFrom("issues", "path", "message", "__proto__", "constructor"),
  ),
  values: [
    fc.string(),
    fc.integer(),
    fc.double({ noNaN: false }),
    fc.boolean(),
    fc.constant(null),
    fc.constant(undefined),
    fc.constantFrom("() => 1", "function () {}"),
    fc.array(fc.string()),
    fc.array(fc.oneof(fc.string(), fc.integer(), fc.object())),
  ],
  maxDepth: 3,
  withNullPrototype: true,
});

const issueLike = fc.oneof(
  fc.record({ path: fc.string(), message: fc.string() }),
  fc.record({ path: fc.string(), message: fc.string(), extra: fc.object() }),
  fc.record({ path: fc.integer(), message: fc.string() }),
  fc.record({ path: fc.string() }),
  fc.string(),
  fc.constant(null),
  fc.array(fc.string()),
);

const detailsArb = fc.oneof(
  anyValue,
  fc.dictionary(fc.string(), anyValue),
  fc.record(
    { issues: fc.oneof(fc.array(issueLike), anyValue) },
    { requiredKeys: ["issues"] },
  ),
  fc.record({ issues: fc.array(issueLike), other: anyValue }),
);

const codeArb = fc.constantFrom(
  "VALIDATION_FAILED",
  "FORBIDDEN",
  "RATE_LIMITED",
  "BAD_REQUEST",
  "INTERNAL_ERROR",
  "SOMETHING_NEW",
);

test("Feature: pl-001-frontend-foundation, Property 3: unsafe error details never survive normalization", () => {
  assertProperty(
    fc.property(codeArb, detailsArb, (code, details) => {
      const error = normalizeHttpError({
        status: 400,
        body: { error: { code, message: "m", details } },
      });

      expect(error.details).toEqual(expectedDetails(details));
      for (const value of Object.values(error.details ?? {}))
        expect(isSafe(value)).toBe(true);

      if (code === "VALIDATION_FAILED") {
        expect(error.issues).toEqual(expectedIssues(details));
        for (const issue of error.issues ?? [])
          expect(Object.keys(issue).sort()).toEqual(["message", "path"]);
      } else {
        expect(error.issues).toBeUndefined();
      }
      expect(Object.getPrototypeOf(error.details ?? {})).toBe(Object.prototype);
    }),
    { numRuns: 200 },
  );
});
