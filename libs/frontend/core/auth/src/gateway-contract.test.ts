/**
 * Contract conformance of the hand-written auth wire handling against the published gateway
 * description (PL-001 task 46.1). core/auth never imports core/api in production code. This test
 * file may, so the generated types are checked here and by `tsc` (the typecheck target).
 */
import { describe, expect, test } from "vitest";
import type { gateway } from "@pantryloop/frontend/core/api/generated";
import {
  SUCCESS_FIXTURES,
  type MeResponseBody,
} from "@pantryloop/frontend/shared/testing";
import type { LoginCredentials } from "./auth-adapter.ts";
import { AUTH_ENDPOINT_PATHS } from "./auth-transport.ts";
import { parseMeBody } from "./api-auth-context-source.ts";

type Schemas = gateway.components["schemas"];
type Assert<T extends true> = T;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export type LoginCredentialsMatchSignInRequest = Assert<
  Same<LoginCredentials, Schemas["SignInRequest"]>
>;

describe("published gateway contract", () => {
  test("auth endpoint paths are published paths", () => {
    const published: readonly (keyof gateway.paths)[] = [
      "/api/v1/auth/session",
      "/api/v1/auth/refresh",
      "/api/v1/auth/logout",
    ];
    expect(Object.values(AUTH_ENDPOINT_PATHS).sort()).toEqual(
      [...published].sort(),
    );
  });

  test("a published MeResponse parses and keeps memberships and the active organization", () => {
    const body = SUCCESS_FIXTURES.meSingleMembership.response
      .body as MeResponseBody;
    const context = parseMeBody(body);
    expect(context?.userId).toBe(body.userId);
    expect(context?.memberships).toEqual(body.memberships);
    expect(context?.activeOrganizationId).toBe(body.activeOrganizationId);
  });

  test("a platform-admin-only MeResponse parses to an empty membership list", () => {
    const body: Schemas["MeResponse"] = {
      userId: "u1",
      provider: "supabase",
      memberships: [],
      platformRoles: ["PLATFORM_ADMIN"],
      activeOrganizationId: null,
    };
    expect(parseMeBody(body)).toEqual({
      userId: "u1",
      memberships: [],
      platformRoles: ["PLATFORM_ADMIN"],
    });
  });
});
