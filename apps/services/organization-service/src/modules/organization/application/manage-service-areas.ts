/**
 * Service areas (FR-030 to FR-033).
 *
 * Every write runs in one transaction: type check, policy check, geometry validation, the change,
 * the Organization version increment, the Audit_Event and the `OrganizationServiceAreaChanged`
 * Outbox event carrying the full set of active areas after the change.
 *
 * Order of checks: organization type (FR-031, 422), policy limits (FR-033, 503, no default is ever
 * assumed), geometry (FR-032, 400), then the per-organization count.
 *
 * Remove is a soft deactivation (the row stays for history). Update replaces the geometry: the old
 * row is deactivated and a new row with a new id becomes active, so a geometry never changes under
 * a stable id (consumers that cached an id see it leave the active set and a new id arrive).
 * Unset limits fail every write, including remove, as FR-033 says "writes".
 */
import { randomUUID } from "node:crypto";
import { badRequest, notFound } from "@pantryloop/backend-common";
import { buildOrganizationServiceAreaChanged } from "../../../messaging/events.ts";
import {
  validateServiceArea,
  validateServiceAreaCount,
  type ServiceAreaGeometry,
  type ServiceAreaLimits,
} from "../domain/service-area.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { OrganizationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { ServiceAreaRecord } from "../infrastructure/prisma/service-area.repository.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type {
  OrganizationUnitOfWork,
  UnitOfWorkContext,
} from "../infrastructure/prisma/unit-of-work.ts";
import {
  organizationTypeNotAllowed,
  policyNotConfigured,
  versionConflict,
} from "../presentation/errors.ts";

export interface ManageServiceAreasDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  /** Read at call time so a policy change needs no restart. Unset fields fail closed. */
  readonly policy: () => OrganizationPolicyConfig;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

export interface ServiceAreaWriteInput {
  readonly scope: TenantScope;
  readonly geometry: ServiceAreaGeometry;
  readonly correlationId: string;
}

export interface ServiceAreaUpdateInput extends ServiceAreaWriteInput {
  readonly serviceAreaId: string;
}

export interface ServiceAreaRemoveInput {
  readonly scope: TenantScope;
  readonly serviceAreaId: string;
  readonly correlationId: string;
}

export interface ServiceAreaChangeResult {
  /** Id of the area created by create/update. Absent for remove. */
  readonly serviceAreaId?: string;
  readonly aggregateVersion: number;
  readonly activeServiceAreaIds: readonly string[];
}

/** FR-033: all three limits must be set. Returns null when any is missing. */
export function limitsFromPolicy(
  policy: OrganizationPolicyConfig,
): ServiceAreaLimits | null {
  const {
    serviceAreaMaxRadiusMeters: maxRadiusMeters,
    serviceAreaMaxVertices: maxVertices,
    serviceAreaMaxPerOrganization: maxAreasPerOrganization,
  } = policy;
  if (
    maxRadiusMeters === undefined ||
    maxVertices === undefined ||
    maxAreasPerOrganization === undefined
  ) {
    return null;
  }
  return { maxRadiusMeters, maxVertices, maxAreasPerOrganization };
}

function invalidGeometry(violation: string): Error {
  return badRequest("The request body is not valid.", {
    issues: [{ field: "geometry", code: violation }],
  });
}

