/**
 * Private contacts (FR-015, FR-016, PRV-001). The caller's Admin_Role and the tenant scope are
 * established by the middleware chain before these functions run.
 *
 * Create, update and delete each run in one transaction: the contact change, the Organization
 * aggregate version increment and the Audit_Event commit or roll back together. The audit record
 * carries only the organization id and the new version (the `private_contact.change` allowlist), so
 * no phone number, email address or contact name can enter it. A contact id that is not in the
 * caller's tenant yields `NOT_FOUND` plus a `DENIED` audit event (FR-111).
 */
import type {
  AuditWriter as Audit,
  OrganizationUnitOfWork,
  PrismaTransaction,
} from "../infrastructure/prisma/unit-of-work.ts";
import type { ContactRecord } from "../infrastructure/prisma/contact.repository.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type { TenantScope } from "../domain/tenant-scope.ts";

export interface ContactChanges {
  readonly name?: string | undefined;
  readonly phone?: string | null | undefined;
  readonly email?: string | null | undefined;
}

export interface ContactCallContext {
  readonly scope: TenantScope;
  readonly correlationId: string;
}

export type ContactMutation =
  | {
      readonly kind: "ok";
      readonly contact: ContactRecord;
      readonly aggregateVersion: number;
    }
  | { readonly kind: "not_found" };

export type ContactRemoval =
  | { readonly kind: "ok"; readonly aggregateVersion: number }
  | { readonly kind: "not_found" };

export interface ManageContactsDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
}

export function createManageContacts(deps: ManageContactsDeps) {
  /** FR-015: increments the Organization version without an expected-version check. */
  async function bumpVersion(
    tx: PrismaTransaction,
    scope: TenantScope,
  ): Promise<number> {
    const row = await tx.client.organization.update({
      where: { id: scope.organizationId },
      data: { aggregateVersion: { increment: 1 } },
      select: { aggregateVersion: true },
    });
    return row.aggregateVersion;
  }

  return {
    async list(ctx: ContactCallContext): Promise<readonly ContactRecord[]> {
      return deps.uow.run(({ repositories }) =>
        repositories.contacts.list(ctx.scope),
      );
    },

    async create(
      ctx: ContactCallContext,
      input: {
        readonly name: string;
        readonly phone?: string | null | undefined;
        readonly email?: string | null | undefined;
      },
    ): Promise<{
      readonly contact: ContactRecord;
      readonly aggregateVersion: number;
    }> {
      return deps.uow.run(async ({ repositories, audit, tx }) => {
        const contact = await repositories.contacts.create(ctx.scope, {
          name: input.name,
          phone: input.phone ?? null,
          email: input.email ?? null,
        });
        const aggregateVersion = await bumpVersion(
          tx as PrismaTransaction,
          ctx.scope,
        );
        await recordChange(audit, ctx, contact.id, aggregateVersion);
        return { contact, aggregateVersion };
      });
    },

    async update(
      ctx: ContactCallContext,
      contactId: string,
      changes: ContactChanges,
    ): Promise<ContactMutation> {
      return deps.uow.run(async ({ repositories, audit, tx }) => {
        const existing = (await repositories.contacts.list(ctx.scope)).find(
          (c) => c.id === contactId,
        );
        if (existing === undefined) {
          await recordDenied(audit, ctx);
          return { kind: "not_found" } as const;
        }
        const updated = await repositories.contacts.update(
          ctx.scope,
          contactId,
          {
            name: changes.name ?? existing.name,
            ...(changes.phone !== undefined ? { phone: changes.phone } : {}),
            ...(changes.email !== undefined ? { email: changes.email } : {}),
          },
        );
        if (!updated) {
          await recordDenied(audit, ctx);
          return { kind: "not_found" } as const;
        }
        const aggregateVersion = await bumpVersion(
          tx as PrismaTransaction,
          ctx.scope,
        );
        await recordChange(audit, ctx, contactId, aggregateVersion);
        const after = (await repositories.contacts.list(ctx.scope)).find(
          (c) => c.id === contactId,
        );
        return {
          kind: "ok",
          contact: after ?? existing,
          aggregateVersion,
        } as const;
      });
    },

    async remove(
      ctx: ContactCallContext,
      contactId: string,
    ): Promise<ContactRemoval> {
      return deps.uow.run(async ({ repositories, audit, tx }) => {
        const removed = await repositories.contacts.remove(
          ctx.scope,
          contactId,
        );
        if (!removed) {
          await recordDenied(audit, ctx);
          return { kind: "not_found" } as const;
        }
        const aggregateVersion = await bumpVersion(
          tx as PrismaTransaction,
          ctx.scope,
        );
        await recordChange(audit, ctx, contactId, aggregateVersion);
        return { kind: "ok", aggregateVersion } as const;
      });
    },
  };
}

export type ManageContacts = ReturnType<typeof createManageContacts>;

async function recordChange(
  audit: Audit,
  ctx: ContactCallContext,
  contactId: string,
  aggregateVersion: number,
): Promise<void> {
  await audit.record({
    actor: ctx.scope.callerUserId,
    action: "private_contact.change",
    resource: `private_contact:${contactId}`,
    outcome: "SUCCESS",
    correlationId: ctx.correlationId,
    metadata: { organizationId: ctx.scope.organizationId, aggregateVersion },
  });
}

async function recordDenied(
  audit: Audit,
  ctx: ContactCallContext,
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
