/**
 * Organization reads (FR-013, FR-014, FR-066, PRV-001, PRV-007).
 *
 * Three separate response shapes, built field by field so a private column cannot leak into a
 * wider shape: public (any authenticated user, VERIFIED organizations only), member (public fields
 * plus status, version and role) and admin (member plus the legal name).
 */
import { notFound } from "@pantryloop/backend-common";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { OrganizationUnitOfWork } from "../infrastructure/prisma/unit-of-work.ts";
import { isAdminRole } from "../domain/role-compatibility.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type {
  AdminOrganizationResponse,
  MemberOrganizationResponse,
  OrganizationListItem,
  PublicProfileResponse,
} from "../presentation/schemas/organization.schema.ts";

export interface ReadOrganizationDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Builds the member or admin shape for the caller's own organization. Shared with the update use case. */
export async function loadOrganizationView(
  repositories: OrganizationRepositories,
  scope: TenantScope,
): Promise<MemberOrganizationResponse | AdminOrganizationResponse> {
  const org = await repositories.organizations.findById(scope);
  const profile = await repositories.organizations.getOwnPublicProfile(scope);
  if (org === null || profile === null) throw notFound();
  const member: MemberOrganizationResponse = {
    id: org.id,
    organizationType: org.organizationType,
    displayName: profile.displayName,
    publicLabel: profile.publicLabel,
    description: profile.description,
    status: org.status,
    aggregateVersion: org.aggregateVersion,
    callerRole: scope.callerRole,
  };
  if (!isAdminRole(scope.callerRole)) return member;
  const priv = await repositories.organizations.getPrivateProfile(scope);
  if (priv === null) throw notFound();
  return { ...member, legalName: priv.legalName };
}

export function createReadOrganization(deps: ReadOrganizationDeps) {
  return {
    /** `GET /api/v1/organizations/{id}`: the caller's scope was resolved from their own membership. */
    readForMember(
      scope: TenantScope,
    ): Promise<MemberOrganizationResponse | AdminOrganizationResponse> {
      return deps.uow.run(({ repositories }) =>
        loadOrganizationView(repositories, scope),
      );
    },

    /** `GET /api/v1/organizations/{id}/public-profile`: VERIFIED organizations only, else NOT_FOUND. */
    readPublic(organizationId: string): Promise<PublicProfileResponse> {
      if (!UUID.test(organizationId)) throw notFound();
      return deps.uow.run(async ({ repositories }) => {
        const profile =
          await repositories.organizations.getPublicProfileForPublic(
            organizationId.toLowerCase(),
          );
        if (profile === null) throw notFound();
        return {
          id: profile.organizationId,
          organizationType: profile.organizationType,
          displayName: profile.displayName,
          publicLabel: profile.publicLabel,
          description: profile.description,
        };
      });
    },

    /** `GET /api/v1/organizations`: only organizations where the caller has an ACTIVE membership (FR-066). */
    listForCaller(userId: string): Promise<OrganizationListItem[]> {
      return deps.uow.run(async ({ repositories }) => {
        const memberships =
          await repositories.memberships.listActiveForCallerForInternal(userId);
        const names =
          await repositories.organizations.findDisplayNamesForInternal(
            memberships.map((m) => m.organizationId),
          );
        return memberships.map((m) => ({
          id: m.organizationId,
          organizationType: m.organizationType,
          status: m.organizationStatus,
          role: m.role,
          displayName: names.get(m.organizationId) ?? null,
        }));
      });
    },
  };
}

export type ReadOrganization = ReturnType<typeof createReadOrganization>;