export function createManageServiceAreas(deps: ManageServiceAreasDeps) {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;

  /** Shared preconditions inside the transaction. Returns the current organization version. */
  async function begin(
    repositories: OrganizationRepositories,
    scope: TenantScope,
  ): Promise<{ version: number; limits: ServiceAreaLimits }> {
    const org = await repositories.organizations.findById(scope);
    if (org === null) throw notFound();
    if (org.organizationType === "DONOR") throw organizationTypeNotAllowed();
    const limits = limitsFromPolicy(deps.policy());
    if (limits === null) throw policyNotConfigured();
    return { version: org.aggregateVersion, limits };
  }

  async function finish(
    context: UnitOfWorkContext<OrganizationRepositories>,
    scope: TenantScope,
    version: number,
    changeKind: "CREATED" | "UPDATED" | "REMOVED",
    serviceAreaId: string | undefined,
    correlationId: string,
  ): Promise<ServiceAreaChangeResult> {
    const { repositories, audit, outbox } = context;
    const bumped = await repositories.organizations.updatePublicProfile(
      scope,
      version,
      {},
    );
    if (!bumped) throw versionConflict();
    const aggregateVersion = version + 1;
    const active = (await repositories.serviceAreas.list(scope))
      .filter((area) => area.active)
      .map((area) => area.id);
    await audit.record({
      actor: scope.callerUserId,
      action: "service_area.change",
      resource: `organization:${scope.organizationId}`,
      outcome: "SUCCESS",
      correlationId,
      metadata: {
        organizationId: scope.organizationId,
        aggregateVersion,
        changeKind,
        ...(serviceAreaId === undefined ? {} : { serviceAreaId }),
      },
    });
    await outbox.add(
      buildOrganizationServiceAreaChanged(
        {
          eventId: newId(),
          occurredAt: now().toISOString(),
          correlationId,
          causationId: null,
        },
        {
          organizationId: scope.organizationId,
          aggregateVersion,
          activeServiceAreaIds: active,
        },
      ),
    );
    return {
      ...(serviceAreaId === undefined || changeKind === "REMOVED"
        ? {}
        : { serviceAreaId }),
      aggregateVersion,
      activeServiceAreaIds: active,
    };
  }

  function checkGeometry(
    geometry: ServiceAreaGeometry,
    limits: ServiceAreaLimits,
  ): void {
    const result = validateServiceArea(geometry, limits);
    if (!result.valid) throw invalidGeometry(result.violation);
  }

  async function create(
    input: ServiceAreaWriteInput,
  ): Promise<ServiceAreaChangeResult> {
    const { scope } = input;
    return deps.uow.run(async (context) => {
      const { version, limits } = await begin(context.repositories, scope);
      checkGeometry(input.geometry, limits);
      const count = await context.repositories.serviceAreas.countActive(scope);
      const counted = validateServiceAreaCount(count, limits);
      if (!counted.valid) throw invalidGeometry(counted.violation);
      const id = await context.repositories.serviceAreas.create(
        scope,
        input.geometry,
      );
      return finish(
        context,
        scope,
        version,
        "CREATED",
        id,
        input.correlationId,
      );
    });
  }

  async function update(
    input: ServiceAreaUpdateInput,
  ): Promise<ServiceAreaChangeResult> {
    const { scope } = input;
    return deps.uow.run(async (context) => {
      const { version, limits } = await begin(context.repositories, scope);
      const existing = await context.repositories.serviceAreas.findById(
        scope,
        input.serviceAreaId,
      );
      if (existing === null || !existing.active) throw notFound();
      checkGeometry(input.geometry, limits);
      // The replacement takes the place of the old area, so count as if it were already removed.
      const count = await context.repositories.serviceAreas.countActive(scope);
      const counted = validateServiceAreaCount(count - 1, limits);
      if (!counted.valid) throw invalidGeometry(counted.violation);
      await context.repositories.serviceAreas.deactivate(
        scope,
        input.serviceAreaId,
      );
      const id = await context.repositories.serviceAreas.create(
        scope,
        input.geometry,
      );
      return finish(
        context,
        scope,
        version,
        "UPDATED",
        id,
        input.correlationId,
      );
    });
  }

  async function remove(
    input: ServiceAreaRemoveInput,
  ): Promise<ServiceAreaChangeResult> {
    const { scope } = input;
    return deps.uow.run(async (context) => {
      const { version } = await begin(context.repositories, scope);
      const removed = await context.repositories.serviceAreas.deactivate(
        scope,
        input.serviceAreaId,
      );
      if (!removed) throw notFound();
      return finish(
        context,
        scope,
        version,
        "REMOVED",
        input.serviceAreaId,
        input.correlationId,
      );
    });
  }

  /** Active areas of the caller's organization. Not gated by policy. */
  async function list(
    scope: TenantScope,
  ): Promise<readonly ServiceAreaRecord[]> {
    return deps.uow.run(async ({ repositories }) =>
      (await repositories.serviceAreas.list(scope)).filter(
        (area) => area.active,
      ),
    );
  }

  return { create, update, remove, list };
}

export type ManageServiceAreas = ReturnType<typeof createManageServiceAreas>;
