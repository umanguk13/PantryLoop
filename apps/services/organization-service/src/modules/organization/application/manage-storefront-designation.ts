/**
 * Storefront designation (FR-024 to FR-027, PRV-003).
 *
 * Designate: location in the caller's tenant (else NOT_FOUND plus a DENIED audit), consent policy
 * version configured (else `POLICY_NOT_CONFIGURED`, OD-11), consent confirmed (else
 * `CONSENT_REQUIRED`). One transaction then writes the GRANTED Consent_Record, the designation,
 * the public storefront address (a copy of the exact address, which the consent covers) and a
 * `storefront.grant` Audit_Event. A rejected request writes nothing.
 *
 * Revoke: one transaction writes the REVOKED Consent_Record under the policy version of the
 * consent being revoked (so revoking never depends on current policy), clears the public address
 * and writes `storefront.revoke`. Revoking a location with no active designation changes nothing.
 *
 * The designation is independent of private-address disclosure consent (FR-027): its purpose is
 * its own, and nothing here reads or writes any other consent purpose.
 */
import { notFound } from "@pantryloop/backend-common";
import type { TenantScope } from "../domain/tenant-scope.ts";
import type { OrganizationPolicyConfig } from "../infrastructure/policy/policy-config.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type {
  AuditWriter as Audit,
  OrganizationUnitOfWork,
  PrismaTransaction,
} from "../infrastructure/prisma/unit-of-work.ts";
import {
  consentRequired,
  policyNotConfigured,
} from "../presentation/errors.ts";

export const STOREFRONT_CONSENT_PURPOSE =
  "STOREFRONT_ADDRESS_PUBLIC_DESIGNATION";

export interface StorefrontCallContext {
  readonly scope: TenantScope;
  readonly correlationId: string;
}

export interface StorefrontDesignationResult {
  readonly locationId: string;
  readonly designated: boolean;
}

export interface ManageStorefrontDesignationDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  readonly policy: () => OrganizationPolicyConfig;
}

export function createManageStorefrontDesignation(
  deps: ManageStorefrontDesignationDeps,
) {
  return {
    async designate(
      ctx: StorefrontCallContext,
      locationId: string,
      input: { readonly consentConfirmed: boolean },
    ): Promise<StorefrontDesignationResult> {
      const policyVersion =
        deps.policy().consentPolicyVersions?.[STOREFRONT_CONSENT_PURPOSE];
      return deps.uow
        .run(async ({ repositories, audit }) => {
          const location = await repositories.locations.getPrivate(
            ctx.scope,
            locationId,
          );
          if (location === null) {
            await recordDenied(audit, ctx);
            // The denial row must commit, so the not-found is returned, not thrown.
            return null;
          }
          if (policyVersion === undefined) throw policyNotConfigured();
          if (!input.consentConfirmed) throw consentRequired();
          const consent = await repositories.consents.record(ctx.scope, {
            purpose: STOREFRONT_CONSENT_PURPOSE,
            policyVersion,
            action: "GRANTED",
          });
          await repositories.locations.activateStorefront(
            ctx.scope,
            locationId,
            consent.id,
            location.exactAddress,
          );
          await audit.record({
            actor: ctx.scope.callerUserId,
            action: "storefront.grant",
            resource: `location:${locationId}`,
            outcome: "SUCCESS",
            correlationId: ctx.correlationId,
            metadata: {
              organizationId: ctx.scope.organizationId,
              locationId,
              policyVersion,
            },
          });
          return { locationId, designated: true };
        })
        .then((result) => {
          if (result === null) throw notFound();
          return result;
        });
    },

    async revoke(
      ctx: StorefrontCallContext,
      locationId: string,
    ): Promise<StorefrontDesignationResult> {
      return deps.uow
        .run(async ({ repositories, audit, tx }) => {
          if (!(await repositories.locations.exists(ctx.scope, locationId))) {
            await recordDenied(audit, ctx);
            return null;
          }
          const client = (tx as PrismaTransaction).client;
          const designation = await client.storefrontDesignation.findUnique({
            where: { locationId },
          });
          if (designation === null || designation.revokedAt !== null) {
            return { locationId, designated: false };
          }
          const granted = await client.consentRecord.findFirst({
            where: {
              id: designation.consentRecordId,
              organizationId: ctx.scope.organizationId,
            },
            select: { policyVersion: true },
          });
          if (granted === null) throw notFound();
          await repositories.consents.record(ctx.scope, {
            purpose: STOREFRONT_CONSENT_PURPOSE,
            policyVersion: granted.policyVersion,
            action: "REVOKED",
          });
          await repositories.locations.revokeStorefront(ctx.scope, locationId);
          await audit.record({
            actor: ctx.scope.callerUserId,
            action: "storefront.revoke",
            resource: `location:${locationId}`,
            outcome: "SUCCESS",
            correlationId: ctx.correlationId,
            metadata: { organizationId: ctx.scope.organizationId, locationId },
          });
          return { locationId, designated: false };
        })
        .then((result) => {
          if (result === null) throw notFound();
          return result;
        });
    },
  };
}

export type ManageStorefrontDesignation = ReturnType<
  typeof createManageStorefrontDesignation
>;

async function recordDenied(
  audit: Audit,
  ctx: StorefrontCallContext,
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
