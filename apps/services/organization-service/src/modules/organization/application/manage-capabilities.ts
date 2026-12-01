/**
 * NGO capabilities (FR-034 to FR-037).
 *
 * A replace runs in one transaction: type check (FR-035, 422), catalog check (FR-036, 400),
 * `expectedVersion` check against the latest Capability_Set version (409), append of the new
 * immutable version (FR-037 keeps every prior one), Organization version increment, Audit_Event and
 * the `NgoCapabilitiesChanged` Outbox event.
 *
 * `expectedVersion` is the capability version the caller last read; 0 means "no set yet". Version
 * numbers start at 1, so a first write sends 0.
 */
import { randomUUID } from "node:crypto";
import { badRequest, notFound } from "@pantryloop/backend-common";
import { buildNgoCapabilitiesChanged } from "../../../messaging/events.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { CapabilityCatalog } from "../infrastructure/policy/capability-catalog.ts";
import type { CapabilityVersionRecord } from "../infrastructure/prisma/capability.repository.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { OrganizationUnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import {
  organizationTypeNotAllowed,
  versionConflict,
} from "../presentation/errors.ts";

export interface ManageCapabilitiesDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  readonly catalog: CapabilityCatalog;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

export interface ReplaceCapabilitiesInput {
  readonly scope: TenantScope;
  readonly codes: readonly string[];
  readonly expectedVersion: number;
  readonly correlationId: string;
}

export interface ReplaceCapabilitiesResult {
  readonly capabilityVersion: number;
  readonly aggregateVersion: number;
  readonly codes: readonly string[];
}

export function createManageCapabilities(deps: ManageCapabilitiesDeps) {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;

  async function requireNgo(
    repositories: OrganizationRepositories,
    scope: TenantScope,
  ): Promise<{ version: number }> {
    const org = await repositories.organizations.findById(scope);
    if (org === null) throw notFound();
    if (org.organizationType !== "NGO") throw organizationTypeNotAllowed();
    return { version: org.aggregateVersion };
  }

  async function replace(
    input: ReplaceCapabilitiesInput,
  ): Promise<ReplaceCapabilitiesResult> {
    const { scope } = input;
    return deps.uow.run(async ({ repositories, audit, outbox }) => {
      const { version } = await requireNgo(repositories, scope);
      const checked = deps.catalog.validate(input.codes);
      if (!checked.valid) {
        throw badRequest("The request body is not valid.", {
          issues: [{ field: "codes", code: checked.violation }],
        });
      }
      const latest = await repositories.capabilities.getLatest(scope);
      if ((latest?.version ?? 0) !== input.expectedVersion) {
        throw versionConflict();
      }
      const bumped = await repositories.organizations.updatePublicProfile(
        scope,
        version,
        {},
      );
      if (!bumped) throw versionConflict();
      const aggregateVersion = version + 1;
      const stored = await repositories.capabilities.appendVersion(
        scope,
        input.codes,
      );
      await audit.record({
        actor: scope.callerUserId,
        action: "capability.change",
        resource: `organization:${scope.organizationId}`,
        outcome: "SUCCESS",
        correlationId: input.correlationId,
        metadata: {
          organizationId: scope.organizationId,
          aggregateVersion,
          capabilityVersion: stored.version,
        },
      });
      await outbox.add(
        buildNgoCapabilitiesChanged(
          {
            eventId: newId(),
            occurredAt: now().toISOString(),
            correlationId: input.correlationId,
            causationId: null,
          },
          {
            organizationId: scope.organizationId,
            aggregateVersion,
            capabilityVersion: stored.version,
            codes: stored.codes,
          },
        ),
      );
      return {
        capabilityVersion: stored.version,
        aggregateVersion,
        codes: stored.codes,
      };
    });
  }

  /** Current set, or null when none was ever stored. NGO only. */
  async function getCurrent(
    scope: TenantScope,
  ): Promise<CapabilityVersionRecord | null> {
    return deps.uow.run(async ({ repositories }) => {
      await requireNgo(repositories, scope);
      return repositories.capabilities.getLatest(scope);
    });
  }

  /** All versions, oldest first (FR-037). NGO only. */
  async function listVersions(
    scope: TenantScope,
  ): Promise<readonly CapabilityVersionRecord[]> {
    return deps.uow.run(async ({ repositories }) => {
      await requireNgo(repositories, scope);
      return repositories.capabilities.listVersions(scope);
    });
  }

  return { replace, getCurrent, listVersions };
}

export type ManageCapabilities = ReturnType<typeof createManageCapabilities>;
