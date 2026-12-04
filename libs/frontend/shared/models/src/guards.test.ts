import { describe, expect, test } from "vitest";
import {
  API_ERROR_KINDS,
  AUTH_STATES,
  PLATFORM_ROLES,
  createPage,
  isApiError,
  isApiErrorKind,
  isAuthState,
  isPlatformRole,
} from "./guards.ts";

const validError = {
  kind: "forbidden",
  code: "FORBIDDEN",
  retryable: false,
  i18nKey: "errors.forbidden",
};

describe("isPlatformRole / isAuthState / isApiErrorKind", () => {
  test("accept every known value", () => {
    expect(PLATFORM_ROLES.every(isPlatformRole)).toBe(true);
    expect(AUTH_STATES.every(isAuthState)).toBe(true);
    expect(API_ERROR_KINDS.every(isApiErrorKind)).toBe(true);
  });

  test("reject unknown and non-string values", () => {
    for (const bad of ["admin", "", "ngo_admin", 1, null, undefined, {}]) {
      expect(isPlatformRole(bad)).toBe(false);
      expect(isAuthState(bad)).toBe(false);
      expect(isApiErrorKind(bad)).toBe(false);
    }
  });
});

describe("isApiError", () => {
  test("accepts a minimal and a full error", () => {
    expect(isApiError(validError)).toBe(true);
    expect(
      isApiError({
        ...validError,
        status: 403,
        correlationId: "c1",
        retryAfterSeconds: 5,
        issues: [{ path: "a.b", message: "bad" }],
      }),
    ).toBe(true);
  });

  test("rejects non-objects and missing or mistyped fields", () => {
    expect(isApiError(null)).toBe(false);
    expect(isApiError("x")).toBe(false);
    expect(isApiError({ ...validError, kind: "nope" })).toBe(false);
    expect(isApiError({ ...validError, code: 1 })).toBe(false);
    expect(isApiError({ ...validError, retryable: "no" })).toBe(false);
    expect(isApiError({ ...validError, i18nKey: undefined })).toBe(false);
    expect(isApiError({ ...validError, status: "403" })).toBe(false);
    expect(isApiError({ ...validError, issues: [{ path: "a" }] })).toBe(false);
    expect(isApiError({ ...validError, issues: "x" })).toBe(false);
  });
});

describe("createPage", () => {
  test("hasNext is true only for a non-empty cursor", () => {
    expect(createPage([1, 2], "abc")).toEqual({
      items: [1, 2],
      nextCursor: "abc",
      hasNext: true,
    });
    expect(createPage([1])).toEqual({ items: [1], hasNext: false });
    expect(createPage([1], null)).toEqual({ items: [1], hasNext: false });
    expect(createPage([], "")).toEqual({ items: [], hasNext: false });
  });
});
