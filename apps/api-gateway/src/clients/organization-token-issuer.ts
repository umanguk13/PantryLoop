import type { ServiceIdentitySigner } from "@pantryloop/backend-common";
import {
  isCataloguedScope,
  SERVICE_SCOPE_CATALOG,
} from "@pantryloop/contracts";

/**
 * The only service token the Gateway may sign (R57, A1.D6): caller `api-gateway`, audience
 * `organization-service`, the single scope `organization:read-membership`, used for
 * `GET /internal/v1/users/{userId}/membership-snapshot`.
 */
export const GATEWAY_SERVICE_CALLER = "api-gateway";
export const ORGANIZATION_AUDIENCE = "organization-service";
export const MEMBERSHIP_SCOPE = "organization:read-membership";

/** Raised at startup (construction or wiring), never per request. */
export class GatewayTokenPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayTokenPolicyError";
  }
}

export interface GatewayTokenRequest {
  readonly audience: string;
  readonly scopes: readonly string[];
}

/** The one request the Gateway makes. */
export const MEMBERSHIP_TOKEN_REQUEST: GatewayTokenRequest = Object.freeze({
  audience: ORGANIZATION_AUDIENCE,
  scopes: Object.freeze([MEMBERSHIP_SCOPE]),
});

/** Throws GatewayTokenPolicyError unless the request is exactly the R57 pair. */
export function assertAllowedGatewayTokenRequest(
  request: GatewayTokenRequest,
): void {
  if (
    request.audience !== ORGANIZATION_AUDIENCE ||
    request.scopes.length !== 1 ||
    request.scopes[0] !== MEMBERSHIP_SCOPE
  ) {
    throw new GatewayTokenPolicyError(
      "The Gateway may only sign audience organization-service with scope organization:read-membership.",
    );
  }
}

export interface OrganizationTokenIssuerOptions {
  readonly signer: Pick<ServiceIdentitySigner, "sign">;
  /** Value of INTERNAL_TOKEN_TTL_SECONDS. */
  readonly ttlSeconds: number;
  /** Optional narrowing request, validated at construction. Defaults to the R57 pair. */
  readonly request?: GatewayTokenRequest;
}

/**
 * Signs the Gateway's single outbound service token. The caller, audience, scope and TTL are
 * fixed at construction and validated against the `libs/contracts` catalog. Nothing here takes
 * a per-call audience or scope, so no other code path can mint a different token.
 */
export class OrganizationTokenIssuer {
  readonly #signer: Pick<ServiceIdentitySigner, "sign">;
  readonly #ttlSeconds: number;

  constructor(options: OrganizationTokenIssuerOptions) {
    const request = options.request ?? MEMBERSHIP_TOKEN_REQUEST;
    assertAllowedGatewayTokenRequest(request);
    const outbound = SERVICE_SCOPE_CATALOG.gatewayOutbound;
    if (
      outbound.audience !== ORGANIZATION_AUDIENCE ||
      outbound.scopes.length !== 1 ||
      outbound.scopes[0] !== MEMBERSHIP_SCOPE ||
      !isCataloguedScope(
        MEMBERSHIP_SCOPE,
        ORGANIZATION_AUDIENCE,
        GATEWAY_SERVICE_CALLER,
      )
    ) {
      throw new GatewayTokenPolicyError(
        "The Gateway outbound token does not match the libs/contracts scope catalog.",
      );
    }
    if (
      !Number.isInteger(options.ttlSeconds) ||
      options.ttlSeconds <= 0 ||
      options.ttlSeconds > 3600
    ) {
      throw new GatewayTokenPolicyError(
        "INTERNAL_TOKEN_TTL_SECONDS must be an integer from 1 to 3600.",
      );
    }
    this.#signer = options.signer;
    this.#ttlSeconds = options.ttlSeconds;
  }

  /** Signs a fresh token for the membership snapshot call. Takes no arguments by design. */
  issue(): Promise<string> {
    return this.#signer.sign(
      {
        caller: GATEWAY_SERVICE_CALLER,
        audience: ORGANIZATION_AUDIENCE,
        scopes: [MEMBERSHIP_SCOPE],
      },
      this.#ttlSeconds,
    );
  }
}
