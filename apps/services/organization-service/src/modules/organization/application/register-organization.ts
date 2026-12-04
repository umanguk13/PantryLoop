/**
 * Register an organization (FR-001 to FR-007, NFR-006).
 *
 * One transaction: idempotency check, Organization (PENDING), public and private profile rows, the
 * caller's first ACTIVE membership with the Admin_Role derived from the type (FR-040), the
 * idempotency record, the Audit_Event and the `OrganizationRegistered` Outbox event. A replay of the
 * same `(userId, key)` with the same payload returns the stored response and writes nothing.
 */
import { randomUUID } from "node:crypto";
import type { Transaction } from "@pantryloop/backend-common";
import {
  PrismaIdempotencyStore,
  type IdempotencyStore,
} from "../infrastructure/idempotency/idempotency-store.ts";
import type { OrganizationRepositories } from "../infrastructure/prisma/repositories.ts";
import type {
  OrganizationUnitOfWork,
  PrismaTransaction,
} from "../infrastructure/prisma/unit-of-work.ts";
import { buildOrganizationRegistered } from "../../../messaging/events.ts";
import {
  ROLES_BY_ORGANIZATION_TYPE,
  isAdminRole,
  type OrganizationRole,
  type OrganizationType,
} from "../domain/role-compatibility.ts";
import type {
  RegisterOrganizationBody,
  RegisteredOrganizationResponse,
} from "../presentation/schemas/organization.schema.ts";

export interface RegisterOrganizationInput {
  readonly userId: string;
  readonly idempotencyKey: string;
  readonly body: RegisterOrganizationBody;
  readonly correlationId: string;
}

export interface RegisterOrganizationResult {
  readonly status: number;
  readonly body: RegisteredOrganizationResponse;
  readonly replayed: boolean;
}

export interface RegisterOrganizationDeps {
  readonly uow: OrganizationUnitOfWork<OrganizationRepositories>;
  readonly createIdempotencyStore?: (tx: Transaction) => IdempotencyStore;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

/** FR-040: the Admin_Role of the type is the one role of that type that is an Admin_Role. */
export function adminRoleForType(type: OrganizationType): OrganizationRole {
  const role = ROLES_BY_ORGANIZATION_TYPE[type].find(isAdminRole);
  if (role === undefined) {
    throw new Error(`No Admin_Role is defined for organization type ${type}`);
  }
  return role;
}

const defaultStore = (tx: Transaction): IdempotencyStore =>
  new PrismaIdempotencyStore((tx as PrismaTransaction).client);

export function createRegisterOrganization(deps: RegisterOrganizationDeps) {
  const makeStore = deps.createIdempotencyStore ?? defaultStore;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;

  return async function registerOrganization(
    input: RegisterOrganizationInput,
  ): Promise<RegisterOrganizationResult> {
    const { userId, idempotencyKey, body, correlationId } = input;
    return deps.uow.run(async ({ repositories, audit, outbox, tx }) => {
      const store = makeStore(tx);
      const check = await store.check(userId, idempotencyKey, body);
      if (check.kind === "replay") {
        return {
          status: check.response.status,
          body: check.response.body as RegisteredOrganizationResponse,
          replayed: true,
        };
      }

      const role = adminRoleForType(body.organizationType);
      const org = await repositories.organizations.createWithFirstAdmin({
        organizationType: body.organizationType,
        displayName: body.displayName,
        legalName: body.legalName,
        publicLabel: body.publicLabel,
        description: body.description,
        creatorUserId: userId,
        creatorRole: role,
      });

      const response: RegisteredOrganizationResponse = {
        id: org.id,
        organizationType: org.organizationType,
        status: org.status,
        aggregateVersion: org.aggregateVersion,
        legalName: body.legalName,
        displayName: body.displayName,
        publicLabel: body.publicLabel,
        description: body.description,
        membership: { userId, role, status: "ACTIVE" },
        createdAt: org.createdAt.toISOString(),
      };

      await audit.record({
        actor: userId,
        action: "organization.register",
        resource: `organization:${org.id}`,
        outcome: "SUCCESS",
        correlationId,
        metadata: {
          organizationId: org.id,
          organizationType: org.organizationType,
          aggregateVersion: org.aggregateVersion,
        },
      });
      await outbox.add(
        buildOrganizationRegistered(
          {
            eventId: newId(),
            occurredAt: now().toISOString(),
            correlationId,
            causationId: null,
          },
          {
            organizationId: org.id,
            organizationType: org.organizationType,
            aggregateVersion: org.aggregateVersion,
            registeredByUserId: userId,
          },
        ),
      );
      await store.save(
        userId,
        idempotencyKey,
        check.payloadHash,
        201,
        response,
      );
      return { status: 201, body: response, replayed: false };
    });
  };
}

export type RegisterOrganization = ReturnType<
  typeof createRegisterOrganization
>;
