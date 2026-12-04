/**
 * Ports the API_Client reads per request (Requirement 18). `core/api` never imports `core/auth`:
 * the app provides these tokens, and `AuthAdapter` satisfies `AccessTokenSource` structurally
 * (its `getAccessToken(): Promise<string | null>` already matches).
 */
import { InjectionToken } from "@angular/core";
import type { RuntimeConfig } from "@pantryloop/frontend/shared/models";

/** Value sent in `X-Client-Platform` on the auth endpoints (Requirement 18.5). */
export type ClientPlatform = "web" | "capacitor" | "electron";

/** Supplies the current access token, or no token when there is no session. */
export interface AccessTokenSource {
  getAccessToken():
    string | null | undefined | Promise<string | null | undefined>;
}

/** Session and locale facts that change between requests. Read on every request, never cached. */
export interface ApiRequestContext {
  /** The active organization identifier from the `/me` context, or none. */
  getActiveOrganizationId(): string | null | undefined;
  /** The active Supported_Locale (`en`, `gu`, `hi`, optionally with region). */
  getLocale(): string;
}

/**
 * Request class (Requirement 20.1). Selects the default timeout. When a spec names none it is
 * derived from the method: `GET` and `HEAD` are `read`, every other method is `write`.
 */
export type RequestClass = "read" | "write" | "upload";

/**
 * The runtime-config values the client needs. The two optional fields are request-control
 * settings (Requirements 20.1, 20.7). They are not yet in `RuntimeConfig` or its schema, so
 * until they are added there the defaults in `request-control.ts` (proposals) apply.
 */
export type ApiRuntimeSettings = Pick<RuntimeConfig, "apiBaseUrl"> & {
  readonly requestTimeoutsMs?: Readonly<Partial<Record<RequestClass, number>>>;
  readonly maxConcurrentRequestsPerHost?: number;
};

export const API_ACCESS_TOKEN_SOURCE = new InjectionToken<AccessTokenSource>(
  "API_ACCESS_TOKEN_SOURCE",
);
export const API_REQUEST_CONTEXT = new InjectionToken<ApiRequestContext>(
  "API_REQUEST_CONTEXT",
);
export const API_RUNTIME_CONFIG = new InjectionToken<ApiRuntimeSettings>(
  "API_RUNTIME_CONFIG",
);
export const API_CLIENT_PLATFORM = new InjectionToken<ClientPlatform>(
  "API_CLIENT_PLATFORM",
);
