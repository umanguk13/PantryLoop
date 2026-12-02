import type { FulfillmentTenantScope } from "../../domain/tenant-scope.ts";
import type { FulfillmentTx } from "./client.ts";
import type { Prisma } from "./generated/client.ts";

export function createScopedRepositories(
  tx: FulfillmentTx,
  scope: FulfillmentTenantScope,
) {
  const fulfillmentId = scope.fulfillmentId;
  return {
    fulfillment: {
      get: () =>
        tx.fulfillment.findUniqueOrThrow({ where: { id: fulfillmentId } }),
      update: (data: Prisma.FulfillmentUpdateManyMutationInput) =>
        tx.fulfillment.updateMany({ where: { id: fulfillmentId }, data }),
    },
    tasks: {
      get: () => tx.deliveryTask.findUnique({ where: { fulfillmentId } }),
      claim: (id: string, organizationId: string) =>
        tx.deliveryTask.updateMany({
          where: { id, fulfillmentId, claimedByOrgId: null },
          data: { claimedByOrgId: organizationId },
        }),
      unclaim: (id: string) =>
        tx.deliveryTask.updateMany({
          where: { id, fulfillmentId },
          data: { claimedByOrgId: null },
        }),
    },
    assignments: {
      current: () =>
        tx.assignment.findFirst({
          where: { deliveryTask: { fulfillmentId }, endedAt: null },
        }),
      create: async (data: Prisma.AssignmentUncheckedCreateInput) => {
        const task = await tx.deliveryTask.findFirstOrThrow({
          where: { id: data.deliveryTaskId, fulfillmentId },
        });
        return tx.assignment.create({
          data: { ...data, deliveryTaskId: task.id },
        });
      },
      end: (id: string, now: Date, endReason: string) =>
        tx.assignment.updateMany({
          where: { id, deliveryTask: { fulfillmentId }, endedAt: null },
          data: { endedAt: now, endReason },
        }),
      endAll: (now: Date, endReason: string) =>
        tx.assignment.updateMany({
          where: { deliveryTask: { fulfillmentId }, endedAt: null },
          data: { endedAt: now, endReason },
        }),
    },
    otps: {
      latest: (purpose: string) =>
        tx.otp.findFirst({
          where: {
            fulfillmentId,
            purpose,
            invalidatedAt: null,
            consumedAt: null,
          },
          orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
        }),
      issue: (data: Omit<Prisma.OtpUncheckedCreateInput, "fulfillmentId">) =>
        tx.otp.create({ data: { ...data, fulfillmentId } }),
      attempt: (id: string, now: Date, success: boolean) =>
        tx.otp.updateMany({
          where: { id, fulfillmentId },
          data: {
            attempts: { increment: 1 },
            ...(success ? { consumedAt: now } : {}),
          },
        }),
      invalidate: (
        now: Date,
        filter: { purpose?: string; authorizedUserId?: string } = {},
      ) =>
        tx.otp.updateMany({
          where: {
            ...filter,
            fulfillmentId,
            consumedAt: null,
            invalidatedAt: null,
          },
          data: { invalidatedAt: now },
        }),
    },
    grants: {
      active: (filter: { purpose?: string; authorizedUserId?: string } = {}) =>
        tx.locationAccessGrant.findMany({
          where: { ...filter, fulfillmentId, revokedAt: null },
        }),
      latest: (purpose: string, authorizedUserId: string) =>
        tx.locationAccessGrant.findFirst({
          where: { fulfillmentId, purpose, authorizedUserId },
          include: { consentRecord: true },
          orderBy: [
            { revokedAt: { sort: "asc", nulls: "first" } },
            { grantedAt: "desc" },
            { id: "desc" },
          ],
        }),
      issue: (
        data: Omit<
          Prisma.LocationAccessGrantUncheckedCreateInput,
          "fulfillmentId"
        >,
      ) => tx.locationAccessGrant.create({ data: { ...data, fulfillmentId } }),
      revoke: (id: string, now: Date, reason: string) =>
        tx.locationAccessGrant.updateMany({
          where: { id, fulfillmentId, revokedAt: null },
          data: { revokedAt: now, revokedReason: reason },
        }),
    },
    consents: {
      latest: (kind: string) =>
        tx.consentRecord.findFirst({
          where: { fulfillmentId, kind },
          orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
        }),
      record: (
        data: Omit<Prisma.ConsentRecordUncheckedCreateInput, "fulfillmentId">,
      ) => tx.consentRecord.create({ data: { ...data, fulfillmentId } }),
    },
    incidents: {
      list: (args: Pick<Prisma.IncidentFindManyArgs, "where" | "take"> = {}) =>
        tx.incident.findMany({
          ...args,
          where: { AND: [{ fulfillmentId }, args.where ?? {}] },
          orderBy: [{ openedAt: "asc" }, { id: "asc" }],
        }),
      open: (
        data: Omit<Prisma.IncidentUncheckedCreateInput, "fulfillmentId">,
      ) => tx.incident.create({ data: { ...data, fulfillmentId } }),
      findOpen: (id: string) =>
        tx.incident.findFirst({
          where: { id, fulfillmentId, resolvedAt: null },
        }),
      countOpen: () =>
        tx.incident.count({ where: { fulfillmentId, resolvedAt: null } }),
      resolve: (
        id: string,
        data: {
          resolvedAt: Date;
          resolvedByUserId: string;
          outcome: string;
          resolutionReason: string;
        },
      ) =>
        tx.incident.updateMany({
          where: { id, fulfillmentId, resolvedAt: null },
          data,
        }),
    },
    evidence: {
      list: (
        args: Pick<Prisma.EvidenceItemFindManyArgs, "where" | "take"> = {},
      ) =>
        tx.evidenceItem.findMany({
          ...args,
          where: { AND: [{ fulfillmentId }, args.where ?? {}] },
          orderBy: [{ uploadedAt: "asc" }, { id: "asc" }],
        }),
      append: (
        data: Omit<Prisma.EvidenceItemUncheckedCreateInput, "fulfillmentId">,
      ) => tx.evidenceItem.create({ data: { ...data, fulfillmentId } }),
    },
    adjustments: {
      list: () =>
        tx.quantityAdjustment.findMany({
          where: { fulfillmentId },
          orderBy: [{ correctedAt: "asc" }, { id: "asc" }],
        }),
      append: (
        data: Omit<
          Prisma.QuantityAdjustmentUncheckedCreateInput,
          "fulfillmentId"
        >,
      ) => tx.quantityAdjustment.create({ data: { ...data, fulfillmentId } }),
    },
  };
}
export type ScopedRepositories = ReturnType<typeof createScopedRepositories>;
