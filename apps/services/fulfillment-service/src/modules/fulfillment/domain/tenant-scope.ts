export type FulfillmentPartyRole =
  "RECIPIENT_NGO" | "DONOR" | "DELIVERY_PARTNER" | "PLATFORM_ADMIN";

const scopeBrand: unique symbol = Symbol("FulfillmentTenantScope");

export interface FulfillmentTenantScopeInput {
  readonly fulfillmentId: string;
  readonly callerUserId: string;
  readonly partyRole: FulfillmentPartyRole;
  readonly organizationId: string;
}

export interface FulfillmentTenantScope extends FulfillmentTenantScopeInput {
  readonly [scopeBrand]: true;
}

/** Call only after live membership and party resolution, never from request data. */
export function createFulfillmentTenantScope(
  input: FulfillmentTenantScopeInput,
): FulfillmentTenantScope {
  return Object.freeze({ ...input, [scopeBrand]: true as const });
}
