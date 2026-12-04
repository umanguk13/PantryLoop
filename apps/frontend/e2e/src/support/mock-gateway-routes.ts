// Shared E2E fixtures (PL-001 task 42.1): serve config.json and route same-origin `/api/**`
// requests to the Test_Kit mock gateway through Playwright network interception.
import { randomBytes } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
// eslint-disable-next-line @nx/enforce-module-boundaries -- Playwright loads the Test_Kit source directly by path
import type { FixtureResponse } from "../../../../../libs/frontend/shared/testing/src/contract-fixtures.ts";
// eslint-disable-next-line @nx/enforce-module-boundaries -- Playwright loads the Test_Kit source directly by path
import {
  createMockGateway,
  type MockGateway,
} from "../../../../../libs/frontend/shared/testing/src/mock-gateway.ts";

const generatedToken = (kind: string): string =>
  `e2e-${kind}.${randomBytes(24).toString("hex")}`;

/** Replaces the Test_Kit's fixed token literals on session and refresh replies with tokens
 * generated here, so no E2E run depends on a hard-coded credential. */
function withGeneratedTokens(
  path: string,
  response: FixtureResponse,
  issued: string[],
): FixtureResponse {
  if (response.status !== 200) return response;
  if (path !== "/api/v1/auth/session" && path !== "/api/v1/auth/refresh")
    return response;
  const body = { ...(response.body as Record<string, unknown>) };
  for (const [field, kind] of [
    ["accessToken", "access"],
    ["refreshToken", "refresh"],
  ] as const) {
    if (typeof body[field] !== "string") continue;
    const token = generatedToken(kind);
    body[field] = token;
    issued.push(token);
  }
  return { ...response, body };
}

export const E2E_PORT = Number(process.env["PL_E2E_PORT"] ?? 4300);
export const E2E_ORIGIN = `http://127.0.0.1:${E2E_PORT}`;

/** Runtime config for the production build. The API base URL is the web origin, so the service
 * worker sees API requests exactly as in production. */
export const E2E_CONFIG = {
  apiBaseUrl: E2E_ORIGIN,
  environmentName: "development",
  defaultLocale: "en",
  enabledLocales: ["en", "gu", "hi"],
  defaultTimeZone: "Asia/Kolkata",
  featureFlags: {},
};

export interface InstalledGateway {
  readonly gateway: MockGateway;
  /** Access and refresh tokens issued so far. Random per test run, never a fixed literal. */
  readonly issuedTokens: readonly string[];
  /** Called with each request before it reaches the mock, e.g. to queue a failure. */
  onRequest(hook: (path: string, gateway: MockGateway) => void): void;
  /**
   * Test-only: replaces the mock's response for a path (e.g. a short-lived access token). Return
   * `undefined` to keep the mock's response. Lives in the E2E support code, never in the app.
   */
  onResponse(
    hook: (
      path: string,
      response: FixtureResponse,
    ) => FixtureResponse | undefined,
  ): void;
}

/**
 * Installs `config.json` and `/api/**` routes on the context. `context.route` also sees requests
 * made by the service worker. Pass `config` to override the served runtime config.
 */
export async function installMockGateway(
  context: BrowserContext,
  config: unknown = E2E_CONFIG,
): Promise<InstalledGateway> {
  const gateway = createMockGateway();
  const issuedTokens: string[] = [];
  const hooks: ((path: string, gateway: MockGateway) => void)[] = [];
  const responseHooks: ((
    path: string,
    response: FixtureResponse,
  ) => FixtureResponse | undefined)[] = [];

  await context.route("**/config.json", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(config),
    }),
  );
  await context.route(`${E2E_ORIGIN}/api/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    for (const hook of hooks) hook(url.pathname, gateway);
    let response = gateway.handle({
      method: request.method(),
      path: url.pathname,
      headers: request.headers(),
      body: request.postData() === null ? undefined : request.postDataJSON(),
    });
    response = withGeneratedTokens(url.pathname, response, issuedTokens);
    for (const hook of responseHooks) {
      response = hook(url.pathname, response) ?? response;
    }
    await route.fulfill({
      status: response.status,
      headers: { ...response.headers },
      contentType: "application/json",
      body: JSON.stringify(response.body),
    });
  });

  return {
    gateway,
    issuedTokens,
    onRequest: (hook) => void hooks.push(hook),
    onResponse: (hook) => void responseHooks.push(hook),
  };
}
