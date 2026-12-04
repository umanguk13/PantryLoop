/**
 * `AuthTransport`: the small port a `SessionStrategy` uses to reach the Gateway auth endpoints.
 *
 * `core/api` (task 19) will back it with the `API_Client`. Until then tests back it with the mock
 * gateway. The strategy, not the transport, decides the request headers and `credentials` mode, so
 * the credentialed-calls rule (Requirement 18.6) is visible and testable in one file.
 */
import { InjectionToken } from "@angular/core";

/** The only Gateway paths a session strategy calls. Published in apps/api-gateway/openapi.yaml. */
export const AUTH_ENDPOINT_PATHS = {
  session: "/api/v1/auth/session",
  refresh: "/api/v1/auth/refresh",
  logout: "/api/v1/auth/logout",
} as const;

export type AuthEndpointPath =
  (typeof AUTH_ENDPOINT_PATHS)[keyof typeof AUTH_ENDPOINT_PATHS];

export interface AuthTransportRequest {
  readonly method: "POST";
  readonly path: AuthEndpointPath;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown;
  /** `include` sends and accepts the httpOnly refresh cookie. */
  readonly credentials: "include" | "omit";
}

export interface AuthTransportResponse {
  readonly status: number;
  /** Parsed JSON body, or `undefined` when there is none. */
  readonly body?: unknown;
}

export interface AuthTransport {
  /** Resolves for any HTTP status. Rejects only when no response arrived (network, timeout). */
  send(request: AuthTransportRequest): Promise<AuthTransportResponse>;
}

export const AUTH_TRANSPORT = new InjectionToken<AuthTransport>(
  "AUTH_TRANSPORT",
);
