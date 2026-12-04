import { Ajv2020 } from "ajv/dist/2020.js";
import serviceScopes from "../schemas/service-scopes.json" with { type: "json" };
import serviceTokenSchema from "../schemas/service-token.schema.json" with { type: "json" };

export interface ServiceTokenClaims {
  caller: string;
  audience: string;
  scopes: string[];
  expiresAt: number;
}

export interface ServiceScopeEntry {
  id: string;
  scope: string;
  audiences: string[];
  callers: string[];
  status: string;
}

export interface ServiceScopeCatalog {
  version: number;
  audiences: string[];
  callers: string[];
  scopes: ServiceScopeEntry[];
  gatewayOutbound: {
    method: string;
    path: string;
    audience: string;
    scopes: string[];
  };
}

export const SERVICE_SCOPE_CATALOG: ServiceScopeCatalog =
  serviceScopes as ServiceScopeCatalog;

const ajv = new Ajv2020({ allErrors: true, strict: true });
const checkClaims = ajv.compile<ServiceTokenClaims>(serviceTokenSchema);
const checkHeader = ajv.compile<{ alg: string; kid: string; typ: string }>({
  $schema: serviceTokenSchema.$schema,
  ...serviceTokenSchema.$defs.header,
});

export function isServiceTokenClaims(
  value: unknown,
): value is ServiceTokenClaims {
  return checkClaims(value);
}

export function isServiceTokenHeader(value: unknown): boolean {
  return checkHeader(value);
}

export function isKnownServiceAudience(audience: string): boolean {
  return SERVICE_SCOPE_CATALOG.audiences.includes(audience);
}

/** True when `scope` is catalogued for `audience`, optionally for `caller`. */
export function isCataloguedScope(
  scope: string,
  audience: string,
  caller?: string,
): boolean {
  return SERVICE_SCOPE_CATALOG.scopes.some(
    (s) =>
      s.scope === scope &&
      s.audiences.includes(audience) &&
      (caller === undefined || s.callers.includes(caller)),
  );
}

export { serviceScopes, serviceTokenSchema };
