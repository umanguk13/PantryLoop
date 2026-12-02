/**
 * Contract conformance against the published gateway description (PL-001 task 46.1).
 * The generated types come from apps/api-gateway/openapi.yaml. Type checks here are enforced by
 * `tsc` (the typecheck target): a published change that drifts from a hand-written type fails
 * the build. The runtime assertions check the same facts at test time.
 */
import { describe, expect, test } from "vitest";
import type { gateway } from "./generated/index.ts";
import type {
  Membership,
  PlatformRole,
} from "@pantryloop/frontend/shared/models";
import { AUTH_ENDPOINT_PATHS } from "./request-builder.ts";
import type {
  ErrorEnvelopeBody,
  MeResponseBody,
  SessionResponseBody,
} from "@pantryloop/frontend/shared/testing";
import type { WirePage } from "./page-adapter.ts";

type Schemas = gateway.components["schemas"];
type Assert<T extends true> = T;
/** Mutual assignability. `readonly` modifiers are not compared. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export type MembershipMatchesPublished = Assert<
  Same<Membership, Schemas["Membership"]>
>;
export type PlatformRoleMatchesPublished = Assert<
  Same<PlatformRole, Schemas["Membership"]["role"]>
>;
/** Drops `readonly` so a fixture body type can be compared with a generated type. */
type Mut<T> = T extends readonly (infer U)[]
  ? Mut<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: Mut<T[K]> }
    : T;
export type MeFixtureMatchesPublished = Assert<
  Same<Mut<MeResponseBody>, Schemas["MeResponse"]>
>;
export type SessionFixtureMatchesPublished = Assert<
  Same<Mut<SessionResponseBody>, Schemas["SessionResponse"]>
>;
export type ErrorFixtureMatchesPublished = Assert<
  Same<Mut<ErrorEnvelopeBody>, Schemas["ErrorEnvelope"]>
>;
/** A published Page is accepted by WirePage (WirePage is the looser, TEMPORARY envelope). */
export type PublishedPageFitsWirePage = Assert<
  Schemas["Page"] extends WirePage<unknown> ? true : false
>;

const publishedPaths = (path: string): path is keyof gateway.paths =>
  path.startsWith("/api/v1/");

describe("published gateway contract", () => {
  test("every auth endpoint the client calls is a published path", () => {
    const published: readonly (keyof gateway.paths)[] = [
      "/api/v1/auth/session",
      "/api/v1/auth/refresh",
      "/api/v1/auth/logout",
    ];
    expect(AUTH_ENDPOINT_PATHS.map((p) => `/api/v1${p}`).sort()).toEqual(
      [...published].sort(),
    );
    for (const path of published) expect(publishedPaths(path)).toBe(true);
  });
});
