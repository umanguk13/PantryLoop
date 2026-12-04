import { forbidden, notFound } from "@pantryloop/backend-common";
import type { Actor, Membership } from "../clients/ports.ts";
import type { FulfillmentTx } from "./client.ts";
import type { Prisma } from "./generated/client.ts";
import { createFulfillmentTenantScope } from "../../domain/tenant-scope.ts";
import { createScopedRepositories } from "./scoped-repositories.ts";
import type { FulfillmentTenantScope } from "../../domain/tenant-scope.ts";

export interface FulfillmentAccess {
  readonly actor: Actor;
  readonly memberships: readonly Membership[];
}
export const partyInclude = {
  deliveryTask: { include: { assignments: { where: { endedAt: null } } } },
} satisfies Prisma.FulfillmentInclude;
export type FulfillmentRow = Prisma.FulfillmentGetPayload<{
  include: typeof partyInclude;
}>;

export function activeMemberships(
  access: FulfillmentAccess,
): readonly Membership[] {
  return access.memberships.filter(
    (m) =>
      m.status === "ACTIVE" &&
      m.organizationStatus === "VERIFIED" &&
      ((m.role.startsWith("NGO_") && m.organizationType === "NGO") ||
        (m.role.startsWith("DONOR_") && m.organizationType === "DONOR") ||
        (m.role.startsWith("DELIVERY_") &&
          m.organizationType === "DELIVERY_PARTNER")),
  );
}

export function visibility(
  access: FulfillmentAccess,
): Prisma.FulfillmentWhereInput {
  if (access.actor.platformAdmin) return {};
  const OR: Prisma.FulfillmentWhereInput[] = activeMemberships(access).map(
    (membership) => {
      switch (membership.role) {
        case "NGO_ADMIN":
        case "NGO_STAFF":
          return { ngoOrganizationId: membership.organizationId };
        case "DONOR_ADMIN":
        case "DONOR_STAFF":
          return { donorOrganizationId: membership.organizationId };
        case "DELIVERY_ADMIN":
        case "DELIVERY_OPERATOR":
          return {
            deliveryTask: {
              assignments: {
                some: {
                  partnerOrgId: membership.organizationId,
                  endedAt: null,
                  ...(membership.role === "DELIVERY_OPERATOR"
                    ? { operatorUserId: access.actor.userId }
                    : {}),
                },
              },
            },
          };
        default:
          return { id: "00000000-0000-0000-0000-000000000000" };
      }
    },
  );
  return { OR };
}

export class FulfillmentRepository {
  constructor(tx: FulfillmentTx) {
    this.tx = tx;
  }
  private readonly tx: FulfillmentTx;

  async find(access: FulfillmentAccess, id: string): Promise<FulfillmentRow> {
    const row = await this.tx.fulfillment.findFirst({
      where: { AND: [{ id }, visibility(access)] },
      include: partyInclude,
    });
    if (!row) throw notFound();
    return row;
  }
  async byReservation(
    access: FulfillmentAccess,
    reservationId: string,
  ): Promise<FulfillmentRow> {
    const row = await this.tx.fulfillment.findFirst({
      where: { AND: [{ reservationId }, visibility(access)] },
      include: partyInclude,
    });
    if (!row) throw notFound();
    return row;
  }
  async task(
    access: FulfillmentAccess,
    id: string,
    allowOpen = false,
  ): Promise<FulfillmentRow> {
    if (
      !access.actor.platformAdmin &&
      !activeMemberships(access).some((m) =>
        ["DELIVERY_ADMIN", "DELIVERY_OPERATOR"].includes(m.role),
      )
    )
      throw forbidden();
    const hasAdminRole = activeMemberships(access).some(
      (m) => m.role === "DELIVERY_ADMIN",
    );
    const row = await this.tx.fulfillment.findFirst({
      where: {
        deliveryTask: { id },
        ...(access.actor.platformAdmin
          ? {}
          : {
              OR: [
                visibility(access),
                ...(allowOpen && hasAdminRole ? [{ status: "TASK_OPEN" }] : []),
              ],
            }),
      },
      include: partyInclude,
    });
    if (!row) throw notFound();
    return row;
  }
  scope(access: FulfillmentAccess, row: FulfillmentRow) {
    const members = activeMemberships(access);
    const member =
      members.find(
        (m) =>
          m.organizationId === row.ngoOrganizationId &&
          m.role.startsWith("NGO_"),
      ) ??
      members.find(
        (m) =>
          m.organizationId === row.donorOrganizationId &&
          m.role.startsWith("DONOR_"),
      ) ??
      members.find((m) =>
        row.deliveryTask?.assignments.some(
          (a) =>
            a.partnerOrgId === m.organizationId &&
            (m.role === "DELIVERY_ADMIN" ||
              (m.role === "DELIVERY_OPERATOR" &&
                a.operatorUserId === access.actor.userId)),
        ),
      ) ??
      members.find(
        (m) =>
          m.role === "DELIVERY_ADMIN" &&
          row.status === "TASK_OPEN" &&
          row.deliveryTask,
      );
    if (!member && !access.actor.platformAdmin) throw forbidden();
    return createFulfillmentTenantScope({
      fulfillmentId: row.id,
      callerUserId: access.actor.userId,
      organizationId: member?.organizationId ?? row.ngoOrganizationId,
      partyRole: access.actor.platformAdmin
        ? "PLATFORM_ADMIN"
        : member?.organizationId === row.ngoOrganizationId
          ? "RECIPIENT_NGO"
          : member?.organizationId === row.donorOrganizationId
            ? "DONOR"
            : "DELIVERY_PARTNER",
    });
  }
}

export const createFulfillmentRepositories = (tx: FulfillmentTx) => ({
  fulfillments: new FulfillmentRepository(tx),
  forScope: (scope: FulfillmentTenantScope) =>
    createScopedRepositories(tx, scope),
});
