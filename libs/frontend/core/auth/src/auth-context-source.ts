/**
 * `AuthContextSource`: the port the adapter uses to load and change the `/api/v1/me` context.
 *
 * `ApiAuthContextSource` (api-auth-context-source.ts) is the implementation backed by the
 * `API_Client`. `core/api` is reached through injection only, so this library never imports it.
 * The adapter never reads the access token to decide anything; it only passes it to this port.
 */
import { InjectionToken } from "@angular/core";
import type { RequestContext } from "@pantryloop/frontend/shared/models";

/**
 * Stable failure codes of an `AuthContextSource`. Never a server message.
 * - `UNAUTHENTICATED`: the Gateway rejected the access token.
 * - `FORBIDDEN`: the caller may not do this (for example a non-member organization).
 * - `NETWORK_ERROR`: no usable answer (network, timeout, upstream or Gateway unavailable). Transient.
 * - `INVALID_RESPONSE`: the body did not match the `/me` shape.
 * - `UNEXPECTED`: anything else.
 */
export const CONTEXT_FAILURE_CODES = [
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NETWORK_ERROR",
  "INVALID_RESPONSE",
  "UNEXPECTED",
] as const;
export type ContextFailureCode = (typeof CONTEXT_FAILURE_CODES)[number];

/** True when the failure says nothing about the session: the credential must be kept. */
export function isTransientContextFailure(code: string): boolean {
  return code === "NETWORK_ERROR";
}

export type AuthContextResult =
  | { readonly ok: true; readonly context: RequestContext }
  | { readonly ok: false; readonly code: string };

export interface AuthContextSource {
  /** `GET /api/v1/me`. */
  load(accessToken: string): Promise<AuthContextResult>;
  /** `POST /api/v1/me/active-organization`. Returns the updated context. */
  switchOrganization(
    accessToken: string,
    organizationId: string,
  ): Promise<AuthContextResult>;
}

export const AUTH_CONTEXT_SOURCE = new InjectionToken<AuthContextSource>(
  "AUTH_CONTEXT_SOURCE",
);
