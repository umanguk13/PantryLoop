/**
 * Update the organization profile (FR-011, FR-012, FR-017, FR-110).
 *
 * One transaction: optimistic version check and bump (VERSION_CONFLICT on a stale
 * `expectedVersion`), profile rows, the `profile.change` Audit_Event (no names) and, when the
 * public display name changed, `OrganizationPublicProfileChanged`. The version is bumped once per
 * request however many fields change. The caller must already be an Admin_Role member of a
 * non-suspended organization (presentation gates).
 */
import { randomUUID } from "node:crypto";
import { notFound } from "@pantryloop/backend-common";
import { buildOrganizationPublicProfileChanged } from "../../../messaging/events.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type {
  OrganizationUnitOfWork,
  PrismaTransaction,
} from "../infrastructure/prisma/unit-of-work.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import { versionConflict } from "../presentation/errors.ts";
import type {
  AdminOrganizationResponse,
  UpdateProfileBody,
} from "../presentation/schemas/organization.schema.ts";
import { loadOrganizationView } from "./read-organization.ts";

export interface UpdateProfileInput {
  readonly scope: TenantScope;
  readonly body: UpdateProfileBody;
  readonly correlationId: string;
}

export interface UpdateProfileDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

export function createUpdateProfile(deps: UpdateProfileDeps) {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;

  return function updateProfile(
    input: UpdateProfileInput,
  ): Promise<AdminOrganizationResponse> {
    const { scope, body, correlationId } = input;
    return deps.uow.run(async ({ repositories, audit, outbox, tx }) => {
      const current =
        await repositories.organizations.getOwnPublicProfile(scope);
      if (current === null) throw notFound();

      const publicChanges = {
        ...(body.displayName !== undefined
          ? { displayName: body.displayName }
          : {}),
        ...(body.publicLabel !== undefined
          ? { publicLabel: body.publicLabel }
          : {}),
        ...(body.description !== undefined
          ? { description: body.description }
          : {}),
      };
      // Always runs: it carries the version check and the single version bump.
      const applied = await repositories.organizations.updatePublicProfile(
        scope,
        body.expectedVersion,
        publicChanges,
      );
      if (!applied) throw versionConflict();

      if (body.legalName !== undefined) {
        await (tx as PrismaTransaction).client.privateProfile.updateMany({
          where: { organizationId: scope.organizationId },
          data: { legalName: body.legalName },
        });
      }

      const newVersion = body.expectedVersion + 1;
      await audit.record({
        actor: scope.callerUserId,
        action: "profile.change",
        resource: `organization:${scope.organizationId}`,
        outcome: "SUCCESS",
        correlationId,
        metadata: {
          organizationId: scope.organizationId,
          aggregateVersion: newVersion,
          profileVersion: newVersion,
        },
      });

      if (
        body.displayName !== undefined &&
        body.displayName !== current.displayName
      ) {
        await outbox.add(
          buildOrganizationPublicProfileChanged(
            {
              eventId: newId(),
              occurredAt: now().toISOString(),
              correlationId,
              causationId: null,
            },
            {
              organizationId: scope.organizationId,
              aggregateVersion: newVersion,
              displayName: body.displayName,
            },
          ),
        );
      }

      return (await loadOrganizationView(
        repositories,
        scope,
      )) as AdminOrganizationResponse;
    });
  };
}

export type UpdateProfile = ReturnType<typeof createUpdateProfile>;
