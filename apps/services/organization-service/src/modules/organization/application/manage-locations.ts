/**
 * Locations (FR-020 to FR-023, PRV-001). The caller's Admin_Role and the tenant scope are
 * established by the middleware chain before these functions run.
 *
 * Create and update write the Private_Location (exact address and coordinates) and the derived
 * Public_Location (approximate coordinates, label) in separate tables inside one transaction with
 * one `location.change` Audit_Event. The audit record carries only the location id (allowlist), so
 * no address or coordinate can enter it. The approximation is the domain's deterministic
 * `approximateCoordinates` (FR-021); the precision comes from policy (OD-10) and has no default.
 * When it is unset every create and update fails with `POLICY_NOT_CONFIGURED` before any write
 * (FR-022, AC-023).
 *
 * Reads return the public shape and the private shape through separate methods. Nothing here
 * returns an object holding both.
 */
import {
  approximateCoordinates,
  InvalidApproximationInputError,
} from "../domain/location-approximation.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { OrganizationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type {
  PrivateLocationRecord,
  PublicLocationRecord,
} from "../infrastructure/prisma/location.repository.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type {
  AuditWriter as Audit,
  OrganizationUnitOfWork,
} from "../infrastructure/prisma/unit-of-work.ts";
import {
  invalidStateTransition,
  policyNotConfigured,
} from "../presentation/errors.ts";

export interface LocationCallContext {
  readonly scope: TenantScope;
  readonly correlationId: string;
}

export interface LocationInput {
  readonly exactAddress: string;
  readonly exactLat: number;
  readonly exactLng: number;
  readonly publicLabel?: string | null | undefined;
}

export type LocationMutation =
  | { readonly kind: "ok"; readonly locationId: string }
  | { readonly kind: "not_found" };

export type PrivateLocationRead =
  | { readonly kind: "ok"; readonly location: PrivateLocationRecord }
  | { readonly kind: "not_found" };

export interface ManageLocationsDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  /** Read at call time. An unset precision fails closed. */
  readonly policy: () => OrganizationPolicyConfig;
}

export function createManageLocations(deps: ManageLocationsDeps) {
  /** FR-021, FR-022: derive the public point or fail closed. */
  function derivePublic(input: LocationInput): {
    approxLat: number;
    approxLng: number;
  } {
    const precision = deps.policy().publicCoordinatePrecisionMeters;
    if (precision === undefined) throw policyNotConfigured();
    try {
      const approx = approximateCoordinates(
        { lat: input.exactLat, lng: input.exactLng },
        precision,
      );
      return { approxLat: approx.lat, approxLng: approx.lng };
    } catch (error) {
      // A configured but unusable precision is a policy problem, never defaulted.
      if (error instanceof InvalidApproximationInputError) {
        throw policyNotConfigured();
      }
      throw error;
    }
  }

  return {
    /** Public shape only (approximate coordinates, label, storefront address when designated). */
    async listPublic(
      ctx: LocationCallContext,
    ): Promise<readonly PublicLocationRecord[]> {
      return deps.uow.run(({ repositories }) =>
        repositories.locations.listPublic(ctx.scope),
      );
    },

    /** Private shape only. Admin_Role is enforced by the router. */
    async getPrivate(
      ctx: LocationCallContext,
      locationId: string,
    ): Promise<PrivateLocationRead> {
      return deps.uow.run(async ({ repositories, audit }) => {
        const location = await repositories.locations.getPrivate(
          ctx.scope,
          locationId,
        );
        if (location === null) {
          await recordDenied(audit, ctx);
          return { kind: "not_found" } as const;
        }
        return { kind: "ok", location } as const;
      });
    },

    async create(
      ctx: LocationCallContext,
      input: LocationInput,
    ): Promise<{ readonly locationId: string }> {
      const approx = derivePublic(input);
      return deps.uow.run(async ({ repositories, audit }) => {
        const locationId = await repositories.locations.create(ctx.scope, {
          exactAddress: input.exactAddress,
          exactLat: input.exactLat,
          exactLng: input.exactLng,
          ...approx,
          publicLabel: input.publicLabel ?? null,
        });
        await recordChange(audit, ctx, locationId);
        return { locationId };
      });
    },

    async update(
      ctx: LocationCallContext,
      locationId: string,
      input: LocationInput,
    ): Promise<LocationMutation> {
      const approx = derivePublic(input);
      return deps.uow.run(async ({ repositories, audit }) => {
        const current = await repositories.locations.getPrivate(
          ctx.scope,
          locationId,
        );
        if (current === null) {
          await recordDenied(audit, ctx);
          return { kind: "not_found" } as const;
        }
        // The public storefront address is a copy made under consent. Changing the address under
        // an active designation would leave a stale public copy or publish an unconsented one.
        if (current.exactAddress !== input.exactAddress) {
          const publicPart = (
            await repositories.locations.listPublic(ctx.scope)
          ).find((p) => p.locationId === locationId);
          if (publicPart?.storefrontAddress != null) {
            throw invalidStateTransition(
              "Revoke the storefront designation before changing the address.",
            );
          }
        }
        const updated = await repositories.locations.update(
          ctx.scope,
          locationId,
          {
            exactAddress: input.exactAddress,
            exactLat: input.exactLat,
            exactLng: input.exactLng,
            ...approx,
            ...(input.publicLabel !== undefined
              ? { publicLabel: input.publicLabel }
              : {}),
          },
        );
        if (!updated) {
          await recordDenied(audit, ctx);
          return { kind: "not_found" } as const;
        }
        await recordChange(audit, ctx, locationId);
        return { kind: "ok", locationId } as const;
      });
    },
  };
}

export type ManageLocations = ReturnType<typeof createManageLocations>;

async function recordChange(
  audit: Audit,
  ctx: LocationCallContext,
  locationId: string,
): Promise<void> {
  await audit.record({
    actor: ctx.scope.callerUserId,
    action: "location.change",
    resource: `location:${locationId}`,
    outcome: "SUCCESS",
    correlationId: ctx.correlationId,
    metadata: { organizationId: ctx.scope.organizationId, locationId },
  });
}

async function recordDenied(
  audit: Audit,
  ctx: LocationCallContext,
): Promise<void> {
  await audit.record({
    actor: ctx.scope.callerUserId,
    action: "access.denied",
    resource: `organization:${ctx.scope.organizationId}`,
    outcome: "DENIED",
    correlationId: ctx.correlationId,
    metadata: {
      organizationId: ctx.scope.organizationId,
      denialReason: "NOT_A_MEMBER",
    },
  });
}
